import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statusOf, fixedBy, lifecycle, resolvedRecently, listIncidents, resolvedMessage, toCsv, fmtDuration } from "../../src/services/incident-status.js";

const NOW = Date.parse("2026-12-03T15:00:00Z");
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const h = (...pairs) => pairs.map(([to, m]) => ({ to, at: iso(m) }));

const waiting = { id: "a", title: "CrashLoopBackOff — shop/checkout", severity: "SEV-1", state: "awaiting_approval", detectedAt: iso(60), incidentNumber: "INC4", rca: { rootCause: "redis-cart scaled to 0", confidenceScore: 90 }, history: h(["triaged", 59], ["inc_raised", 59], ["awaiting_approval", 55]) };
const verifying = { id: "b", title: "OOMKilled — mlflow/mlflow-server", severity: "SEV-2", state: "verifying", detectedAt: iso(1100), approvedAt: iso(2), approvedBy: "admin", remediatedAt: iso(1), verifyProgress: { attempt: 2, of: 12 }, incidentNumber: "INC1", rca: { rootCause: "limit too low", confidenceScore: 91 }, investigation: { at: iso(1090), steps: new Array(9) }, history: h(["inc_raised", 1099], ["awaiting_approval", 1095], ["approved", 2], ["remediating", 1], ["verifying", 1]) };
const fixedManual = { ...verifying, id: "c", state: "closed", resolvedAt: iso(30), closedAt: iso(29), ticketClosed: true, changeId: "chg1", remediation: { command: "oc set resources", reversible: true }, verification: { ok: true, summary: "2/2 pods ready, 0 new restarts", attempts: 2 }, detectedAt: iso(36), approvedAt: iso(32) };
const fixedAuto = { id: "d", title: "CrashLoopBackOff — batch/report-job", severity: "SEV-2", state: "closed", autoApproved: true, approvedBy: "auto-remediation (policy v7)", detectedAt: iso(400), resolvedAt: iso(396), closedAt: iso(395), changeId: "chg2", remediation: { command: "oc rollout undo" }, verification: { ok: true, summary: "stable" }, history: [] };
const healed = { id: "e", title: "PodPending — ml/notebook", state: "closed", selfHealed: true, detectedAt: iso(500), resolvedAt: iso(488), closedAt: iso(488), verification: { ok: true }, history: [] };
const expired = { ...healed, id: "f", expired: true };
const escalated = { id: "g", title: "ImagePullBackOff — batch/export", severity: "SEV-3", state: "escalated", detectedAt: iso(200), escalationReason: "verification did not pass", history: h(["approved", 190], ["remediating", 189], ["verifying", 188], ["rolled_back", 180], ["escalated", 180]) };
const archived = { id: "h", title: "ZeroReadyReplicas — demo-sql/mysql", severity: "SEV-1", state: "awaiting_approval", detectedAt: iso(60 * 24 * 100), archived: { reason: "Start fresh", check: { verdict: "gone" } }, previousInstance: true, incidentNumber: "INC0012443" };
const ALL = [waiting, verifying, fixedManual, fixedAuto, healed, expired, escalated, archived];

