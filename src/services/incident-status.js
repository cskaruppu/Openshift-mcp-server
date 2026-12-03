/**
 * Where each incident stands, end to end, in plain words:
 *  - statusOf:   open / fixing / resolved / escalated / archived, with a label
 *  - lifecycle:  the steps Detected → Ticket raised → Root cause → Investigated →
 *                Approved → Fixing · verifying → Verified → Closed (done / now / todo)
 *  - listIncidents: the All incidents list with counts and filters
 *  - resolvedRecently: what Needs you shows under "Resolved in the last 24 h"
 *  - resolvedMessage: the Teams / Slack "✓ Resolved" message
 * Pure functions over incident sessions, so the hub and tests share them.
 */

const t = (x) => (x ? Date.parse(x) : NaN);
const DAY = 86400000;

const OPEN = new Set(["detected", "triaged", "inc_raised", "fix_proposed", "dry_run_passed", "awaiting_approval"]);
const FIXING = new Set(["approved", "remediating", "verifying"]);

/** How the incident ended (or is going), for the badge and the filters. */
export function statusOf(s = {}) {
  if (s.archived) {
    const v = s.archived.check?.verdict;
    const why = v === "gone" ? "gone from cluster" : v === "cleared" ? "cleared" : s.archived.reason === "Start fresh" ? "Start fresh" : "kept 90 days";
    return { group: "archived", label: `archived · ${why}` };
  }
  const st = s.state;
  if (OPEN.has(st)) return { group: "open", label: st === "awaiting_approval" ? "waiting for approval" : st === "detected" || st === "triaged" ? "finding the root cause" : "preparing the fix" };
  if (FIXING.has(st)) {
    const v = s.verifyProgress;
    return { group: "fixing", label: st === "verifying" && v ? `fixing · verifying ${v.attempt} of ${v.of}` : st === "verifying" ? "fixing · verifying" : "fixing" };
  }
  if (st === "escalated" || st === "rolled_back" || st === "failed") {
    const why = s.state === "failed" || /failed on apply/i.test(s.escalationReason || "") ? "fix failed" : (s.history || []).some((h) => h.to === "rolled_back") ? "fix didn't hold" : "needs a person";
    return { group: "escalated", label: `escalated · ${why}` };
  }
  if (st === "rejected" || (st === "closed" && (s.history || []).some((h) => h.to === "rejected"))) return { group: "resolved", label: "closed · fix rejected" };
  if (st === "resolved" || st === "closed") {
    if (s.closedExternally && !s.resolvedAt) return { group: "resolved", label: "closed in ServiceNow" };
    if (s.selfHealed) return { group: "resolved", label: s.expired ? "resolved · gone from cluster" : "resolved · cleared on its own" };
    return { group: "resolved", label: s.autoApproved ? "resolved · auto" : "resolved · verified" };
  }
  return { group: "open", label: st || "open" };
}

/** Who fixed it: a person, the policy, the cluster itself, or nobody. */
export function fixedBy(s = {}) {
  const g = statusOf(s).group;
  if (s.archived && !s.resolvedAt) return s.archived.reason === "Start fresh" ? "Start fresh" : "—";
  if (g !== "resolved" && g !== "archived") return null;
  if (s.selfHealed) return "no fix needed";
  if (s.closedExternally && !s.resolvedAt) return "closed in ServiceNow";
  if (s.autoApproved) return (String(s.approvedBy || "").match(/policy v\d+/) || ["auto-remediation policy"])[0].replace(/^policy/, "policy");
  return s.approvedBy || "operator";
}

/** Milliseconds from detection to the verified fix (null while open). */
export function timeToFixMs(s = {}) {
  const a = t(s.detectedAt || s.createdAt), b = t(s.resolvedAt);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}
/** Milliseconds the fix waited for a person (ready → approved; or ready → now while waiting). */
export function waitMs(s = {}, now = Date.now()) {
  const ready = (s.history || []).find((h) => h.to === "awaiting_approval");
  if (!ready) return null;
  const end = t(s.approvedAt) || (s.state === "awaiting_approval" ? now : NaN);
  return Number.isFinite(end) ? Math.max(0, end - t(ready.at)) : null;
}

export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1) return "< 1 m";
  if (m < 60) return `${m} m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} m`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

const firstAt = (s, states) => (s.history || []).find((h) => states.includes(h.to))?.at || null;

/**
 * The incident's steps for the status timeline. Each step is done, now or todo,
 * with when it happened and a short detail. A fix that did not hold ends the
 * line at "Escalated" (shown in red) instead of Verified / Closed.
 */
