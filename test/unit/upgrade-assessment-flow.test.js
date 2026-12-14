import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { runAssessment, raiseChange, refreshChange, changeStatusOf, dueReruns, rerunMessage, assessmentToken } from "../../src/services/upgrade-assessment-flow.js";
import * as STORE from "../../src/services/upgrade-assessment-store.js";

const cluster = {
  "/apis/config.openshift.io/v1/clusterversions/version": { status: { desired: { version: "4.16.21" } } },
  "/apis/kubevirt.io/v1": { kind: "APIResourceList" },
  "/apis/kubevirt.io/v1/virtualmachineinstances": { items: [
    { metadata: { name: "web-1", namespace: "apps" }, spec: { evictionStrategy: "LiveMigrate", domain: { memory: { guest: "4Gi" } } }, status: { phase: "Running", nodeName: "w1", conditions: [{ type: "LiveMigratable", status: "True" }] } },
    { metadata: { name: "db-vm-01", namespace: "fin" }, spec: { evictionStrategy: "LiveMigrateIfPossible", domain: { memory: { guest: "8Gi" } } }, status: { phase: "Running", nodeName: "w2", conditions: [{ type: "LiveMigratable", status: "False", reason: "DisksNotLiveMigratable" }] } },
  ] },
  "/api/v1/nodes": { items: [
    { metadata: { name: "w1", labels: { "node-role.kubernetes.io/worker": "" } }, spec: {}, status: { allocatable: { memory: "64Gi" }, conditions: [{ type: "Ready", status: "True" }] } },
    { metadata: { name: "w2", labels: { "node-role.kubernetes.io/worker": "" } }, spec: {}, status: { allocatable: { memory: "64Gi" }, conditions: [{ type: "Ready", status: "True" }] } },
  ] },
  "/apis/apps/v1/deployments": { items: [{ metadata: { name: "redis-cart", namespace: "shop" }, spec: { replicas: 1, selector: { matchLabels: { app: "redis-cart" } } }, status: { readyReplicas: 1 } }] },
};
const get = async (p) => { const k = Object.keys(cluster).find((x) => p === x || p.startsWith(`${x}?`)); if (!k) throw new Error("404"); return cluster[k]; };
const preflight = async () => ({ summary: { total: 22, pass: 22, warning: 0, fail: 0 }, checks: [], allOLMOperators: [] });

