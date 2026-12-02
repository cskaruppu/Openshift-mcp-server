import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as ORCH from "../../src/services/incident-orchestrator.js";
import * as IM from "../../src/services/incident-manager.js";
import * as RS from "../../src/services/ai-ops-reset.js";

const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
const sess = (o) => ({ state: "awaiting_approval", severity: "SEV-2", namespace: "shop", target: "cart", detectedAt: ago(48), updatedAt: ago(48), ...o });
const fakeCheck = (map) => async (s) => map[s.id] || { verdict: "unknown", detail: "n/a" };

describe("Start fresh", () => {
  beforeEach(() => {
    RS._resetForTest();
    ORCH._seedSessionsForTest([
      sess({ id: "a", cluster: "local", title: "OOMKilled — mlflow/mlflow-server", namespace: "mlflow", target: "mlflow-server", incidentNumber: "INC1", incidentSysId: "x1" }),
      sess({ id: "b", cluster: "local", title: "ZeroReadyReplicas — demo-sql/mysql", state: "closed", detectedAt: ago(2500) }),
      sess({ id: "c", cluster: "hub-cluster", title: "CrashLoopBackOff — demo-sql/mysql" }),
      sess({ id: "d", cluster: "Cluster01", title: "PodPending — shop/cart" }),
    ]);
    IM._seedIncidentsForTest([
      { incident_id: "r1", title: "old", severity: "SEV-3", status: "declared", cluster: "local", created_at: ago(2000), timeline: [] },
      { incident_id: "r2", title: "other cluster", severity: "SEV-3", status: "investigating", cluster: "Cluster01", created_at: ago(2000), timeline: [] },
    ]);
  });

  it("previews only the selected cluster", async () => {
    const pv = await RS.preview("local");
    assert.equal(pv.counts.sessions, 3);
    assert.equal(pv.counts.records, 1);
    assert.equal(pv.oldest[0].id, "b");
    assert.equal((await RS.preview("Cluster01")).counts.sessions, 1);
  });

  it("checks each waiting incident, archives, counts from now, and can be undone", async () => {
    const out = await RS.run("local", { by: "admin", check: fakeCheck({ a: { verdict: "present", detail: "1 of 1 pods not healthy" }, c: { verdict: "gone", detail: "demo-sql no longer exists" } }) });
    assert.equal(out.counts.archivedSessions, 3);
    assert.equal(out.counts.archivedRecords, 1);
    assert.deepEqual(out.recheck, { present: 1, gone: 1, cleared: 0, unknown: 0 });
    assert.equal((await ORCH.listSessions({ cluster: "local" })).length, 0);
    assert.equal((await ORCH.listSessions({ cluster: "Cluster01" })).length, 1, "other clusters untouched");
    assert.equal((await ORCH.listArchivedSessions({ cluster: "local" })).length, 3);
    assert.equal((await IM.listIncidents({ cluster: "local", status: "declared" })).total, 0);
    assert.equal((await IM.listIncidents({ cluster: "Cluster01", status: "investigating" })).total, 1);
    const last = await RS.lastReset("hub-cluster");
    assert.equal(last.id, out.id); assert.equal(last.canUndo, true);
    const u = await RS.undo("local", { by: "admin" });
    assert.equal(u.sessions, 3); assert.equal(u.records, 1);
    assert.equal((await ORCH.listSessions({ cluster: "local" })).length, 3);
    assert.equal(await RS.lastReset("local"), null);
  });

  it("can keep the fixes waiting for approval", async () => {
    const out = await RS.run("local", { recheck: false, keepWaiting: true });
    assert.equal(out.counts.archivedSessions, 1);
    assert.deepEqual((await ORCH.listSessions({ cluster: "local" })).map((s) => s.id).sort(), ["a", "c"]);
  });

  it("writes the archive as CSV", async () => {
    const csv = RS.toCsv(await RS.preview("local"));
    assert.match(csv, /^kind,id,title/);
    assert.match(csv, /incident,a,OOMKilled — mlflow\/mlflow-server/);
    assert.match(csv, /register,r1,old/);
  });
});

describe("Previous ServiceNow instance", () => {
  beforeEach(() => {
    Object.assign(process.env, { SERVICENOW_INSTANCE: "https://new-itsm.service-now.com", SERVICENOW_USERNAME: "u", SERVICENOW_PASSWORD: "p" });
    ORCH._seedSessionsForTest([
      sess({ id: "old", cluster: "local", incidentSysId: "s1", incidentNumber: "INC0012443" }),
      sess({ id: "new", cluster: "local", incidentSysId: "s2", incidentNumber: "INC0000214", snowInstance: "new-itsm.service-now.com" }),
    ]);
  });
  it("never updates tickets raised in the previous instance", async () => {
    assert.equal(ORCH.currentSnowInstance(), "new-itsm.service-now.com");
    const n = await ORCH.markOtherInstanceTickets("https://old-dev.service-now.com/");
    assert.equal(n, 1);
    const old = await ORCH.getIncidentSession("old"), nw = await ORCH.getIncidentSession("new");
    assert.equal(old.previousInstance, true); assert.equal(old.snowInstance, "old-dev.service-now.com");
    assert.equal(ORCH.ticketLive(old), false);
    assert.equal(ORCH.ticketLive(nw), true);
  });
});

describe("Automatic expiry and per-cluster self-heal", () => {
  beforeEach(() => ORCH._seedSessionsForTest([
    sess({ id: "gone", cluster: "local", signature: "s-gone" }),
    sess({ id: "still", cluster: "local", signature: "s-still" }),
    sess({ id: "fresh", cluster: "local", signature: "s-fresh", updatedAt: ago(1), detectedAt: ago(1) }),
    sess({ id: "done", cluster: "local", state: "closed", closedAt: ago(24 * 10), updatedAt: ago(24 * 10) }),
    sess({ id: "remote", cluster: "Cluster01", signature: "s-remote", updatedAt: ago(1) }),
  ]));
  it("closes waiting incidents that are no longer on the cluster, keeps the rest, archives finished ones", async () => {
    const r = await ORCH.expireStale({ check: fakeCheck({ gone: { verdict: "gone", detail: "shop/cart no longer exists" }, still: { verdict: "present", detail: "CrashLoopBackOff" } }) });
    assert.deepEqual(r.cleared, ["gone"]);
    assert.deepEqual(r.kept, ["still"]);
    assert.equal(r.archived, 1);
    const g = await ORCH.getIncidentSession("gone");
    assert.equal(g.state, "closed"); assert.match(g.verification.summary, /no longer exists/);
    assert.equal((await ORCH.getIncidentSession("fresh")).state, "awaiting_approval");
  });
  it("does not close another cluster's incident because this cluster does not show it", async () => {
    for (let i = 0; i < 5; i++) await ORCH.reconcileSelfHealed(["s-still", "s-gone", "s-fresh"], { cluster: "local" });
    assert.equal((await ORCH.getIncidentSession("remote")).state, "awaiting_approval");
  });
});