export function lifecycle(s = {}, { now = Date.now(), verifyOf = 12 } = {}) {
  const r = s.rca || {};
  const steps = [
    { key: "detected", label: "Detected", at: s.detectedAt || s.createdAt || null, detail: s.signal || null },
    { key: "ticket", label: "Ticket raised", at: s.incidentNumber ? (firstAt(s, ["inc_raised"]) || s.ticketRaisedAt || s.detectedAt) : null, detail: s.incidentNumber || null, skip: !s.incidentNumber && !OPEN.has(s.state) },
    { key: "rca", label: "Root cause", at: r.rootCause ? (r.generatedAt || firstAt(s, ["triaged"]) || s.detectedAt || null) : null, detail: r.confidenceScore != null ? `confidence ${r.confidenceScore}` : null },
    { key: "investigated", label: "Investigated", at: s.investigation?.at || null, detail: s.investigation?.steps ? `${s.investigation.steps.length} checks` : null, skip: !s.investigation },
    { key: "approved", label: "Approved", at: s.approvedAt || firstAt(s, ["approved"]), detail: s.approvedAt || firstAt(s, ["approved"]) ? (s.autoApproved ? "auto-remediation policy" : s.approvedBy || "operator") : null },
    { key: "fixing", label: "Fixing · verifying", at: s.remediatedAt || firstAt(s, ["remediating"]), detail: s.state === "verifying" && s.verifyProgress ? `check ${s.verifyProgress.attempt} of ${s.verifyProgress.of}` : s.verification?.attempts ? `${s.verification.attempts} check(s)` : null },
    { key: "verified", label: "Verified", at: s.resolvedAt || null, detail: s.verification?.ok ? (s.selfHealed ? "cleared on its own" : (s.verification.summary || "").slice(0, 60)) : null },
    { key: "closed", label: "Closed", at: s.closedAt || null, detail: s.closedAt ? (s.ticketClosed ? `${s.incidentNumber || "ticket"} resolved with RCA` : "closed") : null },
  ];
  // Self-healed incidents skip the fix steps.
  if (s.selfHealed) for (const k of ["approved", "fixing"]) { const x = steps.find((y) => y.key === k); x.skip = true; }
  const g = statusOf(s).group;
  // A finished incident shows only the steps it went through.
  let list = steps.filter((x) => !x.skip && !(g === "resolved" && !x.at && !["verified", "closed"].includes(x.key)));
  if (g === "escalated") {
    const lastDone = list.reduce((i, x, j) => (x.at ? j : i), -1);
    list = list.slice(0, lastDone + 1);
    list.push({ key: "escalated", label: "Escalated", at: firstAt(s, ["escalated"]) || s.updatedAt || null, detail: statusOf(s).label.replace(/^escalated · /, ""), bad: true });
  }
  // done / now / todo
  // The current step is the one after the last step that happened.
  const last = list.reduce((i, x, j) => (x.at ? j : i), -1);
  let nowIdx = last + 1 < list.length ? last + 1 : -1;
  if (g === "escalated") nowIdx = list.length - 1;
  // While the fix is being applied and checked, that step is the current one.
  if (g === "fixing") nowIdx = list.findIndex((x) => x.key === (s.state === "approved" ? "approved" : "fixing"));
  const out = list.map((x, i) => ({ ...x, state: g === "escalated" ? (i === nowIdx ? "now" : "done") : nowIdx === -1 || i < nowIdx ? "done" : i === nowIdx ? "now" : "todo" }));
  // Hints for steps still to come.
  for (const x of out) {
    if (x.state === "now" && x.key === "approved" && !x.detail) x.detail = "waiting for you";
    if (x.state === "now" && x.key === "fixing" && !x.detail) x.detail = "applying";
    if (x.state === "todo" && x.key === "verified") x.detail = `usually ~${Math.max(1, Math.round(verifyOf * 10 / 60))} min`;
    if (x.state === "todo" && x.key === "closed") x.detail = "ticket resolved with RCA";
  }
  const sinceStart = (s.resolvedAt ? t(s.resolvedAt) : now) - t(s.detectedAt || s.createdAt);
  return {
    status: statusOf(s), steps: out,
    waitMs: waitMs(s, now), timeToFixMs: timeToFixMs(s),
    elapsedMs: Number.isFinite(sinceStart) ? sinceStart : null,
  };
}

/** Sessions resolved in the last `hours` (default 24), newest first. */
export function resolvedRecently(all = [], { hours = 24, now = Date.now() } = {}) {
  const rows = all.filter((s) => !s.archived && s.resolvedAt && now - t(s.resolvedAt) <= hours * 3600000 && !(s.selfHealed && s.expired))
    .sort((a, b) => t(b.resolvedAt) - t(a.resolvedAt))
    .map(row);
  const times = rows.map((r) => r.timeToFixMs).filter((x) => x != null).sort((a, b) => a - b);
  return {
    hours, rows,
    byApproval: rows.filter((r) => r.how === "approval").length,
    automatic: rows.filter((r) => r.how === "auto").length,
    selfHealed: rows.filter((r) => r.how === "self").length,
    medianMs: times.length ? times[Math.floor((times.length - 1) / 2)] : null,
  };
}