describe("upgrade assessment flow", () => {
  beforeEach(() => STORE._resetStore());

  it("runs, saves with an ID, and links callers from the knowledge graph", async () => {
    const rec = await runAssessment({ cluster: "cluster01", targetVersion: "4.17.12", conversationId: "conv-1", get, preflight, callersFor: async () => ["cartservice"] });
    assert.match(rec.id, /^UPG-\d{4}-\d{4}$/);
    assert.equal(rec.fromVersion, "4.16.21");
    assert.equal(rec.verdict, "ready_with_impact");
    assert.equal(rec.vm.restart[0].name, "db-vm-01");
    assert.deepEqual(rec.apps.affected[0].callers, ["cartservice"]);
    assert.equal(rec.conversationId, "conv-1");
    assert.equal((await STORE.getAssessment(rec.id)).id, rec.id);
    assert.equal(assessmentToken(rec), `@@UPGRADE_ASSESSMENT|{"id":"${rec.id}","cluster":"cluster01","targetVersion":"4.17.12"}@@`);
  });

  it("requires a target version", async () => {
    await assert.rejects(runAssessment({ get, preflight }), /target version/);
  });

  it("raises the change with impact text and attachments, then follows approval", async () => {
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    let sent = null; const attached = [];
    const snow = { configured: true, create: async (p) => { sent = p; return { result: { number: "CHG0031207", sys_id: "abc", state: "-4" } }; }, attach: async (_t, _s, name) => attached.push(name) };
    const out = await raiseChange(rec.id, { snow, who: "karuppu" });
    assert.equal(out.change.number, "CHG0031207");
    assert.equal(out.change.status, "pending");
    assert.equal(out.change.state, "Assess");
    assert.match(sent.description, /db-vm-01/);
    assert.match(sent.shortDescription, new RegExp(rec.id));
    assert.match(sent.backoutPlan, /does not support version downgrade/);
    assert.equal(attached.length, 3);
    // Raising twice returns the same change.
    assert.equal((await raiseChange(rec.id, { snow })).change.number, "CHG0031207");
    // CAB approves; the status persists on the assessment.
    const approved = await refreshChange(rec.id, { getRecord: async () => ({ result: { state: "-2", approval: "approved", start_date: "2026-12-15 02:00:00" } }) });
    assert.equal(approved.change.status, "approved");
    assert.equal(approved.change.plannedStart, "2026-12-15 02:00:00");
    assert.equal((await STORE.getAssessment(rec.id)).change.status, "approved");
  });

  it("saves locally when ServiceNow is not connected, and refuses a blocked assessment", async () => {
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    const out = await raiseChange(rec.id, { snow: { configured: false } });
    assert.equal(out.change.status, "local");
    assert.match(out.change.number, /^LOCAL-UPG-/);
    const blocked = await STORE.saveAssessment({ ...rec, id: undefined, targetVersion: "4.17.13", verdict: "blocked" });
    await assert.rejects(raiseChange(blocked.id, { snow: { configured: false } }), (e) => e.code === "risk_acceptance_required");
  });

  it("a blocked assessment can go to the change board only with an accepted risk, recorded everywhere", async () => {
    const base = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    const blocked = await STORE.saveAssessment({ ...base, id: undefined, targetVersion: "4.17.13", verdict: "blocked", blockers: ["vendor-db 3.1 does not support 4.17.13"] });
    let sent = null;
    const snow = { configured: true, create: async (p) => { sent = p; return { result: { number: "CHG9", sys_id: "s9", state: "-5" } }; } };
    await assert.rejects(raiseChange(blocked.id, { snow }), (e) => e.code === "risk_acceptance_required" && e.status === 409 && e.blockers.length === 1);
    await assert.rejects(raiseChange(blocked.id, { snow, acceptRisk: { reason: "too short", acknowledged: true } }), /at least 15/);
    await assert.rejects(raiseChange(blocked.id, { snow, acceptRisk: { reason: "Vendor confirmed 4.17 support in writing", acknowledged: false } }), /accept the risk/);
    const out = await raiseChange(blocked.id, { snow, who: "admin1", acceptRisk: { reason: "Vendor confirmed 4.17 support in writing", acknowledged: true } });
    assert.equal(out.change.number, "CHG9");
    assert.equal(out.change.riskAccepted.by, "admin1");
    assert.deepEqual(out.change.riskAccepted.blockers, ["vendor-db 3.1 does not support 4.17.13"]);
    assert.match(sent.shortDescription, /^\[RISK ACCEPTED\]/);
    assert.equal(sent.risk, "high");
    assert.match(sent.description, /RISK ACCEPTED — the pre-check did not pass[\s\S]*Vendor confirmed[\s\S]*vendor-db 3\.1/);
    assert.match(sent.justification, /risk accepted by admin1/);
    assert.equal((await STORE.getAssessment(blocked.id)).change.riskAccepted.reason, "Vendor confirmed 4.17 support in writing");
  });

  it("maps ServiceNow states", () => {
    assert.equal(changeStatusOf({ state: "-4" }).status, "pending");
    assert.equal(changeStatusOf({ state: "-3", approval: "approved" }).status, "approved");
    assert.equal(changeStatusOf({ state: "4" }).status, "rejected");
    assert.equal(changeStatusOf({ approval: "rejected" }).status, "rejected");
    assert.equal(changeStatusOf({ state: "3" }).status, "closed");
  });

  it("schedules a re-run before the window and on a newer patch, once", () => {
    const now = Date.parse("2026-12-14T02:30:00Z");
    const list = [
      { id: "UPG-2026-0001", cluster: "c1", targetVersion: "4.17.12", status: "current", change: { status: "approved", plannedStart: "2026-12-15 02:00:00" } },
      { id: "UPG-2026-0002", cluster: "c2", targetVersion: "4.16.30", status: "current", change: null },
      { id: "UPG-2026-0003", cluster: "c3", targetVersion: "4.17.12", status: "current", auto: "before-window", change: { status: "approved", plannedStart: "2026-12-15 02:00:00" } },
      { id: "UPG-2026-0004", cluster: "c4", targetVersion: "4.17.12", status: "superseded", change: { status: "approved", plannedStart: "2026-12-15 02:00:00" } },
    ];
    const due = dueReruns(list, { now, updates: { c2: ["4.16.31", "4.16.32", "4.17.1"] } });
    assert.deepEqual(due, [
      { id: "UPG-2026-0001", cluster: "c1", targetVersion: "4.17.12", reason: "before-window" },
      { id: "UPG-2026-0002", cluster: "c2", targetVersion: "4.16.32", reason: "new-version" },
    ]);
    // Window more than a day away: not yet.
    assert.equal(dueReruns(list.slice(0, 1), { now: Date.parse("2026-12-13T00:00:00Z") }).length, 0);
  });

  it("answers follow-ups from the open report, and only about what is in it", async () => {
    const { answerFromAssessment } = await import("../../src/services/upgrade-assessment-flow.js");
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight, callersFor: async () => ["cartservice"] });
    assert.match(answerFromAssessment(rec, "why will db-vm-01 restart?"), /will restart.*ReadWriteOnce/s);
    assert.match(answerFromAssessment(rec, "and web-1?"), /live-migrates/);
    assert.match(answerFromAssessment(rec, "what happens to redis-cart during the upgrade?"), /Single replica.*cartservice/s);
    assert.match(answerFromAssessment(rec, "how long is the window?"), /Window needed/);
    assert.equal(answerFromAssessment(rec, "show me pods in kube-system"), null);
  });

  it("a re-run supersedes, keeps the change and lists what changed", async () => {
    const a = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", conversationId: "conv-9", get, preflight });
    await STORE.updateAssessment(a.id, { change: { number: "CHG1", status: "approved" } });
    cluster["/apis/apps/v1/deployments"].items[0].spec.replicas = 2;
    const b = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", auto: "before-window", get, preflight });
    cluster["/apis/apps/v1/deployments"].items[0].spec.replicas = 1;
    assert.equal(b.supersedes, a.id);
    assert.equal(b.change.number, "CHG1");
    assert.equal(b.conversationId, "conv-9");
    assert.ok(b.changes.some((c) => /redis-cart/.test(c.item) && c.kind === "fixed"));
    assert.match(rerunMessage(b, "before-window"), /Re-assessed before the change window \(CHG1\)/);
    assert.match(rerunMessage(b, "before-window"), /@@UPGRADE_ASSESSMENT\|/);
  });
});

