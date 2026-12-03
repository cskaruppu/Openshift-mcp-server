import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { investigate, fitMemory, plainConclusion, memMi, cpuM } from "../../src/services/investigation.js";

const base = (o = {}) => ({
  rule: "oomKilled", kind: "oom", signal: "OOMKilled", ns: "mlflow", target: "mlflow-server", errors: [],
  evidence: [{ id: "X1", kind: "X", text: "mlflow-server exited 137 (OOMKilled)" }, { id: "M1", kind: "M", text: "memory 280 → 420 MiB" }, { id: "R1", kind: "R", text: 'mlflow-server limits {"memory":"389Mi"}' }, { id: "C1", kind: "C", text: "rev 83 → 84" }, { id: "N1", kind: "N", text: "node worker-2: no pressure" }],
  ids(kind, re = /./) { return this.evidence.filter((e) => e.kind === kind && re.test(e.text)).map((e) => e.id); },
  exit: { code: 137, reason: "OOMKilled", id: "X1" }, hypotheses: [], changes: [{ text: "2026-12-02T10:00:00Z mlflow-server revision 83 → 84: memory limit 1Gi → 389Mi", minutesBefore: 60, onPath: true }],
  proposed: { action: "increase_memory", afterMemory: "576Mi", beforeMemory: "389Mi", command: "oc set resources …", sizing: { basis: ["bump", "Peak use in 7 days 420 Mi: peak + 25% = 576 Mi"] } },
  usage: { peakMi: 420, p95Mi: 330, growthMiPerH: 0.5 },
  history: { count: 15, resetAfterFix: "The memory fix was applied 6× but the limit is set back — change it in Git." },
  pods: [{ name: "mlflow-server-a", node: "worker-2", ready: false, restarts: 14, waiting: "CrashLoopBackOff" }, { name: "mlflow-server-b", node: "worker-3", ready: true, restarts: 0 }],
  replicas: 2, container: { name: "mlflow-server", limitMi: 389, requestMi: 256 },
  quota: { memReq: { used: 1126, hard: 4096 }, memLim: { used: 2355, hard: 8192 } }, limitRangeMaxMi: 2048,
  nodes: [{ name: "worker-2", allocMi: 15974, reqMi: 12140, allocM: 4000, reqM: 2000, ready: true, pressure: [], schedulable: true }, { name: "worker-3", allocMi: 15974, reqMi: 9700, allocM: 4000, reqM: 1500, ready: true, pressure: [], schedulable: true }],
  cluster: { allocMi: 96256, reqMi: 55830, largestFreeMi: 6274 },
  deps: { calls: [{ kind: "Service", name: "postgres-mlflow", pods: 1, ready: 1 }, { kind: "Service", name: "minio", pods: 1, ready: 1 }] },
  elsewhere: { rows: [{ current: true }, { current: false, ready: 1, pods: 1 }], insight: { text: "The same image runs without OOM on cluster02-gpu with a 1Gi limit. Here …", limit: "1Gi", from: "cluster02-gpu ml-research/mlflow" } },
  ...o,
});

describe("investigation", () => {
  it("works an OOM kill through every layer and recommends the fix that fits and will hold", () => {
    const v = investigate(base());
    assert.deepEqual(v.steps.map((s) => s.title), ["Is it really an OOM kill?", "Container: limit vs real use", "What changed?", "Workload", "Namespace mlflow", "Node worker-2", "Cluster", "Dependencies", "Elsewhere and history"]);
    const st = Object.fromEntries(v.steps.map((s) => [s.title.split(/[ :]/)[0], s.status]));
    assert.equal(st.Is, "confirmed"); assert.equal(st.Container, "problem"); assert.equal(st.What, "problem"); assert.equal(st.Workload, "degraded");
    assert.equal(st.Namespace, "has_room"); assert.equal(st.Node, "ruled_out"); assert.equal(st.Cluster, "ruled_out"); assert.equal(st.Dependencies, "ruled_out");
    assert.match(v.steps[1].detail, /spikes, not a leak/);
    assert.match(v.steps[4].detail, /576 Mi is allowed/);
    assert.deepEqual(v.options.map((o) => o.id), ["A", "B", "C"]);
    assert.equal(v.options.find((o) => o.recommended).id, "A");
    assert.match(v.options[0].title, /and change Git/);
    assert.equal(v.options[1].label, "won't hold");
    assert.equal(v.capacity.length, 4);
    assert.equal(v.counts.problems, 2);
    assert.match(plainConclusion({ title: "x" }, v), /Recommended: Raise to 576 Mi and change Git/);
  });
  it("refuses a value that the quota or LimitRange would not take", () => {
    const f = base({ quota: { memLim: { used: 7900, hard: 8192 } } });
    assert.equal(fitMemory(f, 576).quota, false);
    assert.equal(fitMemory(base(), 4096).limitRange, false);
    const v = investigate(base({ quota: { memLim: { used: 7900, hard: 8192 } }, elsewhere: null, history: { count: 2 } }));
    assert.equal(v.steps[4].status, "problem");
    assert.notEqual(v.options.find((o) => o.recommended)?.action, "approve", "a fix that does not fit is not recommended");
  });
  it("says a restart will not help when a dependency is down", () => {
    const v = investigate(base({ rule: "crashLoop", kind: "crash", exit: { code: 1, id: "X1" }, proposed: { action: "rollout_restart", command: "oc rollout restart deployment/checkout -n shop" },
      hypotheses: [{ id: "dependency", status: "confirmed", why: "Logs show failed connections.", evidence: ["L1"] }, { id: "change", status: "ruled_out", why: "No rollout in the window.", evidence: [] }],
      deps: { calls: [{ kind: "Service", name: "redis-cart", workload: "redis-cart", ns: "shop", pods: 0, ready: 0 }] } }));
    const dep = v.steps.find((s) => s.title === "Dependencies");
    assert.equal(dep.status, "problem");
    const rec = v.options.find((o) => o.recommended);
    assert.match(rec.title, /Scale redis-cart back up/);
    assert.equal(rec.command, "oc scale deployment/redis-cart -n shop --replicas=1");
    assert.equal(v.options.find((o) => o.id === "fix").label, "won't help");
  });
  it("reads Kubernetes quantities", () => {
    assert.equal(memMi("1Gi"), 1024); assert.equal(memMi("512Mi"), 512); assert.equal(cpuM("250m"), 250); assert.equal(cpuM("2"), 2000);
  });
});