/** One row for the lists. */
export function row(s) {
  const st = statusOf(s);
  return {
    id: s.id, title: s.title || s.signature, namespace: s.namespace || null, target: s.target || null,
    severity: s.severity || null, status: st.group, statusLabel: st.label,
    incidentNumber: s.incidentNumber || null,
    ticketState: s.previousInstance ? "previous instance" : s.archived ? (s.ticketClosed ? "Resolved" : s.incidentNumber ? "left open" : "—") : s.ticketClosed || s.closedExternally ? "Resolved" : s.incidentNumber ? (st.group === "resolved" ? "Resolved" : "In Progress") : null,
    openedAt: s.detectedAt || s.createdAt || null, resolvedAt: s.resolvedAt || null, closedAt: s.closedAt || null,
    timeToFixMs: timeToFixMs(s), fixedBy: fixedBy(s),
    how: s.selfHealed ? "self" : s.autoApproved ? "auto" : s.resolvedAt ? "approval" : null,
    summary: s.verification?.summary ? s.verification.summary.slice(0, 120) : s.rca?.rootCause ? s.rca.rootCause.slice(0, 120) : null,
    fix: s.remediation?.command || null, undo: !!(s.changeId && s.remediation?.reversible !== false && !s.selfHealed),
    changeId: s.changeId || null, archived: !!s.archived,
  };
}

/** All incidents of a cluster, with counts per status and the filters applied. */
export function listIncidents(all = [], { status = null, severity = null, days = null, q = "", now = Date.now(), limit = 500 } = {}) {
  let list = all;
  if (days) list = list.filter((s) => now - t(s.detectedAt || s.createdAt || s.updatedAt) <= days * DAY);
  const counts = { all: list.length, open: 0, fixing: 0, resolved: 0, auto: 0, escalated: 0, archived: 0 };
  const isAuto = (s) => statusOf(s).group === "resolved" && s.autoApproved;
  for (const s of list) { counts[statusOf(s).group]++; if (isAuto(s)) counts.auto++; }
  if (status === "auto") list = list.filter(isAuto);
  else if (status && status !== "all") list = list.filter((s) => statusOf(s).group === status);
  if (severity) { const want = String(severity).toUpperCase().split(","); list = list.filter((s) => want.includes(String(s.severity || "").toUpperCase())); }
  if (q) { const n = q.toLowerCase(); list = list.filter((s) => [s.title, s.signature, s.namespace, s.target, s.incidentNumber, s.id].some((x) => String(x || "").toLowerCase().includes(n))); }
  const rows = list.sort((a, b) => t(b.detectedAt || b.createdAt || b.updatedAt) - t(a.detectedAt || a.createdAt || a.updatedAt)).slice(0, limit).map(row);
  return { counts, rows };
}

const csvCell = (v) => { const x = v == null ? "" : String(v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
export function toCsv(rows = []) {
  const cols = ["incidentNumber", "title", "namespace", "severity", "statusLabel", "ticketState", "openedAt", "resolvedAt", "timeToFix", "fixedBy", "fix", "id"];
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(c === "timeToFix" ? fmtDuration(r.timeToFixMs) : r[c])).join(","))].join("\n");
}

/** The "✓ Resolved" message for Teams / Slack. */
export function resolvedMessage(s = {}, { link = null } = {}) {
  const r = row(s);
  const how = s.selfHealed ? "Cleared on its own (no fix applied)" : s.remediation?.command ? `Fix: ${s.remediation.description || s.remediation.command}${s.autoApproved ? ", applied automatically" : `, approved by ${s.approvedBy || "operator"}`}` : null;
  const lines = [
    `${s.cluster || "local"} · ${s.namespace || ""} · ${s.incidentNumber ? `${s.incidentNumber} (${s.ticketClosed ? "resolved" : "updated"})` : s.id}`,
    how,
    `${s.selfHealed ? "Confirmed" : "Verified"}: ${(s.verification?.summary || "checks passed").slice(0, 160)} · time to fix ${fmtDuration(r.timeToFixMs)}`,
    s.gitops?.pr ? `Git PR #${s.gitops.pr.number} opened so Argo CD keeps the fix` : null,
    s.rca?.rootCause ? `Root cause: ${s.rca.rootCause.slice(0, 200)}` : null,
  ].filter(Boolean);
  const actions = link ? [{ label: "Final RCA", url: `${link}&view=rca` }, ...(r.undo ? [{ label: "Undo", url: `${link}&view=undo` }] : []), { label: "Open incident", url: link }] : [];
  return { title: `✓ Resolved: ${s.title || s.signature}`, message: lines.join("\n"), actions };
}
