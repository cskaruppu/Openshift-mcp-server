/**
 * Auto-remediation policy: which incident fixes may run with no one clicking,
 * where, when, and how trust is earned.
 *
 *  mode       off · shadow (record what would have run) · on
 *  fix types  restart (rolling restart) · rollback (bad rollout undo) ·
 *             raise-memory (OOMKilled) · expand-pvc (volume nearly full)
 *  trust      shadow → suggest → auto, per fix type. Promotion needs a policy
 *             change approved by a second person; any automatic rollback
 *             drops the fix type back one level by itself.
 *  gates      checked before every automatic fix (scope, data class, Tier 1,
 *             change windows, freezes, rate, repeat, rollback breaker,
 *             concurrent major incident, RCA confidence, fix limits, SLO).
 *
 * Policy changes are proposals that a different person approves; every
 * version is kept, and can be exported as YAML (and opened as a Git pull
 * request when AUTO_REMEDIATION_POLICY_REPO is set). Pausing (kill switch)
 * is immediate and needs no approval.
 */
import yaml from "js-yaml";
import { sameCluster, clusterKey } from "../utils/cluster-id.js";

export const FIX_TYPES = {
  restart: { label: "Restart a stuck workload", action: "rollout_restart", risk: "low", reversible: true, about: "CrashLoopBackOff · not ready · replicas missing" },
  rollback: { label: "Roll back a bad rollout", action: "rollout_undo", risk: "low", reversible: true, about: "failure started right after a new revision" },
  "raise-memory": { label: "Raise memory limit", action: "increase_memory", risk: "medium", reversible: true, about: "OOMKilled" },
  "expand-pvc": { label: "Expand a full volume", action: "expand_pvc", risk: "medium", reversible: false, about: "PVC nearly full · cannot shrink back" },
};
export const TRUST = ["shadow", "suggest", "auto"];

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  mode: "shadow",
  fixTypes: {
    restart: { enabled: true, trust: "suggest", limits: { minReplicas: 2, maxPerHour: 3 } },
    rollback: { enabled: true, trust: "suggest", limits: { withinMinutes: 60 } },
    "raise-memory": { enabled: true, trust: "shadow", limits: { maxFactor: 2, maxMemoryMi: 2048 } },
    "expand-pvc": { enabled: false, trust: "shadow", limits: { maxFactor: 1.5, maxSizeGi: 500 } },
  },
  scope: {
    clusters: { include: [], exclude: [] },
    namespaceLabel: "tcs.com/auto-remediate=true",
    namespaces: [],
    never: { system: true, dataClass: true, tier1: true },
  },
  windows: { low: "any", medium: "Mon-Fri 08:00-20:00", freezes: [] },
  safety: { maxPerHourPerCluster: 10, stopAfterRollbacks: 2, rollbackWindowHours: 24, repeatWindowHours: 24, minConfidence: 80, requireVerifiedClaims: true, stabilitySeconds: 120 },
  promotion: { successesNeeded: 10, windowDays: 30 },
  slo: {},
});

const SYSTEM_NS = /^(openshift|kube-|default$|kube$|openshift$)/;

export const fixTypeOf = (remediation) => Object.entries(FIX_TYPES).find(([, v]) => v.action === remediation?.action)?.[0] || null;

