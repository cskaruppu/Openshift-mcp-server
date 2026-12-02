import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as CR from "../../src/services/change-risk.js";
import * as SLO from "../../src/services/slo.js";
import * as LL from "../../src/services/learning-loop.js";
import * as AN from "../../src/services/agent-network.js";

const D = 86400000, now = Date.parse("2026-12-02T18:00:00Z");
describe("change risk", () => {
  it("holds a risky rollout and explains why", () => {
    const r = CR.scoreChange({ namespace: "shop", workload: "checkout", fromImage: "quay.io/shop/checkout:v2.9.0", toImage: "quay.io/shop/checkout:v3.0.0", at: "2026-12-02T18:30:00" },
      { replicas: 3, memoryLimit: null, readinessProbe: true, pdb: true, tier: 1, history: { changes: 5, incidents: 3, incidentIds: ["INC1", "INC2", "INC3"] } });
    assert.equal(r.decision, "hold", JSON.stringify(r));
    assert.ok(r.reasons[0].text.includes("3 of the last 5 changes"));
    assert.ok(r.reasons.some((x) => /Major version change \(2 → 3\)/.test(x.text)));
    assert.match(r.recommendation, /canary/);
  });
  it("lets a quiet, well-configured change through", () => {
    const r = CR.scoreChange({ namespace: "batch", workload: "report", fromImage: "x:v1.2.0", toImage: "x:v1.2.1", at: "2026-12-06T02:00:00" }, { replicas: 2, memoryLimit: "512Mi", readinessProbe: true, pdb: true, tier: 3, history: { changes: 6, incidents: 0 } });
    assert.equal(r.decision, "allow"); assert.equal(r.level, "low");
  });
  it("links incidents to the changes before them", () => {
    const h = CR.changeHistory([{ namespace: "shop", target: "checkout", detectedAt: "2026-12-01T10:30:00Z", incidentNumber: "INC9" }], [{ at: "2026-12-01T10:00:00Z" }, { at: "2026-11-20T10:00:00Z" }], { workload: "checkout", namespace: "shop" });
    assert.deepEqual(h, { changes: 2, incidents: 1, incidentIds: ["INC9"] });
  });
});

describe("service levels", () => {
  it("measures bad time from incidents, merging overlaps", () => {
    const s = [{ namespace: "shop", severity: "SEV-1", detectedAt: new Date(now - 3600000).toISOString(), resolvedAt: new Date(now - 1800000).toISOString() },
      { namespace: "shop", severity: "SEV-2", detectedAt: new Date(now - 2700000).toISOString(), resolvedAt: new Date(now - 900000).toISOString() },
      { namespace: "shop", severity: "SEV-3", detectedAt: new Date(now - 3600000).toISOString() }];
    assert.equal(Math.round(SLO.badMinutes(s, "shop", now - 3600000, now)), 45);
  });
  it("turns a fast burn into SEV-1 and a slow one into fix-first", () => {
    const def = { service: "checkout", namespace: "shop", objectivePct: 99.9 };
    const crit = SLO.evaluate(def, { badFraction30d: 0.0009, badFraction1h: 0.5 });
    assert.equal(crit.status, "crit"); assert.equal(crit.burn, 500); assert.match(crit.action, /SEV-1/);
    const ok = SLO.evaluate({ ...def, objectivePct: 99 }, { badFraction30d: 0.001, badFraction1h: 0 });
    assert.equal(ok.status, "ok"); assert.equal(ok.budgetLeftPct, 90); assert.equal(ok.exhaustInMin, null);
    assert.throws(() => SLO.validate([{ namespace: "x", objectivePct: 120 }]), /target/);
  });
});

describe("learning loop", () => {
  beforeEach(() => { LL._resetLearning(); const m = new Map(); LL.configureLearning({ store: { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) } }); process.env.LEARN_PROMOTE_AFTER = "2"; });
  it("adopts a permanent fix in shadow, counts matches, and becomes active only when a person approves", async () => {
    const it0 = await LL.adopt({ cluster: "cluster01", problemKey: "p:mlflow:mlflow-server", title: "Cap the tracking cache", detail: "…", from: "INC1", by: "anita" });
    assert.equal(it0.status, "shadow");
    await LL.observe({ id: "s2", incidentNumber: "INC2" }, "p:mlflow:mlflow-server", "cluster01");
    await LL.observe({ id: "s2", incidentNumber: "INC2" }, "p:mlflow:mlflow-server", "cluster01");
    assert.equal((await LL.list("cluster01"))[0].runs.length, 1, "the same incident counts once");
    await LL.observe({ id: "s3" }, "p:mlflow:mlflow-server", "cluster01");
    assert.equal((await LL.list("cluster01"))[0].status, "ready");
    assert.equal((await LL.decide(it0.id, { approve: true, by: "rahul" })).status, "active");
    delete process.env.LEARN_PROMOTE_AFTER;
  });
  it("shows the share of incidents handled without a person per month", () => {
    const t = LL.autonomyTrend([{ detectedAt: "2026-12-01T00:00:00Z", selfHealed: true }, { detectedAt: "2026-12-01T00:00:00Z", autoApproved: true, verification: { ok: true } }, { detectedAt: "2026-12-02T00:00:00Z" }, { detectedAt: "2026-11-02T00:00:00Z" }], { months: 2, now: new Date("2026-12-02T12:00:00Z") });
    assert.deepEqual(t.map((m) => m.pct), [0, 67]);
  });
});

describe("agent network", () => {
  it("lists who is connected without exposing secrets", () => {
    const a = AN.agents({ SERVICENOW_INSTANCE: "https://new-itsm.service-now.com", SERVICENOW_USERNAME: "u", DATADOG_API_KEY: "k", DATADOG_APP_KEY: "a" }, { gitConfigured: true, channels: [{ type: "teams" }] });
    assert.deepEqual(a.map((x) => [x.id, x.connected]), [["servicenow", true], ["apm", true], ["self", true], ["git", true], ["chat", true]]);
    assert.ok(!JSON.stringify(a).includes("\"k\""));
  });
  it("asks Datadog for the user impact (best effort)", async () => {
    const r = await AN.apmImpact({ target: "checkout", namespace: "shop" }, { env: { DATADOG_API_KEY: "k", DATADOG_APP_KEY: "a" }, fetchFn: async () => ({ ok: true, json: async () => ({ data: [{ attributes: { title: "checkout error rate 41%" } }] }) }) });
    assert.match(r.text, /1 event for checkout.*error rate 41%/);
  });
});

describe("change risk and service levels together", () => {
  it("holds any change to a service burning its budget fast", () => {
    const r = CR.scoreChange({ namespace: "batch", workload: "report", fromImage: "x:v1.2.0", toImage: "x:v1.2.1", at: "2026-12-06T02:00:00" }, { replicas: 2, memoryLimit: "512Mi", readinessProbe: true, pdb: true, sloBurn: 20 });
    assert.equal(r.decision, "hold");
  });
});