describe("cluster separation: a spoke never stores its records as the hub", () => {
  it("ownCluster / ownClusterName / storeCluster", async () => {
    const { ownCluster, ownClusterName } = await import("../../src/utils/cluster-id.js");
    const spoke = { MCP_MODE: "spoke", CLUSTER_NAME: "Cluster01" };
    assert.equal(ownCluster("local", spoke), "Cluster01");
    assert.equal(ownCluster("", spoke), "Cluster01");
    assert.equal(ownCluster("cluster02", spoke), "cluster02");
    assert.equal(ownCluster("local", {}), "local"); // the hub
    assert.equal(ownClusterName("local", { MCP_MODE: "spoke", CLUSTER_NAME: "hub-cluster" }), "local"); // the hub's own agent
    assert.equal(ownClusterName("local", spoke), "Cluster01");
  });

  it("an assessment saved on a spoke is filed under the spoke and listed only there", async () => {
    STORE._resetStore();
    const prev = { mode: process.env.MCP_MODE, name: process.env.CLUSTER_NAME };
    process.env.MCP_MODE = "spoke"; process.env.CLUSTER_NAME = "Cluster01";
    try {
      const rec = await runAssessment({ cluster: "local", targetVersion: "4.17.12", get, preflight });
      assert.equal(rec.cluster, "cluster01");
      assert.equal((await STORE.listAssessments({ cluster: "local" }))[0].id, rec.id); // the spoke asks for "local" = itself
    } finally { process.env.MCP_MODE = prev.mode ?? ""; process.env.CLUSTER_NAME = prev.name ?? ""; if (prev.mode === undefined) delete process.env.MCP_MODE; if (prev.name === undefined) delete process.env.CLUSTER_NAME; }
    // On the hub, the hub's own list does not contain it; the spoke's does.
    assert.equal((await STORE.listAssessments({ cluster: "local" })).length, 0);
    assert.equal((await STORE.listAssessments({ cluster: "Cluster01" })).length, 1);
  });
});

describe("hub-side correction for spokes on older versions", () => {
  it("a row saved as local whose conversation belongs to a spoke is filed under the spoke", async () => {
    const { _effective } = await import("../../src/services/upgrade-assessment-store.js");
    assert.equal(_effective({ data: { id: "UPG-1", cluster: "local" }, conv_cluster: "Cluster01" }).cluster, "cluster01");
    assert.equal(_effective({ data: { id: "UPG-2", cluster: "local" }, conv_cluster: "local" }).cluster, "local");
    assert.equal(_effective({ data: { id: "UPG-3", cluster: "local" }, conv_cluster: "hub-cluster" }).cluster, "local"); // the hub's own agent
    assert.equal(_effective({ data: { id: "UPG-4", cluster: "cluster02" }, conv_cluster: "Cluster01" }).cluster, "cluster02"); // never re-file a tagged row
    assert.equal(_effective({ data: { id: "UPG-5", cluster: "local" } }).cluster, "local");
  });
});

