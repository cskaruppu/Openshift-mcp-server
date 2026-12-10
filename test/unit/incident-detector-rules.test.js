import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectPodSymptoms, collectJobSymptoms, DEFAULT_THRESHOLDS as T } from "../../src/services/incident-detector.js";

const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
const pod = (o = {}) => ({
  metadata: { name: "checkout-7d9c8b6f5d-x2kqp", namespace: "shop", ownerReferences: [{ kind: "ReplicaSet", name: "checkout-7d9c8b6f5d" }], creationTimestamp: ago(40), ...(o.metadata || {}) },
  spec: { nodeName: "worker-1", volumes: [], ...(o.spec || {}) },
  status: { phase: "Pending", startTime: ago(40), conditions: [{ type: "PodScheduled", status: "True" }, { type: "Ready", status: "False", lastTransitionTime: ago(40) }], ...(o.status || {}) },
});
const run = (pods) => { const out = []; collectPodSymptoms(pods, T, out); return out; };

describe("detector: pods that are scheduled but cannot start", () => {
  it("CreateContainerConfigError is a config error, not 'Pending — no matching node'", () => {
    const s = run([pod({ status: { containerStatuses: [{ name: "app", state: { waiting: { reason: "CreateContainerConfigError", message: 'secret "db-creds" not found' } } }] } })]);
    assert.deepEqual(s.map((x) => x.rule), ["configError"]);
    assert.match(s[0].evidence, /secret "db-creds" not found/);
    assert.equal(s[0].owner, "checkout");
  });
  it("CreateContainerError / RunContainerError → containerStartError", () => {
    const s = run([pod({ status: { containerStatuses: [{ name: "app", state: { waiting: { reason: "RunContainerError", message: "permission denied" } } }] } })]);
    assert.deepEqual(s.map((x) => x.rule), ["containerStartError"]);
  });
  it("stuck ContainerCreating names the PVCs (FailedMount)", () => {
    const s = run([pod({ spec: { volumes: [{ name: "data", persistentVolumeClaim: { claimName: "data-postgres-0" } }] }, status: { containerStatuses: [{ name: "app", state: { waiting: { reason: "ContainerCreating" } } }] } })]);
    assert.deepEqual(s.map((x) => x.rule), ["containerCreating"]);
    assert.match(s[0].evidence, /data-postgres-0/);
  });
  it("init container crash looping → initFailure; config error in an init container → configError", () => {
    const a = run([pod({ status: { initContainerStatuses: [{ name: "migrate", restartCount: 5, state: { waiting: { reason: "CrashLoopBackOff" } }, lastState: { terminated: { exitCode: 1, reason: "Error" } } }] } })]);
    assert.deepEqual(a.map((x) => x.rule), ["initFailure"]); assert.match(a[0].evidence, /init container "migrate" crash looping \(exit 1, Error\)/);
    const b = run([pod({ status: { initContainerStatuses: [{ name: "migrate", state: { waiting: { reason: "CreateContainerConfigError", message: "configmap missing" } } }] } })]);
    assert.deepEqual(b.map((x) => x.rule), ["configError"]);
  });
  it("Pending is only for pods that are not scheduled", () => {
    const s = run([pod({ spec: { nodeName: null }, status: { conditions: [{ type: "PodScheduled", status: "False", lastTransitionTime: ago(30), message: "0/6 nodes are available: insufficient memory" }] } })]);
    assert.deepEqual(s.map((x) => x.rule), ["podPending"]); assert.match(s[0].evidence, /insufficient memory/);
    assert.equal(run([pod({})]).length, 0, "scheduled, waiting with no specific reason: no Pending incident");
  });
  it("respects the dwell time", () => {
    const young = pod({ metadata: { creationTimestamp: ago(2) }, status: { startTime: ago(2), containerStatuses: [{ name: "app", state: { waiting: { reason: "CreateContainerConfigError" } } }] } });
    assert.equal(run([young]).length, 0);
  });
});

describe("detector: stuck Terminating and failed Jobs", () => {
  it("Terminating within its grace period is normal; well past it is an incident", () => {
    const fresh = pod({ metadata: { deletionTimestamp: ago(1), deletionGracePeriodSeconds: 30 } });
    assert.equal(run([fresh]).length, 0);
    const stuck = pod({ metadata: { deletionTimestamp: ago(40), deletionGracePeriodSeconds: 30, finalizers: ["example.com/cleanup"] } });
    const s = run([stuck]);
    assert.deepEqual(s.map((x) => x.rule), ["podTerminating"]); assert.match(s[0].evidence, /finalizers: example.com\/cleanup/);
  });
  it("only the latest run of a CronJob counts; recent failures only", () => {
    const job = (name, created, failed, cron = "report-job", failedAt = ago(10)) => ({ metadata: { name, namespace: "batch", creationTimestamp: created, ownerReferences: cron ? [{ kind: "CronJob", name: cron }] : [] },
      status: { failed: failed ? 4 : 0, conditions: failed ? [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded", message: "Job has reached the specified backoff limit", lastTransitionTime: failedAt }] : [{ type: "Complete", status: "True" }] } });
    let out = []; collectJobSymptoms([job("report-job-1", ago(120), true), job("report-job-2", ago(20), false)], T, out);
    assert.equal(out.length, 0, "a later run succeeded");
    out = []; collectJobSymptoms([job("report-job-2", ago(20), false), job("report-job-3", ago(15), true)], T, out);
    assert.deepEqual(out.map((x) => [x.rule, x.owner, x.signal]), [["jobFailed", "report-job", "BackoffLimitExceeded"]]);
    out = []; collectJobSymptoms([job("one-off", ago(600), true, null, ago(500))], T, out);
    assert.equal(out.length, 0, "failed long ago");
  });
});