/* ───────────────────────────── windows ───────────────────────────── */

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** "any" · "Mon-Fri 08:00-20:00" · "Sat-Sun 00:00-24:00"; several separated by ";". */
export function inWindow(spec, now = new Date()) {
  if (!spec || /^any$/i.test(String(spec).trim())) return true;
  return String(spec).split(";").some((part) => {
    const m = part.trim().match(/^([a-z]{3})(?:-([a-z]{3}))?\s+(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/i);
    if (!m) return false;
    const d = now.getDay(), a = DAYS.indexOf(m[1].toLowerCase()), b = DAYS.indexOf((m[2] || m[1]).toLowerCase());
    const dayOk = a <= b ? d >= a && d <= b : d >= a || d <= b;
    const mins = now.getHours() * 60 + now.getMinutes(), from = +m[3] * 60 + +m[4], to = +m[5] * 60 + +m[6];
    return dayOk && mins >= from && mins < to;
  });
}
export const inFreeze = (freezes = [], now = new Date()) => freezes.find((f) => Date.parse(f.from) <= now.getTime() && now.getTime() < Date.parse(f.to)) || null;

/* ───────────────────────────── the decision ───────────────────────────── */

/**
 * Decide for one session at the approval gate. Pure.
 * ctx: { now, nsLabels, recent: { autoLastHour, rollbacksInWindow, workloadFixedRecently },
 *        majorOpen, slo: { budgetPct } | null }
 * → { decision: "auto"|"hold"|"shadow"|"off", fixType, trust, gates: [{ id, label, status, detail }], reason, wouldAuto }
 */
export function evaluate(policy, session, ctx = {}) {
  const now = ctx.now || new Date();
  const P = policy || DEFAULT_POLICY;
  const fixType = fixTypeOf(session.remediation);
  const ft = fixType ? P.fixTypes?.[fixType] : null;
  const def = fixType ? FIX_TYPES[fixType] : null;
  const gates = [];
  const gate = (id, label, ok, detail, na = false) => gates.push({ id, label, status: na ? "n/a" : ok ? "pass" : "hold", detail });
  const labels = ctx.nsLabels || {};
  const ns = session.namespace || "";
  const lbl = String(P.scope?.namespaceLabel || "");
  const [lk, lv] = lbl.includes("=") ? lbl.split("=") : [lbl, null];

  gate("fix-type", "Fix type allowed", !!(ft && ft.enabled), ft ? (ft.enabled ? `${def.label} · ${ft.trust}` : `${def.label} is switched off`) : `"${session.remediation?.action || "this fix"}" is not an allowed fix type`);
  const cl = P.scope?.clusters || {};
  gate("cluster", "Cluster in scope", !(cl.exclude || []).includes(session.cluster) && (!(cl.include || []).length || cl.include.includes(session.cluster)), session.cluster || "local");
  gate("namespace", "Namespace in scope", (P.scope?.namespaces || []).includes(ns) || (!!lk && (lv == null ? labels[lk] != null : labels[lk] === lv)), (P.scope?.namespaces || []).includes(ns) ? `${ns} is listed` : `${ns} ${lk && labels[lk] != null ? "has" : "lacks"} ${lbl}`);
  if (P.scope?.never?.system) gate("system", "Not a system namespace", !SYSTEM_NS.test(ns), ns);
  if (P.scope?.never?.dataClass) gate("data-class", "No sensitive data class", !labels["tcs.com/data-class"], labels["tcs.com/data-class"] ? `${ns} holds ${String(labels["tcs.com/data-class"]).toUpperCase()} data — a person decides` : "no data class label");
  if (P.scope?.never?.tier1) {
    const tier = parseInt(labels["tcs.com/tier"] || session.rca?.impactFacts?.tier || "", 10);
    gate("blast-radius", "Blast radius: no Tier 1 service", tier !== 1, tier === 1 ? `${labels["tcs.com/business-service"] || ns} is Tier 1` : `tier ${Number.isFinite(tier) ? tier : "not labelled"}`);
  }
  const risk = session.remediation?.risk || def?.risk || "medium";
  const win = risk === "low" ? P.windows?.low : P.windows?.medium;
  gate("window", `Change window (${risk} risk)`, inWindow(win, now), win || "any");
  const fr = inFreeze(P.windows?.freezes || [], now);
  gate("freeze", "No change freeze", !fr, fr ? `freeze "${fr.name || "unnamed"}" until ${fr.to}` : "none active");
  gate("major", "No major incident open here", !ctx.majorOpen, ctx.majorOpen ? `open: ${ctx.majorOpen}` : "none");
  const r = ctx.recent || {};
  gate("rate", "Rate limit", (r.autoLastHour || 0) < (P.safety?.maxPerHourPerCluster ?? 10), `${r.autoLastHour || 0} of ${P.safety?.maxPerHourPerCluster ?? 10} this hour`);
  gate("repeat", "Not fixed automatically in the last day", !r.workloadFixedRecently, r.workloadFixedRecently ? `fixed at ${r.workloadFixedRecently}` : "first time");
  gate("breaker", "Rollback breaker", (r.rollbacksInWindow || 0) < (P.safety?.stopAfterRollbacks ?? 2), `${r.rollbacksInWindow || 0} rollback(s) in ${P.safety?.rollbackWindowHours ?? 24} h`);
  const confPct = session.rca?.confidenceScore ?? null;
  const claimsOk = !P.safety?.requireVerifiedClaims || !session.rca?.claims || (!session.rca.claims.rootCauseRejected && !(session.rca.claims.removed || []).length);
  gate("confidence", "RCA confidence", confPct != null && confPct >= (P.safety?.minConfidence ?? 80) && claimsOk, `${confPct ?? "?"} % (needs ${P.safety?.minConfidence ?? 80} %)${claimsOk ? "" : " · some claims were not verified"}`);
  // Fix-specific limits.
  const rem = session.remediation || {};
  if (fixType === "raise-memory") {
    const mi = (q) => { const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti)?$/.exec(String(q || "")); if (!m) return null; const v = parseFloat(m[1]); return m[2] === "Gi" ? v * 1024 : m[2] === "Ti" ? v * 1048576 : m[2] === "Ki" ? v / 1024 : v; };
    const b = mi(rem.beforeMemory), a = mi(rem.afterMemory);
    gate("limits", "Within fix limits", b != null && a != null && a / b <= (ft?.limits?.maxFactor ?? 2) + 1e-9 && a <= (ft?.limits?.maxMemoryMi ?? 2048), `${rem.beforeMemory} → ${rem.afterMemory} (max ×${ft?.limits?.maxFactor ?? 2}, ${ft?.limits?.maxMemoryMi ?? 2048} Mi)`);
  } else if (fixType === "restart") {
    const reps = ctx.replicas ?? null;
    gate("limits", "Within fix limits", reps == null || reps >= (ft?.limits?.minReplicas ?? 2), `${reps ?? "?"} replica(s) (needs ≥ ${ft?.limits?.minReplicas ?? 2})`);
  } else if (fixType === "rollback") {
    const age = /rolled out (\d+) min ago/.exec(rem.rationale || "")?.[1];
    gate("limits", "Within fix limits", age == null || +age <= (ft?.limits?.withinMinutes ?? 60), `rollout ${age ?? "?"} min ago (within ${ft?.limits?.withinMinutes ?? 60} min)`);
  } else if (fixType === "expand-pvc") {
    const gi = (q) => { const m = /^(\d+(?:\.\d+)?)(Mi|Gi|Ti)$/.exec(String(q || "")); if (!m) return null; const v = parseFloat(m[1]); return m[2] === "Ti" ? v * 1024 : m[2] === "Mi" ? v / 1024 : v; };
    const b = gi(rem.beforeStorage), a = gi(rem.afterStorage);
    gate("limits", "Within fix limits", b != null && a != null && a / b <= (ft?.limits?.maxFactor ?? 1.5) + 1e-9 && a <= (ft?.limits?.maxSizeGi ?? 500), `${rem.beforeStorage} → ${rem.afterStorage}`);
  }
  if (ctx.slo) gate("slo", "Error budget left", (ctx.slo.budgetPct ?? 100) >= 25, `${Math.round(ctx.slo.budgetPct ?? 100)} % of the month's error budget left`);
  else gate("slo", "Error budget left", true, "no SLO set for this namespace", true);

  const held = gates.filter((g) => g.status === "hold");
  const allPass = !held.length;
  const trust = ft?.trust || "shadow";
  const mode = P.mode || "off";
  let decision, reason;
  if (mode === "off") { decision = "off"; reason = "Auto-remediation is off"; }
  else if (!allPass) { decision = "hold"; reason = held.map((g) => `${g.label}: ${g.detail}`).join(" · "); }
  else if (mode === "shadow") { decision = "shadow"; reason = trust === "auto" ? "Shadow mode: this fix would have run on its own" : `Shadow mode: trust "${trust}"`; }
  else if (trust !== "auto") { decision = "hold"; reason = trust === "suggest" ? `${def?.label || "This fix"} is at "suggest": a person approves until it has earned "auto"` : `${def?.label || "This fix"} is in shadow: recorded, not applied`; }
  else { decision = "auto"; reason = "All gates passed"; }
  return { decision, mode, fixType, trust, gates, reason, wouldAuto: allPass && trust === "auto", policyVersion: P.version, at: now.toISOString() };
}