describe("star, lock and remove", () => {
  beforeEach(() => STORE._resetStore());
  it("stars are per user", async () => {
    const { setStar } = await import("../../src/services/upgrade-assessment-flow.js");
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    await setStar(rec.id, "anu", true);
    const b = await setStar(rec.id, "ravi", true);
    assert.deepEqual(b.starredBy.sort(), ["anu", "ravi"]);
    assert.deepEqual((await setStar(rec.id, "anu", false)).starredBy, ["ravi"]);
    assert.deepEqual((await STORE.listAssessments({ cluster: "c1" }))[0].starredBy, ["ravi"]);
  });

  it("a locked assessment cannot be removed; only the locker or an admin unlocks", async () => {
    const { setLock, removeAssessment } = await import("../../src/services/upgrade-assessment-flow.js");
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    await setLock(rec.id, "anu", true, { reason: "evidence for audit" });
    await assert.rejects(removeAssessment(rec.id, "ravi"), (e) => e.code === "locked" && /locked by anu/.test(e.message));
    await assert.rejects(setLock(rec.id, "ravi", false), /only they or an administrator/);
    assert.equal((await setLock(rec.id, "anu", false)).locked, null);
    await removeAssessment(rec.id, "ravi");
    assert.equal(await STORE.getAssessment(rec.id), null);
  });

  it("raising a change locks the assessment; while the change is open only an admin can unlock", async () => {
    const { setLock, removeAssessment } = await import("../../src/services/upgrade-assessment-flow.js");
    const rec = await runAssessment({ cluster: "c1", targetVersion: "4.17.12", get, preflight });
    const snow = { configured: true, create: async () => ({ result: { number: "CHG77", sys_id: "x", state: "-4" } }) };
    const out = await raiseChange(rec.id, { snow, who: "anu" });
    assert.equal(out.locked.by, "system");
    assert.match(out.locked.reason, /CHG77/);
    await assert.rejects(removeAssessment(rec.id, "anu"), /locked \(change CHG77 raised\)/);
    await assert.rejects(setLock(rec.id, "anu", false), /only an administrator/);
    assert.equal((await setLock(rec.id, "admin", false, { isAdmin: true })).locked, null);
  });
});

describe("spoke-aware cluster keys for every store", () => {
  const withEnv = async (env, fn) => {
    const keep = { MCP_MODE: process.env.MCP_MODE, CLUSTER_NAME: process.env.CLUSTER_NAME };
    Object.assign(process.env, env);
    try { return await fn(); } finally { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
  it("on the hub nothing changes", async () => {
    const C = await import("../../src/utils/cluster-id.js");
    await withEnv({ MCP_MODE: "control", CLUSTER_NAME: "" }, () => {
      assert.equal(C.clusterKey("local"), "local");
      assert.equal(C.clusterKey("hub-cluster"), "local");
      assert.equal(C.clusterKey("Cluster01"), "cluster01");
      assert.equal(C.scopedKey("watcher_state"), "watcher_state");
      assert.ok(C.sameCluster("", "local"));
    });
  });
  it("on a spoke, 'local' is the spoke itself for keys, filters and per-cluster state", async () => {
    const C = await import("../../src/utils/cluster-id.js");
    await withEnv({ MCP_MODE: "spoke", CLUSTER_NAME: "Cluster01" }, () => {
      assert.equal(C.clusterKey("local"), "cluster01");
      assert.equal(C.clusterKey(""), "cluster01");
      assert.ok(C.sameCluster("Cluster01", "local"));       // its own records
      assert.ok(!C.sameCluster("hub-cluster", "local"));    // never the hub's
      assert.deepEqual(C.clusterAliases("local"), ["cluster01"]);
      assert.equal(C.ownClusterName("local"), "Cluster01");
      assert.equal(C.scopedKey("watcher_state"), "watcher_state@cluster01");
    });
  });
  it("the hub's own agent still keys as the hub", async () => {
    const C = await import("../../src/utils/cluster-id.js");
    await withEnv({ MCP_MODE: "spoke", CLUSTER_NAME: "hub-cluster" }, () => {
      assert.equal(C.clusterKey("local"), "local");
      assert.equal(C.ownClusterName("local"), "local");
      assert.equal(C.scopedKey("watcher_state"), "watcher_state");
    });
  });
});