describe("incident status", () => {
  it("groups each incident", () => {
    assert.deepEqual(ALL.map((s) => statusOf(s).group), ["open", "fixing", "resolved", "resolved", "resolved", "resolved", "escalated", "archived"]);
    assert.equal(statusOf(waiting).label, "waiting for approval");
    assert.equal(statusOf(verifying).label, "fixing · verifying 2 of 12");
    assert.equal(statusOf(fixedAuto).label, "resolved · auto");
    assert.equal(statusOf(escalated).label, "escalated · fix didn't hold");
    assert.equal(statusOf(archived).label, "archived · gone from cluster");
  });
  it("says who fixed it", () => {
    assert.equal(fixedBy(fixedManual), "admin");
    assert.equal(fixedBy(fixedAuto), "policy v7");
    assert.equal(fixedBy(healed), "no fix needed");
    assert.equal(fixedBy(archived), "Start fresh");
    assert.equal(fixedBy(waiting), null);
  });
  it("lists the last 24 h of resolved incidents, without quiet expiries", () => {
    const r = resolvedRecently(ALL, { now: NOW });
    assert.deepEqual(r.rows.map((x) => x.id), ["c", "d", "e"]);
    assert.equal(r.byApproval, 1); assert.equal(r.automatic, 1); assert.equal(r.selfHealed, 1);
    assert.equal(r.rows[0].undo, true);
    assert.equal(r.rows[2].undo, false);
    assert.equal(r.medianMs, 6 * 60000);
  });
  it("filters All incidents and counts each status", () => {
    const all = listIncidents(ALL, { now: NOW });
    assert.deepEqual(all.counts, { all: 8, open: 1, fixing: 1, resolved: 4, auto: 1, escalated: 1, archived: 1 });
    assert.deepEqual(listIncidents(ALL, { status: "auto", now: NOW }).rows.map((r) => r.id), ["d"]);
    assert.equal(listIncidents(ALL, { status: "resolved", now: NOW }).rows.length, 4);
    assert.deepEqual(listIncidents(ALL, { severity: "SEV-1", now: NOW }).rows.map((r) => r.id), ["a", "h"]);
    assert.equal(listIncidents(ALL, { days: 7, now: NOW }).counts.all, 7);
    assert.deepEqual(listIncidents(ALL, { q: "inc0012443", now: NOW }).rows.map((r) => r.id), ["h"]);
    assert.equal(listIncidents(ALL, { now: NOW }).rows.find((r) => r.id === "h").ticketState, "previous instance");
    assert.match(toCsv(listIncidents(ALL, { now: NOW }).rows).split("\n")[0], /^incidentNumber,title/);
  });
  it("draws the timeline: verifying is the current step", () => {
    const l = lifecycle(verifying, { now: NOW });
    assert.deepEqual(l.steps.map((s) => s.state), ["done", "done", "done", "done", "done", "now", "todo", "todo"]);
    assert.equal(l.steps[5].detail, "check 2 of 12");
    assert.equal(l.steps[3].detail, "9 checks");
    assert.equal(l.steps[6].detail, "usually ~2 min");
  });
  it("waiting incident: Approved is the current step, waiting time counted", () => {
    const l = lifecycle(waiting, { now: NOW });
    const cur = l.steps.find((s) => s.state === "now");
    assert.equal(cur.key, "approved"); assert.equal(cur.detail, "waiting for you");
    assert.equal(l.waitMs, 55 * 60000);
  });
  it("self-healed skips the fix steps; escalated ends at Escalated", () => {
    assert.ok(!lifecycle(healed, { now: NOW }).steps.some((s) => s.key === "fixing"));
    assert.ok(lifecycle(healed, { now: NOW }).steps.every((s) => s.state === "done"));
    const e = lifecycle(escalated, { now: NOW }).steps;
    assert.equal(e.at(-1).key, "escalated"); assert.equal(e.at(-1).state, "now"); assert.ok(e.at(-1).bad);
  });
  it("writes the resolved message", () => {
    const m = resolvedMessage({ ...fixedManual, cluster: "Cluster01", namespace: "mlflow", gitops: { pr: { number: 43 } } }, { link: "https://x/?intel=incident&session=c" });
    assert.match(m.title, /^✓ Resolved: OOMKilled/);
    assert.match(m.message, /INC1 \(resolved\)/);
    assert.match(m.message, /approved by admin/);
    assert.match(m.message, /Git PR #43/);
    assert.deepEqual(m.actions.map((a) => a.label), ["Final RCA", "Undo", "Open incident"]);
    assert.match(resolvedMessage(healed).message, /Cleared on its own/);
  });
  it("formats durations", () => {
    assert.equal(fmtDuration(18 * 3600000 + 22 * 60000), "18 h 22 m");
    assert.equal(fmtDuration(4 * 60000), "4 m");
    assert.equal(fmtDuration(null), "—");
  });
});
