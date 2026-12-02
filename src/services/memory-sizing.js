/**
 * How much memory an OOM-killed container actually needs — from measured
 * usage, not "double it". Modelled on the Kubernetes Vertical Pod Autoscaler:
 *
 *  - After an OOM kill the real need is unknown above the limit it was killed
 *    at, so the floor is the OOM bump: max(limit × 1.2, limit + 100 Mi).
 *  - Measured usage (7 days, all pods of the workload): the new limit covers
 *    the peak with 25% headroom; the request covers p95 with 10%.
 *  - Steady growth (a leak or unbounded cache): size for a runway of N days
 *    and say a permanent fix is needed — more memory only buys time.
 *  - Bounded by what can run: the largest node's allocatable memory, the
 *    namespace LimitRange max, the quota left.
 * Pure. The AI may then adjust within [floor, max] with a reason.
 */
export const RUNWAY_DAYS = () => Math.max(1, Number(process.env.MEMORY_SIZING_RUNWAY_DAYS) || 7);
const roundUp = (mi, step = 64) => Math.ceil(mi / step) * step;

/**
 * facts: { limitMi, requestMi, usage: { peakMi, p95Mi, samples } | null,
 *          growthMiPerH, oomKills, maxNodeMi, limitRangeMaxMi, quotaLeftMi }
 * → { limitMi, requestMi|null, floorMi, maxMi, basis: [string], kind: "spike"|"growth"|"no-history", fits, confidence }
 */
export function recommend(f) {
  const basis = [];
  const lim = f.limitMi;
  const floor = roundUp(Math.max(lim * 1.2, lim + 100));
  basis.push(`Killed at its ${lim} Mi limit: at least ${floor} Mi (VPA-style OOM bump: +20% or +100 Mi)`);
  let target = floor, kind = "no-history";
  const u = f.usage;
  if (u?.peakMi) {
    kind = "spike";
    const fromPeak = roundUp(u.peakMi * 1.25);
    basis.push(`Peak use in 7 days ${Math.round(u.peakMi)} Mi${u.p95Mi ? `, p95 ${Math.round(u.p95Mi)} Mi` : ""}: peak + 25% headroom = ${fromPeak} Mi`);
    target = Math.max(target, fromPeak);
  } else basis.push("No usage history (Prometheus not reachable): the OOM bump is all that can be justified");
  if (f.growthMiPerH > 5) {
    kind = "growth";
    const from = Math.max(u?.peakMi || 0, lim);
    const runway = roundUp(from + f.growthMiPerH * 24 * RUNWAY_DAYS());
    basis.push(`Memory keeps growing ~${Math.round(f.growthMiPerH)} Mi/h: ${RUNWAY_DAYS()} days of runway needs ${runway} Mi — a permanent fix (leak / cache cap) is still needed`);
    target = Math.max(target, runway);
  }
  const caps = [f.maxNodeMi && { v: Math.floor(f.maxNodeMi * 0.8), why: `80% of the largest node (${f.maxNodeMi} Mi allocatable)` },
    f.limitRangeMaxMi && { v: f.limitRangeMaxMi, why: `namespace LimitRange max ${f.limitRangeMaxMi} Mi` }].filter(Boolean);
  const cap = caps.length ? caps.reduce((a, b) => (b.v < a.v ? b : a)) : { v: 65536, why: "64 Gi" };
  let fits = true;
  if (target > cap.v) {
    if (floor > cap.v) { fits = false; basis.push(`Even ${floor} Mi exceeds ${cap.why} — needs a larger node or a code fix, not a bigger limit`); }
    else basis.push(`Capped at ${cap.v} Mi (${cap.why})`);
    target = Math.min(target, cap.v);
  }
  // Request: enough for normal use so the scheduler places it on a node that has it.
  let requestMi = null;
  if (u?.p95Mi && (!f.requestMi || f.requestMi < u.p95Mi)) {
    requestMi = Math.min(target, roundUp(u.p95Mi * 1.1));
    basis.push(`Request ${f.requestMi ? `${f.requestMi} Mi` : "not set"} is below normal use: request ${requestMi} Mi (p95 + 10%) so the node is sure to have it`);
  }
  if (f.quotaLeftMi != null && requestMi && requestMi - (f.requestMi || 0) > f.quotaLeftMi) {
    basis.push(`Namespace quota has only ${f.quotaLeftMi} Mi of requests left — the request increase may be refused`);
  }
  const confidence = u?.samples >= 100 ? "high" : u?.peakMi ? "medium" : "low";
  return { limitMi: target, requestMi, floorMi: Math.min(floor, cap.v), maxMi: cap.v, basis, kind, fits, confidence };
}

/** Keep an AI-proposed value only inside the safe bounds; say why if not. */
export function acceptAI(rec, ai) {
  const v = Math.round(Number(ai?.limitMi));
  if (!Number.isFinite(v) || v <= 0) return { ...rec, ai: null };
  if (v < rec.floorMi) return { ...rec, ai: { limitMi: v, used: false, reasoning: ai.reasoning, why: `below the ${rec.floorMi} Mi floor after an OOM kill` } };
  if (v > rec.maxMi) return { ...rec, ai: { limitMi: v, used: false, reasoning: ai.reasoning, why: `above the ${rec.maxMi} Mi it can run with` } };
  const limitMi = roundUp(v);
  return { ...rec, limitMi, requestMi: rec.requestMi ? Math.min(rec.requestMi, limitMi) : null, ai: { limitMi, used: true, reasoning: ai.reasoning } };
}