/* ───────────────────────────── trust from outcomes ───────────────────────────── */

/** Per fix type: last runs, streak, rollbacks, ready to promote. outcomes: [{ fixType, result, at, auto }] */
export function trustStatus(policy, outcomes = [], { now = Date.now() } = {}) {
  const P = policy || DEFAULT_POLICY;
  const need = P.promotion?.successesNeeded ?? 10, days = P.promotion?.windowDays ?? 30;
  const out = {};
  for (const id of Object.keys(FIX_TYPES)) {
    const list = outcomes.filter((o) => o.fixType === id).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    let streak = 0;
    for (const o of list) { if (o.result === "verified") streak++; else break; }
    const recent = list.filter((o) => now - Date.parse(o.at) < days * 86400000);
    const rollbacks = recent.filter((o) => o.result !== "verified").length;
    const trust = P.fixTypes?.[id]?.trust || "shadow";
    const next = TRUST[TRUST.indexOf(trust) + 1] || null;
    out[id] = {
      trust, last: list.slice(0, 10).map((o) => ({ result: o.result, at: o.at, auto: !!o.auto, shadow: !!o.shadow })),
      verified: recent.filter((o) => o.result === "verified").length, total: recent.length, rollbacks, streak, needed: need,
      readyToPromote: !!next && streak >= need && rollbacks === 0, next,
    };
  }
  return out;
}

