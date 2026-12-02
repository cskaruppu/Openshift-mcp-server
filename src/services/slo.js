/**
 * Service levels and error budgets, per cluster.
 *
 * A service is a namespace (optionally narrowed) with a target, e.g. 99.9%.
 * Its level comes from a Prometheus error-ratio query when one is given,
 * otherwise from AI Operations' own incidents (time with an open SEV-1/2 on
 * the namespace = bad time). Burn rate follows the Google SRE workbook:
 * 14.4× means the 30-day budget is gone in ~2 days (page now); 2× is a slow burn.
 * Pure maths here; the route reads definitions, incidents and Prometheus.
 */
const MIN30 = 30 * 24 * 60;
export const FAST_BURN = 14.4, SLOW_BURN = 2;

/** Bad minutes of a namespace from incidents (SEV-1/2), in [from, to]. */
export function badMinutes(sessions, ns, from, to) {
  const spans = sessions.filter((s) => s.namespace === ns && ["SEV-1", "SEV-2"].includes(s.severity))
    .map((s) => [Math.max(from, Date.parse(s.detectedAt)), Math.min(to, Date.parse(s.resolvedAt || s.closedAt) || to)])
    .filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, cur = null;
  for (const [a, b] of spans) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0];
  return total / 60000;
}

/**
 * def: { service, namespace, tier, objectivePct }
 * measured: { badFraction30d, badFraction1h, source }
 * → { sliPct, budgetLeftPct, burn, exhaustInMin, status, action }
 */
export function evaluate(def, measured) {
  const allowed = Math.max(1e-6, 1 - def.objectivePct / 100);
  const bad30 = Math.max(0, measured.badFraction30d || 0), bad1h = Math.max(0, measured.badFraction1h || 0);
  const sliPct = Math.round((1 - bad30) * 10000) / 100;
  const budgetLeft = Math.max(0, 1 - bad30 / allowed);
  const burn = Math.round((bad1h / allowed) * 10) / 10;
  const leftMin = budgetLeft * allowed * MIN30;
  const exhaustInMin = bad1h > 0 ? Math.round(leftMin / bad1h) : null;
  const status = budgetLeft <= 0 || burn >= FAST_BURN ? "crit" : burn >= SLOW_BURN || budgetLeft < 0.25 ? "warn" : "ok";
  const action = status === "crit" ? "SEV-1 raised · changes held" : status === "warn" ? "fix first in Needs you" : "auto-fix allowed";
  return { ...def, sliPct, budgetLeftPct: Math.round(budgetLeft * 1000) / 10, burn, exhaustInMin, status, action, source: measured.source };
}

/** Starting definitions when none are saved: one per namespace with a business label or past incidents. */
export function suggestDefinitions(sessions = [], nsLabels = {}) {
  const ns = new Set([...sessions.map((s) => s.namespace).filter(Boolean), ...Object.keys(nsLabels)]);
  return [...ns].filter((n) => !/^(openshift|kube-|default$)/.test(n)).map((n) => {
    const l = nsLabels[n] || {};
    const tier = Number(l["tcs.com/tier"]) || null;
    return { service: l["tcs.com/business"] || n, namespace: n, tier, objectivePct: tier === 1 ? 99.9 : tier === 2 ? 99.5 : 99.0, query: null };
  });
}

export function validate(defs) {
  if (!Array.isArray(defs)) throw Object.assign(new Error("A list of services is required"), { status: 400 });
  return defs.slice(0, 100).map((d) => {
    const o = Number(d.objectivePct);
    if (!d.namespace || !(o > 50 && o < 100)) throw Object.assign(new Error(`Service ${d.service || d.namespace}: namespace and a target between 50 and 100 are required`), { status: 400 });
    return { service: String(d.service || d.namespace).slice(0, 80), namespace: String(d.namespace).slice(0, 63), tier: d.tier ? Number(d.tier) : null, objectivePct: o, query: d.query ? String(d.query).slice(0, 1000) : null };
  });
}
