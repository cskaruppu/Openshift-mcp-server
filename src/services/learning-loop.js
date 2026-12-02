/**
 * Learning loop: a permanent fix accepted from an incident's review becomes
 * something the platform knows — first in Shadow (it notes each time the same
 * problem comes back and what it would have done), then, after enough
 * matches and a person's approval, Active: shown as the known fix on that
 * problem's cards and given to the root cause engine as knowledge.
 *
 * Also: "autonomy over time" — the share of incidents handled without a person.
 */
const KEY = "learning_loop";
export const PROMOTE_AFTER = () => Math.max(1, Number(process.env.LEARN_PROMOTE_AFTER) || 5);
let _store = null, _mem = null;
export function configureLearning({ store } = {}) { _store = store || null; _mem = null; }
export function _resetLearning() { _store = null; _mem = null; }
async function st() { if (!_mem) { try { _mem = (await _store?.get(KEY)) || { items: [] }; } catch { _mem = { items: [] }; } } return _mem; }
async function save() { try { await _store?.set(KEY, _mem); } catch { /* memory only */ } }

export async function list(cluster) { return (await st()).items.filter((i) => !cluster || i.cluster === cluster); }

/** Adopt a permanent fix (from Insights) as learned know-how. */
export async function adopt({ cluster, problemKey, title, detail, gitChange = null, kind = "runbook", from, by }) {
  if (!problemKey || !title) throw Object.assign(new Error("A problem and a fix title are required"), { status: 400 });
  const s = await st();
  const dup = s.items.find((i) => i.cluster === cluster && i.problemKey === problemKey && i.title === title);
  if (dup) return dup;
  const item = { id: `L${Date.now().toString(36)}`, cluster, problemKey, kind, title: String(title).slice(0, 120), detail: String(detail || "").slice(0, 600), gitChange, from, by, at: new Date().toISOString(), status: "shadow", runs: [] };
  s.items.unshift(item);
  s.items = s.items.slice(0, 200);
  await save();
  return item;
}

/** A new incident of a learned problem: note it (Shadow) — what the learned fix would have done. */
export async function observe(session, problemKey, cluster) {
  const s = await st();
  let changed = false;
  for (const i of s.items) {
    if (i.cluster !== cluster || i.problemKey !== problemKey || i.status === "retired") continue;
    if (i.runs.some((r) => r.sessionId === session.id)) continue;
    i.runs.unshift({ at: new Date().toISOString(), sessionId: session.id, incident: session.incidentNumber || session.id, wouldDo: i.title });
    i.runs = i.runs.slice(0, 50);
    if (i.status === "shadow" && i.runs.length >= PROMOTE_AFTER()) i.status = "ready";
    changed = true;
  }
  if (changed) await save();
  return changed;
}

/** A person approves (ready → active) or retires a learned item. */
export async function decide(id, { approve, by }) {
  const s = await st();
  const i = s.items.find((x) => x.id === id);
  if (!i) throw Object.assign(new Error("Not found"), { status: 404 });
  i.status = approve ? "active" : "retired";
  i.decidedBy = by; i.decidedAt = new Date().toISOString();
  await save();
  return i;
}

/** Learned fixes that apply to a problem (active first). */
export async function forProblem(cluster, problemKey) {
  return (await st()).items.filter((i) => i.cluster === cluster && i.problemKey === problemKey && i.status !== "retired")
    .sort((a, b) => (a.status === "active" ? -1 : 0) - (b.status === "active" ? -1 : 0));
}

/** Share of incidents handled without a person, per month (last `months`). Pure. */
export function autonomyTrend(sessions = [], { months = 6, now = new Date() } = {}) {
  const out = [];
  for (let k = months - 1; k >= 0; k--) {
    const d = new Date(now.getFullYear(), now.getMonth() - k, 1), e = new Date(now.getFullYear(), now.getMonth() - k + 1, 1);
    const m = sessions.filter((s) => { const t = Date.parse(s.detectedAt); return t >= d.getTime() && t < e.getTime(); });
    const auto = m.filter((s) => (s.autoApproved && s.verification?.ok) || s.selfHealed).length;
    out.push({ month: d.toISOString().slice(0, 7), total: m.length, auto, pct: m.length ? Math.round((auto / m.length) * 100) : null });
  }
  return out;
}
