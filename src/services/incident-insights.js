/**
 * Incident insights and recurring problems.
 *
 * For one incident: what happened when (one time axis), has it happened before
 * (each occurrence, the fix used and how long it held), what's next (when it
 * is likely to happen again), the AI's narrative and permanent fix, what
 * depends on it (knowledge graph), and questions answered from its evidence.
 *
 * Across a cluster: problems that keep coming back, ranked by time lost, with
 * a ServiceNow Problem record raised after N occurrences, and a weekly report.
 * Pure functions first; the AI and ServiceNow calls are injected.
 */
const DAY = 86400000;
const t = (iso) => (iso ? Date.parse(iso) : NaN);

/** "wl:shop:cart" and "crashLoop:shop:cart" are the same problem (as in the orchestrator). */
export function problemOf(signature = "") {
  const p = String(signature).split(":");
  if (p.length < 3) return null;
  const owner = p.slice(2).join(":");
  return !owner || owner === "-" ? null : `p:${p.slice(1).join(":")}`;
}

const FIX_LABEL = { rollout_restart: "rollout restart", rollout_undo: "roll back", increase_memory: "raise memory", expand_pvc: "expand volume" };
export function fixLabel(s) {
  const r = s.remediation;
  if (!r?.action) return s.selfHealed ? "cleared on its own" : "none";
  if (r.action === "increase_memory" && r.beforeMemory) return `memory ${r.beforeMemory} → ${r.afterMemory}`;
  return FIX_LABEL[r.action] || r.action.replace(/_/g, " ");
}
const applied = (s) => !!(s.approvedAt || s.autoApproved) && !!s.remediation?.action;

/**
 * Every occurrence of the same problem on the same cluster (oldest first), with
 * the fix used and how long it held (until the next occurrence).
 */
export function recurrence(all = [], session, { now = Date.now(), days = 90, sameCluster = (a, b) => a === b } = {}) {
  const p = problemOf(session.signature);
  if (!p) return { occurrences: [session].map(occ), count: 1, verdict: null };
  const list = episodes(all.filter((s) => problemOf(s.signature) === p && sameCluster(s.cluster, session.cluster) && now - t(s.detectedAt) <= days * DAY), session);
  if (!list.find((s) => s.id === session.id)) list.push(session);
  const occs = list.map(occ);
  for (let i = 0; i < occs.length - 1; i++) {
    const end = t(occs[i].resolvedAt) || t(occs[i].at);
    occs[i].heldDays = Math.max(0, Math.round(((t(occs[i + 1].at) - end) / DAY) * 10) / 10);
  }
  // "set back to 389Mi": the next incident started below what this fix set.
  for (let i = 0; i < occs.length - 1; i++) {
    const set = parseMi(occs[i].after), nextStart = parseMi(occs[i + 1].before);
    if (occs[i].applied && set && nextStart != null && nextStart < set) occs[i].setBackTo = occs[i + 1].before;
  }
  const last30 = occs.filter((o) => now - t(o.at) <= 30 * DAY).length;
  const reset = resetAfterFix(occs, session);
  const v = verdict(occs);
  return { occurrences: occs, count: occs.length, last30, resetAfterFix: reset, verdict: reset ? `${reset} ${v || ""}`.trim() : v };
}
/**
 * One entry per episode: archived duplicates are dropped, and incidents opened
 * while an earlier one was still open (or within 30 min of it closing) are the
 * same episode — not "it came back".
 */
export function episodes(list, keep = null) {
  const sorted = list.filter((s) => s.archived?.resetId !== "duplicate" || s.id === keep?.id).sort((a, b) => t(a.detectedAt) - t(b.detectedAt));
  const out = [];
  for (const s of sorted) {
    const prev = out[out.length - 1];
    const prevEnd = prev ? (t(prev.resolvedAt || prev.closedAt) || Infinity) : -Infinity;
    if (prev && t(s.detectedAt) <= prevEnd + 30 * 60000) {
      // Same episode: keep the one that matters (this incident, else the one with a fix applied, else the later one).
      if (s.id === keep?.id || (!(prev.id === keep?.id) && (applied(s) || !applied(prev)))) out[out.length - 1] = s;
      continue;
    }
    out.push(s);
  }
  return out;
}
function occ(s) {
  const r = s.remediation || {};
  return { id: s.id, at: s.detectedAt, resolvedAt: s.resolvedAt || null, incidentNumber: s.incidentNumber || null, state: s.state,
    fix: fixLabel(s), applied: applied(s), rolledBack: s.state === "rolled_back", heldDays: null, current: false,
    before: r.action === "increase_memory" ? r.beforeMemory || null : null, after: r.action === "increase_memory" ? r.afterMemory || null : null };
}

