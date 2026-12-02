import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as AR from "../../src/services/auto-remediation.js";
import * as GO from "../../src/services/gitops-followup.js";

const on = (over = {}) => { const p = JSON.parse(JSON.stringify(AR.DEFAULT_POLICY)); p.mode = "on"; p.windows.medium = "any"; Object.assign(p.fixTypes["raise-memory"], { trust: "auto" }); return { ...p, ...over }; };
const session = (over = {}) => ({ id: "s1", cluster: "Cluster01", namespace: "mlflow", target: "mlflow-server", title: "OOMKilled — mlflow/mlflow-server",
  remediation: { action: "increase_memory", risk: "medium", beforeMemory: "389Mi", afterMemory: "778Mi" }, rca: { confidenceScore: 92, claims: { removed: [] } }, ...over });
const labels = { "tcs.com/auto-remediate": "true" };

describe("auto-remediation: decision at the gate", () => {
  it("runs a trusted fix when every gate passes", () => {
    const d = AR.evaluate(on(), session(), { nsLabels: labels, recent: {} });
    assert.equal(d.decision, "auto", d.reason);
    assert.ok(d.gates.every((g) => g.status !== "hold"));
  });
  it("holds Tier 1, PCI and out-of-scope namespaces", () => {
    assert.equal(AR.evaluate(on(), session(), { nsLabels: { ...labels, "tcs.com/tier": "1" } }).decision, "hold");
    const pci = AR.evaluate(on(), session(), { nsLabels: { ...labels, "tcs.com/data-class": "pci" } });
    assert.equal(pci.decision, "hold");
    assert.match(pci.reason, /PCI/);
    assert.equal(AR.evaluate(on(), session(), { nsLabels: {} }).decision, "hold");
    assert.equal(AR.evaluate(on(), session({ namespace: "openshift-monitoring" }), { nsLabels: labels }).decision, "hold");
  });
  it("holds on low RCA confidence, fix limits, rate, repeat, breaker, freeze and major incidents", () => {
    assert.equal(AR.evaluate(on(), session({ rca: { confidenceScore: 60 } }), { nsLabels: labels }).decision, "hold");
    assert.equal(AR.evaluate(on(), session({ remediation: { action: "increase_memory", beforeMemory: "1Gi", afterMemory: "4Gi" } }), { nsLabels: labels }).decision, "hold");
    assert.equal(AR.evaluate(on(), session(), { nsLabels: labels, recent: { autoLastHour: 10 } }).decision, "hold");
    assert.equal(AR.evaluate(on(), session(), { nsLabels: labels, recent: { workloadFixedRecently: "2026-12-02T01:00:00Z" } }).decision, "hold");
    assert.equal(AR.evaluate(on(), session(), { nsLabels: labels, recent: { rollbacksInWindow: 2 } }).decision, "hold");
    const p = on(); p.windows.freezes = [{ name: "year end", from: "2026-01-01T00:00:00Z", to: "2099-01-01T00:00:00Z" }];
    assert.equal(AR.evaluate(p, session(), { nsLabels: labels }).decision, "hold");
    assert.equal(AR.evaluate(on(), session(), { nsLabels: labels, majorOpen: "SEV-1 payments down" }).decision, "hold");
  });
  it("respects mode and trust: off, shadow, suggest", () => {
    assert.equal(AR.evaluate({ ...on(), mode: "off" }, session(), { nsLabels: labels }).decision, "off");
    const sh = AR.evaluate({ ...on(), mode: "shadow" }, session(), { nsLabels: labels });
    assert.equal(sh.decision, "shadow"); assert.equal(sh.wouldAuto, true);
    const p = on(); p.fixTypes["raise-memory"].trust = "suggest";
    assert.equal(AR.evaluate(p, session(), { nsLabels: labels }).decision, "hold");
    assert.equal(AR.evaluate(on(), session({ remediation: { action: "manual" } }), { nsLabels: labels }).decision, "hold");
  });
  it("checks change windows by day and hour", () => {
    assert.equal(AR.inWindow("Mon-Fri 08:00-20:00", new Date("2026-12-02T10:00:00")), true);   // Wednesday
    assert.equal(AR.inWindow("Mon-Fri 08:00-20:00", new Date("2026-12-06T10:00:00")), false);  // Sunday
    assert.equal(AR.inWindow("Mon-Fri 08:00-20:00", new Date("2026-12-02T21:30:00")), false);
    assert.equal(AR.inWindow("any"), true);
  });
});