/** The policy with one fix type moved down a level (after an automatic rollback). */
export function demote(policy, fixType) {
  const p = JSON.parse(JSON.stringify(policy));
  const cur = p.fixTypes?.[fixType]?.trust;
  const i = TRUST.indexOf(cur);
  if (i > 0) p.fixTypes[fixType].trust = TRUST[i - 1];
  return p;
}

/* ───────────────────────────── storage, versions, approvals ───────────────────────────── */

const KEY = "auto_remediation";
let _store = null, _state = null;
export function configureAutoRemediation({ store }) { _store = store; }
export function _resetAutoRemediation() { _store = null; _state = null; }

async function state() {
  if (_state) return _state;
  let v = null;
  try { v = await _store?.get(KEY); } catch { v = null; }
  _state = { policy: JSON.parse(JSON.stringify(DEFAULT_POLICY)), versions: [], proposals: [], outcomes: [], actions: [], ...(v && typeof v === "object" ? v : {}) };
  if (!_state.versions.length) _state.versions.push({ version: 1, policy: _state.policy, by: "default", at: new Date().toISOString(), note: "Initial policy (shadow mode)" });
  return _state;
}
async function save() { try { await _store?.set(KEY, _state); } catch { /* memory only */ } }

/*
 * One policy per cluster. A cluster without its own yet uses the shared
 * starting policy (st.policy); its first change gives it its own copy.
 */
const slotKey = (cluster) => clusterKey(cluster || "local");
function policyOf(st, cluster) { return st.policies?.[slotKey(cluster)] || st.policy; }
function setPolicyOf(st, cluster, p) { st.policies = st.policies || {}; st.policies[slotKey(cluster)] = p; }
/** True when the cluster still uses the shared starting policy. */
export async function inherits(cluster) { const st = await state(); return !st.policies?.[slotKey(cluster)]; }
export async function getPolicy(cluster = "local") { return policyOf(await state(), cluster); }
export async function getState() { return state(); }

/** Validate a policy object (from the editor or YAML). */
export function validatePolicy(p) {
  if (!p || typeof p !== "object") throw Object.assign(new Error("Policy must be an object"), { status: 400 });
  if (!["off", "shadow", "on"].includes(p.mode)) throw Object.assign(new Error("mode must be off, shadow or on"), { status: 400 });
  for (const [id, ft] of Object.entries(p.fixTypes || {})) {
    if (!FIX_TYPES[id]) throw Object.assign(new Error(`Unknown fix type ${id}`), { status: 400 });
    if (!TRUST.includes(ft.trust)) throw Object.assign(new Error(`${id}: trust must be shadow, suggest or auto`), { status: 400 });
  }
  const s = p.safety || {};
  if (s.minConfidence != null && (s.minConfidence < 50 || s.minConfidence > 99)) throw Object.assign(new Error("minConfidence must be 50–99"), { status: 400 });
  if (s.maxPerHourPerCluster != null && (s.maxPerHourPerCluster < 1 || s.maxPerHourPerCluster > 100)) throw Object.assign(new Error("maxPerHourPerCluster must be 1–100"), { status: 400 });
  return true;
}