/**
 * The memory limit keeps going back after it was raised: the next incident starts
 * from a limit lower than the one the last applied fix set. No change event is
 * needed — the limits themselves show it (Argo CD, Helm or a pipeline re-applies
 * the old value from Git). → { times, raisedTo, backTo, lastFixAt, lastSetBackSeen } | null
 */
export function limitSetBack(sessions = [], currentLimit = null) {
  const fixes = sessions.filter((s) => s.remediation?.action === "increase_memory" && applied(s) && parseMi(s.remediation.afterMemory))
    .sort((a, b) => t(a.detectedAt) - t(b.detectedAt));
  if (!fixes.length) return null;
  const lastFix = fixes[fixes.length - 1];
  const raised = parseMi(lastFix.remediation.afterMemory);
  // What the limit was later: the next incident's starting limit, or the live limit now.
  const laterStarts = sessions.filter((s) => t(s.detectedAt) > t(lastFix.approvedAt || lastFix.detectedAt) && parseMi(s.remediation?.beforeMemory)).map((s) => parseMi(s.remediation.beforeMemory));
  const now = parseMi(currentLimit);
  const back = now ?? laterStarts[laterStarts.length - 1] ?? null;
  // Count every applied fix that was later undone (its next incident started lower than it set).
  let times = 0;
  for (let i = 0; i < fixes.length; i++) {
    const set = parseMi(fixes[i].remediation.afterMemory);
    const next = sessions.filter((s) => t(s.detectedAt) > t(fixes[i].approvedAt || fixes[i].detectedAt) && s.id !== fixes[i].id).sort((a, b) => t(a.detectedAt) - t(b.detectedAt))[0];
    const start = next ? parseMi(next.remediation?.beforeMemory) : null;
    if (start != null && start < set) times++;
  }
  if (back == null || back >= raised) return times >= 2 ? { times, raisedTo: `${raised}Mi`, backTo: null, lastFixAt: lastFix.approvedAt || lastFix.detectedAt } : null;
  return { times: Math.max(times, 1), raisedTo: `${raised}Mi`, backTo: `${back}Mi`, lastFixAt: lastFix.approvedAt || lastFix.detectedAt };
}
/**
 * The same memory fix applied again and again while a change on the workload
 * sets the limit back: something (Argo CD, a pipeline, a Helm release) owns
 * the value in Git, so no fix on the cluster can hold.
 */
export function resetAfterFix(occs, session) {
  const memFixes = occs.slice(0, -1).filter((o) => /^memory /.test(o.fix) && o.applied);
  const undone = occs.filter((o) => o.setBackTo);
  const setBack = (session.rca?.changes || []).find((c) => c.onPath && /memory|limit|resources/i.test(c.text || ""));
  if (setBack && memFixes.length >= 2) return `The memory fix was applied ${memFixes.length}× but the limit is set back by a change on the workload (${String(setBack.text).replace(/^\S+T\S+\s*/, "").slice(0, 90)}) — Argo CD, a pipeline or Helm owns this value: change it in Git, or the fix cannot hold.`;
  // No change event recorded, but the limits show it: each fix raised it, the next incident started at the old value.
  if (undone.length >= 2) {
    const last = undone[undone.length - 1];
    return `The limit was raised ${undone.length}× (to ${last.after}) and each time went back to ${last.setBackTo} before the next incident — something re-applies the old value (Argo CD, Helm or a pipeline from Git). Change it in Git, or the fix cannot hold.`;
  }
  return null;
}

/** What the history says, in one sentence. */
export function verdict(occs) {
  const past = occs.slice(0, -1);
  if (!past.length) return null;
  const byFix = {};
  for (const o of past) (byFix[o.fix] ||= []).push(o);
  const parts = [];
  for (const [fix, os] of Object.entries(byFix)) {
    const held = os.map((o) => o.heldDays).filter((h) => h != null).map((h) => Math.round(h));
    if (fix === "none" || fix === "cleared on its own") continue;
    if (os.length >= 2 && held.every((h) => h < 14)) parts.push(`${fix} never held more than ${Math.max(...held)} days`);
    else if (held.length) parts.push(`${fix} held ${Math.max(...held)} days`);
  }
  const n = occs.length;
  const msg = parts.length ? parts.join("; ") : `${n - 1} earlier occurrence${n - 1 === 1 ? "" : "s"}`;
  return n >= 3 ? `${msg} — a permanent fix is needed.` : `${msg}.`;
}

/**
 * When it is likely to happen again: memory growth vs the limit (after the
 * fix when one is proposed or applied), else the average gap between
 * occurrences. → { kind, hours?|days?, text } | null
 */