describe("auto-remediation: trust, approvals, kill switch", () => {
  beforeEach(() => { AR._resetAutoRemediation(); const m = new Map(); AR.configureAutoRemediation({ store: { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) } }); });
  it("earns promotion after 10 verified runs and drops back after an automatic rollback", async () => {
    for (let i = 0; i < 10; i++) await AR.recordOutcome({ fixType: "restart", result: "verified", sessionId: `s${i}`, cluster: "c" });
    const st = await AR.getState();
    assert.equal(AR.trustStatus(st.policy, st.outcomes).restart.readyToPromote, true);
    const p = JSON.parse(JSON.stringify(st.policy)); p.fixTypes.restart.trust = "auto";
    const prop = await AR.propose(p, { by: "rahul", note: "promote restart" });
    await assert.rejects(AR.decide(prop.id, { by: "rahul", approve: true }), /cannot approve/);
    const ok = await AR.decide(prop.id, { by: "anita", approve: true });
    assert.equal(ok.status, "approved");
    assert.equal((await AR.getPolicy()).fixTypes.restart.trust, "auto");
    const r = await AR.recordOutcome({ fixType: "restart", result: "rolled_back", sessionId: "bad", auto: true, cluster: "c" });
    assert.deepEqual(r.demoted, { from: "auto", to: "suggest" });
    assert.equal((await AR.getPolicy()).fixTypes.restart.trust, "suggest");
    assert.match((await AR.getState()).versions[0].note, /after an automatic rollback/);
  });
  it("pauses at once and keeps every version", async () => {
    const before = (await AR.getPolicy()).version;
    const p = await AR.pause({ by: "oncall", reason: "bad night" });
    assert.equal(p.mode, "off");
    assert.equal(p.version, before + 1);
    assert.match((await AR.getState()).versions[0].note, /Kill switch/);
  });
  it("validates proposals and round-trips YAML with a readable diff", async () => {
    await assert.rejects(AR.propose({ mode: "yes" }, { by: "x" }), /mode must be/);
    const y = AR.toYaml(await AR.getPolicy());
    const back = AR.fromYaml(y.replace("mode: shadow", "mode: on"));
    const prop = await AR.propose(back, { by: "x" });
    assert.ok(prop.diff.some((l) => l.op === "+" && /mode: '?on/.test(l.line)));
    assert.ok(prop.diff.some((l) => l.op === "-" && /mode: shadow/.test(l.line)));
  });
  it("counts recent automatic fixes for the rate and repeat gates", async () => {
    await AR.recordAction({ decision: "auto", cluster: "c", namespace: "n", target: "t" });
    const r = await AR.recentCounts({ cluster: "c", namespace: "n", target: "t" });
    assert.equal(r.autoLastHour, 1);
    assert.ok(r.workloadFixedRecently);
  });
});

describe("GitOps follow-up", () => {
  it("finds the Argo CD app and edits the manifest in place", () => {
    assert.deepEqual(GO.argoAppOf({ metadata: { annotations: { "argocd.argoproj.io/tracking-id": "mlflow:apps/Deployment:mlflow/mlflow-server" } } }), { name: "mlflow", via: "tracking-id" });
    const y = "kind: Deployment\nmetadata:\n  name: mlflow-server\nspec:\n  template:\n    spec:\n      containers:\n        - name: mlflow-server\n          resources:\n            limits:\n              memory: 389Mi  # keep\n";
    const out = GO.patchManifest(y, { action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" }, { target: "mlflow-server" });
    assert.match(out, /memory: 778Mi  # keep/);
    assert.equal(GO.patchManifest("kind: Deployment\nmetadata:\n  name: other\n", { action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" }, { target: "mlflow-server" }), null);
    const k = "images:\n  - name: quay.io/shop/cart\n    newTag: v2.8.1\n";
    assert.match(GO.patchManifest(k, { action: "rollout_undo" }, { target: "cart", before: { image: "quay.io/shop/cart:v2.8.1" }, after: { image: "quay.io/shop/cart:v2.8.0" } }), /newTag: v2.8.0/);
  });
});

describe("auto-remediation: single approver", () => {
  beforeEach(() => { AR._resetAutoRemediation(); const m = new Map(); AR.configureAutoRemediation({ store: { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) } }); });
  it("is off by default: one person cannot apply a change", async () => {
    delete process.env.AUTO_REMEDIATION_SINGLE_APPROVER;
    assert.equal(AR.singleApprover(), false);
    const p = await AR.getPolicy();
    await assert.rejects(AR.applyNow({ ...p, mode: "on" }, { by: "rahul" }), /second person/);
  });
  it("lets one admin switch On and Off at once when AUTO_REMEDIATION_SINGLE_APPROVER=true", async () => {
    process.env.AUTO_REMEDIATION_SINGLE_APPROVER = "true";
    try {
      const p = await AR.getPolicy();
      const r = await AR.applyNow({ ...p, mode: "on" }, { by: "rahul", note: "turn on" });
      assert.equal(r.applied, true);
      assert.equal((await AR.getPolicy()).mode, "on");
      const off = await AR.applyNow({ ...(await AR.getPolicy()), mode: "off" }, { by: "rahul" });
      assert.equal((await AR.getPolicy()).mode, "off");
      assert.equal(off.version, p.version + 2);
      assert.equal((await AR.getState()).versions[0].selfApproved, true);
    } finally { delete process.env.AUTO_REMEDIATION_SINGLE_APPROVER; }
  });
});
