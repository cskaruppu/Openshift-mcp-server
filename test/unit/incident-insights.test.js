import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as I from "../../src/services/incident-insights.js";

const D = 86400000, now = Date.parse("2026-12-02T18:00:00Z");
const at = (d) => new Date(now - d * D).toISOString();
const s = (o) => ({ cluster: "Cluster01", signature: "wl:mlflow:mlflow-server", namespace: "mlflow", target: "mlflow-server", title: "OOMKilled — mlflow/mlflow-server", state: "closed", ...o });
const hist = [
  s({ id: "1", detectedAt: at(29), resolvedAt: at(28.9), approvedAt: at(28.95), remediation: { action: "rollout_restart" } }),
  s({ id: "2", detectedAt: at(22), resolvedAt: at(21.9), approvedAt: at(21.95), remediation: { action: "rollout_restart" }, signature: "oomKilled:mlflow:mlflow-server" }),
  s({ id: "3", detectedAt: at(14), resolvedAt: at(13.9), autoApproved: true, remediation: { action: "increase_memory", beforeMemory: "256Mi", afterMemory: "389Mi" } }),
  s({ id: "x", detectedAt: at(5), cluster: "cluster02-gpu" }),
];
const cur = s({ id: "4", state: "awaiting_approval", detectedAt: at(0), remediation: { action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" },
  rca: { trend: { growthMiPerH: 38, lastMi: 380, memorySeries: [[now / 1000 - 3600, 300], [now / 1000, 380]] } } });

describe("incident insights", () => {
  it("lists every occurrence on this cluster with the fix and how long it held", () => {
    const r = I.recurrence([...hist, cur], cur, { now });
    assert.equal(r.count, 4, "the other cluster's occurrence is not counted");
    assert.deepEqual(r.occurrences.map((o) => o.fix), ["rollout restart", "rollout restart", "memory 256Mi → 389Mi", "memory 389Mi → 778Mi"]);
    assert.deepEqual(r.occurrences.slice(0, 3).map((o) => Math.round(o.heldDays)), [7, 8, 14]);
    assert.match(r.verdict, /rollout restart never held more than \d+ days/);
    assert.match(r.verdict, /permanent fix is needed/);
  });
  it("predicts when memory reaches the limit again", () => {
    const p = I.predict(cur, null);
    assert.equal(p.kind, "memory");
    assert.ok(p.hours > 5 && p.hours < 20, String(p.hours));
    assert.match(p.text, /778 Mi limit/);
    const byGap = I.predict({ remediation: {} }, { occurrences: [{ heldDays: 7 }, { heldDays: 8 }, { heldDays: null }] });
    assert.equal(byGap.kind, "pattern"); assert.equal(byGap.days, 7.5);
  });
  it("ranks problems that keep coming back by time lost, per cluster", () => {
    const shop = [0, 3, 9].map((d, i) => ({ id: `c${i}`, cluster: "Cluster01", signature: "crashLoop:shop:checkout", namespace: "shop", target: "checkout", title: "CrashLoopBackOff — shop/checkout", detectedAt: at(d), resolvedAt: new Date(now - d * D + 600000).toISOString(), state: "closed", remediation: { action: "rollout_restart" }, approvedAt: at(d) }));
    const list = I.recurringProblems([...hist, cur, ...shop, { id: "one", cluster: "Cluster01", signature: "x:ns:solo", detectedAt: at(1) }], { cluster: "Cluster01", now });
    assert.deepEqual(list.map((p) => p.key), ["p:mlflow:mlflow-server", "p:shop:checkout"]);
    assert.equal(list[0].count, 4);
    assert.equal(list[1].fixes["rollout restart"], 3);
    assert.equal(list[1].weeks.length, 5);
    assert.match(I.weeklyReport({ cluster: "Cluster01", problems: list, stats: { incidents: 7 }, now }), /mlflow-server.*4×/);
  });
  it("puts changes, kills and AI Operations steps on one time axis", () => {
    const tl = I.timeline({ ...cur, history: [{ at: at(0), to: "awaiting_approval" }], rca: { ...cur.rca, changes: [{ text: `${at(0.1)} mlflow-server revision 4 → 5: image v2.3`, minutesBefore: 144 }],
      evidenceItems: [{ id: "X1", kind: "X", text: `mlflow-server exited 137 (OOMKilled) at ${at(0.05)}` }, { id: "R1", kind: "R", text: 'mlflow-server limits {"memory":"389Mi"} requests {}' }] } }, { now });
    assert.deepEqual(tl.events.map((e) => e.lane), ["changes", "kills", "ops"]);
    assert.equal(tl.limitMi, 389);
    assert.equal(tl.memory.length, 2);
  });
});

describe("one entry per episode", () => {
  it("drops archived duplicates and folds incidents opened while one was still open", () => {
    const mk = (id, h, o = {}) => ({ id, cluster: "Cluster01", signature: "wl:mlflow:mlflow-server", detectedAt: new Date(now - h * 3600000).toISOString(), ...o });
    const cur = mk("cur", 0, { remediation: { action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" } });
    const all = [
      mk("a", 30, { resolvedAt: new Date(now - 29 * 3600000).toISOString() }),
      mk("a2", 29.8, { archived: { resetId: "duplicate" } }),
      mk("b", 10), mk("b2", 9.5), mk("b3", 9), // opened while b was still open
      cur,
    ];
    const r = I.recurrence(all, cur, { now });
    // a (resolved), then b…b3 and the current one are one ongoing episode (b never closed): the current one stands for it.
    assert.deepEqual(r.occurrences.map((o) => o.id), ["a", "cur"]);
    const closed = [mk("x", 10, { resolvedAt: new Date(now - 9.9 * 3600000).toISOString() }), mk("y", 9.8, { closedAt: new Date(now - 9.7 * 3600000).toISOString() }), mk("z", 5, { resolvedAt: new Date(now - 4 * 3600000).toISOString() })];
    assert.deepEqual(I.episodes(closed).map((o) => o.id), ["y", "z"], "reopened within 30 min of closing is the same episode");
  });
});

describe("fix that cannot hold", () => {
  it("says so when the memory fix keeps being set back by a change on the workload", () => {
    const mk = (id, d, o = {}) => ({ id, cluster: "c", signature: "wl:mlflow:mlflow-server", detectedAt: new Date(now - d * D).toISOString(), resolvedAt: new Date(now - d * D + 600000).toISOString(), approvedAt: new Date(now - d * D).toISOString(), remediation: { action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" }, ...o });
    const cur = { id: "cur", cluster: "c", signature: "wl:mlflow:mlflow-server", detectedAt: new Date(now).toISOString(), rca: { changes: [{ text: "2026-12-02T10:00:00Z mlflow-server revision 83 → 84: memory limit 778Mi → 389Mi", onPath: true }] } };
    const r = I.recurrence([mk("a", 5), mk("b", 3), cur], cur, { sameCluster: (x, y) => x === y, now });
    assert.match(r.resetAfterFix, /applied 2× but the limit is set back.*revision 83 → 84.*change it in Git/);
    assert.match(r.verdict, /^The memory fix was applied/);
  });
});