export function predict(session, rec) {
  const tr = session.rca?.trend;
  const lim = parseMi(session.remediation?.afterMemory) || parseMi(session.remediation?.beforeMemory) || limitFromEvidence(session);
  if (tr?.growthMiPerH > 1 && lim && tr.lastMi != null) {
    const base = session.remediation?.afterMemory ? Math.min(tr.lastMi, lim * 0.6) : tr.lastMi; // after a restart memory starts lower
    const hours = Math.max(0, Math.round(((lim - base) / tr.growthMiPerH) * 10) / 10);
    return { kind: "memory", hours, text: `At ~${Math.round(tr.growthMiPerH)} MiB/h, memory reaches the ${lim} Mi limit in about ${hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`}${session.remediation?.afterMemory ? " after the fix" : ""} unless the growth is fixed.` };
  }
  const gaps = (rec?.occurrences || []).map((o) => o.heldDays).filter((h) => h != null);
  if (gaps.length >= 2) {
    const avg = Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10;
    return { kind: "pattern", days: avg, text: `It has come back every ~${avg} days; expect it again around ${new Date(Date.now() + avg * DAY).toLocaleDateString()} unless the cause is removed.` };
  }
  return null;
}
export function parseMi(v) {
  const m = String(v || "").match(/^(\d+(?:\.\d+)?)(Mi|Gi|M|G)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(/G/.test(m[2] || "") ? n * 1024 : n);
}
function limitFromEvidence(s) {
  const r = (s.rca?.evidenceItems || []).find((e) => e.kind === "R" && /"memory":"([^"]+)"/.test(e.text));
  return r ? parseMi(r.text.match(/"memory":"([^"]+)"/)[1]) : null;
}

/** One time axis: changes, memory, kills, signals, AI Operations steps. */
export function timeline(session, { now = Date.now() } = {}) {
  const r = session.rca || {};
  const det = t(session.detectedAt) || now;
  const ev = [];
  for (const c of r.changes || []) {
    const iso = String(c.text || "").match(/^(\d{4}-\d\d-\d\dT\S+)/)?.[1];
    const at = iso ? t(iso) : c.minutesBefore != null ? det - c.minutesBefore * 60000 : NaN;
    if (Number.isFinite(at)) ev.push({ lane: "changes", at, label: String(c.text || "").replace(/^\S+T\S+\s*/, "").slice(0, 60), onPath: !!c.onPath });
  }
  for (const e of r.evidenceItems || []) {
    const m = String(e.text || "").match(/\((\d{4}-\d\d-\d\dT[^)]+)\)\s*$|at (\d{4}-\d\d-\d\dT\S+)/);
    const at = m ? t(m[1] || m[2]) : NaN;
    if (!Number.isFinite(at)) continue;
    if (e.kind === "X" || /oom|killed|backoff|crash/i.test(e.text)) ev.push({ lane: "kills", at, label: e.text.slice(0, 60) });
    else if (e.kind === "E") ev.push({ lane: "signals", at, label: e.text.split(":")[0].slice(0, 40) });
  }
  if (session.firstSeen) ev.push({ lane: "signals", at: t(session.firstSeen), label: `${session.signal || "signal"} first seen` });
  for (const h of session.history || []) ev.push({ lane: "ops", at: t(h.at), label: stateLabel(h.to) });
  const mem = (r.trend?.memorySeries || []).map(([ts, v]) => ({ at: ts * 1000, v }));
  const pts = [...ev.map((e) => e.at), ...mem.map((m) => m.at)].filter(Number.isFinite);
  const from = Math.min(det - 3600000, ...pts), to = Math.max(now, ...pts);
  return { from, to, events: ev.filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at), memory: mem, limitMi: limitFromEvidence(session) };
}
const STATE_LABEL = { triaged: "RCA ready", inc_raised: "ticket raised", fix_proposed: "fix proposed", dry_run_passed: "dry run passed", awaiting_approval: "waiting for approval", approved: "approved", remediating: "fixing", verifying: "verifying", resolved: "resolved", closed: "closed", rolled_back: "rolled back", escalated: "escalated" };
const stateLabel = (s) => STATE_LABEL[s] || s;

/* ───────────── recurring problems across a cluster ───────────── */

/** Problems that came back at least `min` times in `days`, ranked by time lost. */
export function recurringProblems(all = [], { cluster, now = Date.now(), days = 30, min = 2, sameCluster = (a, b) => a === b } = {}) {
  const groups = new Map();
  for (const s of all) {
    if (!sameCluster(s.cluster, cluster) || now - t(s.detectedAt) > days * DAY) continue;
    const p = problemOf(s.signature);
    if (!p) continue;
    (groups.get(p) || groups.set(p, []).get(p)).push(s);
  }
  const out = [];
  for (const [key, raw] of groups) {
    const list = episodes(raw);
    if (list.length < min) continue;
    const last = list[list.length - 1];
    const lostMin = list.reduce((m, s) => m + Math.max(0, ((t(s.resolvedAt || s.closedAt) || now) - t(s.detectedAt)) / 60000), 0);
    const fixes = {};
    for (const s of list) { const f = fixLabel(s); if (f !== "none") fixes[f] = (fixes[f] || 0) + 1; }
    const half = now - (days / 2) * DAY;
    const recent = list.filter((s) => t(s.detectedAt) >= half).length, older = list.length - recent;
    out.push({
      key, title: (last.title || "").replace(/\s*\(\+\d+ related signals?\)\s*$/, ""), namespace: last.namespace, target: last.target,
      count: list.length, lastAt: last.detectedAt, timeLostMin: Math.round(lostMin),
      trend: recent > older ? "rising" : recent < older ? "falling" : "steady",
      weeks: weekly(list, now, days), fixes, why: last.recurrenceWhy || null, sessionId: last.id,
      open: list.some((s) => !["closed", "resolved"].includes(s.state)),
    });
  }
  return out.sort((a, b) => b.timeLostMin - a.timeLostMin || b.count - a.count);
}
function weekly(list, now, days) {
  const n = Math.max(1, Math.ceil(days / 7));
  const w = Array(n).fill(0);
  for (const s of list) { const i = n - 1 - Math.floor((now - t(s.detectedAt)) / (7 * DAY)); if (i >= 0 && i < n) w[i]++; }
  return w;
}

/** The weekly report, as plain text (for Teams / Slack / webhook and the download). */
export function weeklyReport({ cluster, problems = [], stats = {}, now = Date.now() }) {
  const L = [`AI Operations — weekly report · ${cluster === "local" ? "hub cluster" : cluster} · week to ${new Date(now).toDateString()}`, ""];
  L.push(`Incidents: ${stats.incidents ?? "—"} · fixed automatically: ${stats.autoFixed ?? 0} · cleared on their own: ${stats.cleared ?? 0} · median time to fix: ${stats.mttrMin != null ? `${stats.mttrMin} min` : "—"}`);
  L.push("", problems.length ? "Problems that keep coming back:" : "No problem came back more than once.");
  for (const p of problems.slice(0, 10)) {
    L.push(`- ${p.title} (${p.namespace}) — ${p.count}× · ${Math.round(p.timeLostMin / 6) / 10} h lost · trend ${p.trend}${p.why ? ` · why: ${p.why}` : ""}${p.problemNumber ? ` · ${p.problemNumber}` : ""}`);
  }
  return L.join("\n");
}

/* ───────────── AI: narrative, permanent fix, questions ───────────── */

/** Prompt for the insights narrative (evidence only, cite ids). */
export function narrativePrompt(session, rec, deps) {
  const r = session.rca || {};
  const ev = (r.evidenceItems || []).map((e) => `[${e.id}] ${e.text}`).join("\n") || "(none)";
  const hist = (rec?.occurrences || []).map((o) => `- ${o.at}: fix ${o.fix}${o.heldDays != null ? `, held ${o.heldDays} days` : ""}${o.rolledBack ? " (rolled back)" : ""}`).join("\n") || "(first time)";
  return `Incident: ${session.title} on ${session.namespace}/${session.target}.
Root cause found: ${r.rootCause || "unknown"}
Memory trend: ${r.trend ? `${r.trend.growthMiPerH} MiB/h, now ${r.trend.lastMi} MiB` : "not available"}
Proposed fix: ${session.remediation?.command || "none"}
History of the same problem on this cluster:
${hist}
Dependencies: ${deps ? JSON.stringify({ routes: deps.routes?.map((x) => x.name), app: deps.app?.name, business: deps.business, models: deps.models, storage: deps.storage?.map((x) => x.name) }) : "not available"}
EVIDENCE (cite ids; never state a fact that is not here):
${ev}

Respond with ONLY this JSON:
{"timeline": "one sentence linking the changes, the trend and the failure, citing ids",
 "whyRecurring": "one short phrase: why it keeps coming back (or why it is new)",
 "permanentFix": {"title": "short imperative", "detail": "1-2 sentences: what to change so it stops coming back, e.g. a code/config/limit change made in Git", "gitChange": "the config or manifest change, or null"},
 "confidence": "high | medium | low"}`;
}