export const toYaml = (p) => yaml.dump(p, { noRefs: true, lineWidth: 120 });
export const fromYaml = (t) => yaml.load(String(t || ""), { schema: yaml.JSON_SCHEMA });

/** A line-by-line diff of two policies (YAML), for review. */
export function diffPolicies(a, b) {
  const A = toYaml(a).split("\n"), B = toYaml(b).split("\n");
  const out = [];
  const max = Math.max(A.length, B.length);
  for (let i = 0, j = 0; i < A.length || j < B.length;) {
    if (A[i] === B[j]) { out.push({ op: " ", line: A[i] }); i++; j++; }
    else if (j < B.length && !A.slice(i, i + 8).includes(B[j])) { out.push({ op: "+", line: B[j] }); j++; }
    else if (i < A.length) { out.push({ op: "-", line: A[i] }); i++; }
    else { out.push({ op: "+", line: B[j] }); j++; }
    if (out.length > max * 3) break;
  }
  return out.filter((l) => l.line !== undefined);
}

/**
 * AUTO_REMEDIATION_SINGLE_APPROVER=true lets one admin change the policy
 * straight away (each change is still a new, audited version). Default: a
 * second person approves.
 */
export const singleApprover = (env = process.env) => /^(1|true|yes|on)$/i.test(String(env.AUTO_REMEDIATION_SINGLE_APPROVER || ""));

/** Propose a change; a different person approves it (unless single-approver mode). */
export async function propose(newPolicy, { by, note = "", cluster = "local" }) {
  validatePolicy(newPolicy);
  const st = await state();
  const id = `pp-${Date.now().toString(36)}`;
  const cur = policyOf(st, cluster);
  const prop = { id, cluster: slotKey(cluster), policy: newPolicy, by, note: String(note).slice(0, 300), at: new Date().toISOString(), status: "pending", baseVersion: cur.version, diff: diffPolicies(cur, { ...newPolicy, version: cur.version }) };
  st.proposals.unshift(prop);
  st.proposals = st.proposals.slice(0, 50);
  await save();
  return prop;
}

export async function decide(proposalId, { by, approve, reason = "", single = singleApprover() }) {
  const st = await state();
  const p = st.proposals.find((x) => x.id === proposalId);
  if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
  if (p.status !== "pending") throw Object.assign(new Error(`Proposal is ${p.status}`), { status: 409 });
  if (approve && by === p.by && !single) throw Object.assign(new Error("The person who proposed a policy change cannot approve it"), { status: 403 });
  if (!approve) { Object.assign(p, { status: "rejected", decidedBy: by, decidedAt: new Date().toISOString(), reason }); await save(); return p; }
  const cur = policyOf(st, p.cluster);
  if (p.baseVersion !== cur.version) throw Object.assign(new Error("The policy changed since this was proposed — propose again"), { status: 409 });
  const version = cur.version + 1;
  const next = { ...p.policy, version };
  setPolicyOf(st, p.cluster, next);
  st.versions.unshift({ version, cluster: slotKey(p.cluster), policy: next, by: p.by, approvedBy: by, selfApproved: by === p.by, at: new Date().toISOString(), note: p.note });
  st.versions = st.versions.slice(0, 100);
  Object.assign(p, { status: "approved", decidedBy: by, decidedAt: new Date().toISOString(), version });
  await save();
  return p;
}

/** Kill switch: immediate, no approval (turning it back on is a normal proposal). */
/** Single-approver mode: propose and apply in one step. */
export async function applyNow(newPolicy, { by, note = "", cluster = "local" }) {
  if (!singleApprover()) throw Object.assign(new Error("A second person must approve policy changes (set AUTO_REMEDIATION_SINGLE_APPROVER=true to allow one admin)"), { status: 403 });
  const prop = await propose(newPolicy, { by, note, cluster });
  return { ...(await decide(prop.id, { by, approve: true, single: true })), diff: prop.diff, applied: true };
}

export async function pause({ by, reason = "Paused", cluster = "local" }) {
  const st = await state();
  const cur = policyOf(st, cluster);
  const version = cur.version + 1;
  const next = { ...cur, mode: "off", version };
  setPolicyOf(st, cluster, next);
  st.versions.unshift({ version, cluster: slotKey(cluster), policy: next, by, at: new Date().toISOString(), note: `Kill switch: ${reason}` });
  await save();
  return next;
}

/** Record how a fix went; an automatic rollback demotes the fix type by itself. */
export async function recordOutcome({ fixType, result, sessionId, auto = false, shadow = false, title = null, cluster = null, namespace = null, target = null, mttrMin = null }) {
  if (!fixType) return null;
  const st = await state();
  const o = { fixType, result, sessionId, auto, shadow, title, cluster, namespace, target, mttrMin, at: new Date().toISOString() };
  st.outcomes.unshift(o);
  st.outcomes = st.outcomes.slice(0, 500);
  let demoted = null;
  if (auto && result !== "verified") {
    const cur = policyOf(st, cluster);
    const before = cur.fixTypes?.[fixType]?.trust;
    const next = demote(cur, fixType);
    if (next.fixTypes[fixType].trust !== before) {
      const version = cur.version + 1;
      const pol = { ...next, version };
      setPolicyOf(st, cluster, pol);
      st.versions.unshift({ version, cluster: slotKey(cluster), policy: pol, by: "system", at: o.at, note: `${FIX_TYPES[fixType].label}: ${before} → ${pol.fixTypes[fixType].trust} after an automatic rollback (${title || sessionId})` });
      demoted = { from: before, to: pol.fixTypes[fixType].trust };
    }
  }
  await save();
  return { outcome: o, demoted };
}

/** Remember a decision (auto / hold / shadow) for counts and the rate gate. */
export async function recordAction(a) {
  const st = await state();
  st.actions.unshift({ ...a, at: a.at || new Date().toISOString() });
  st.actions = st.actions.slice(0, 1000);
  await save();
}

/** Recent counts the gates need, for one cluster / workload. */
export async function recentCounts({ cluster, namespace, target, now = Date.now() }) {
  const st = await state();
  const P = policyOf(st, cluster);
  const hourAgo = now - 3600_000, rbWin = now - (P.safety?.rollbackWindowHours ?? 24) * 3600_000, rep = now - (P.safety?.repeatWindowHours ?? 24) * 3600_000;
  const autos = st.actions.filter((a) => a.decision === "auto");
  return {
    autoLastHour: autos.filter((a) => a.cluster === cluster && Date.parse(a.at) >= hourAgo).length,
    rollbacksInWindow: st.outcomes.filter((o) => o.auto && o.result !== "verified" && o.cluster === cluster && Date.parse(o.at) >= rbWin).length,
    workloadFixedRecently: autos.find((a) => a.cluster === cluster && a.namespace === namespace && a.target === target && Date.parse(a.at) >= rep)?.at || null,
  };
}

/** Numbers for the page: this month. */
export async function stats({ days = 30, now = Date.now(), cluster = null } = {}) {
  const st = await state();
  const since = now - days * 86400000;
  const inCl = (x) => !cluster || sameCluster(x.cluster, cluster);
  const acts = st.actions.filter((a) => Date.parse(a.at) >= since && inCl(a));
  const outs = st.outcomes.filter((o) => Date.parse(o.at) >= since && inCl(o));
  const auto = outs.filter((o) => o.auto);
  return {
    autoFixed: auto.filter((o) => o.result === "verified").length,
    autoTotal: auto.length,
    verifiedFirstTimePct: auto.length ? Math.round((auto.filter((o) => o.result === "verified").length / auto.length) * 1000) / 10 : null,
    rolledBack: auto.filter((o) => o.result !== "verified").length,
    held: acts.filter((a) => a.decision === "hold").length,
    shadowWouldRun: acts.filter((a) => a.decision === "shadow" && a.wouldAuto).length,
    mttrAutoMin: (() => { const m = auto.filter((o) => o.mttrMin != null).map((o) => o.mttrMin).sort((a, b) => a - b); return m.length ? m[Math.floor(m.length / 2)] : null; })(),
  };
}
