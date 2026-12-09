/**
 * Dashboard additions (pure functions; the hub reads the cluster and calls these):
 *   ownerOf()       who owns a namespace, from its labels / annotations
 *   recordTrend()   one value per metric per day, for "▼ 3 vs last week"
 *   capacityPlan()  used vs requested vs limits, days until requests fill the
 *                   nodes, and room if the largest node fails (N+1)
 *   monthlyCost()   what reclaimable CPU / memory / idle GPUs cost per month
 */
import { fitLine } from "./forecast.js";

const OWNER_KEYS = ["owner", "team", "tcs.com/owner", "app.kubernetes.io/owner", "cost-center", "openshift.io/requester"];

/** Owner of a namespace: first of the usual labels, then annotations. */
export function ownerOf(ns = {}) {
  const l = ns.metadata?.labels || {}, a = ns.metadata?.annotations || {};
  for (const k of OWNER_KEYS) if (l[k]) return String(l[k]);
  for (const k of OWNER_KEYS) if (a[k]) return String(a[k]);
  return null;
}

export const TREND_METRICS = new Set(["vulnFixNow", "vulnCritical", "gpuIdle", "optEfficiency", "capMemReqPct"]);
/** Store today's value (last one wins), keep 90 days; return the series and the change vs 7 days ago. */
export function recordTrend(store = {}, metric, value, { now = Date.now() } = {}) {
  const day = new Date(now).toISOString().slice(0, 10);
  const s = { ...(store[metric] || {}) };
  if (value != null && Number.isFinite(Number(value))) s[day] = Number(value);
  const cut = new Date(now - 90 * 86400000).toISOString().slice(0, 10);
  for (const d of Object.keys(s)) if (d < cut) delete s[d];
  const days = Object.keys(s).sort();
  const weekAgo = new Date(now - 7 * 86400000).toISOString().slice(0, 10);
  const ref = days.filter((d) => d <= weekAgo).pop();
  return {
    store: { ...store, [metric]: s },
    series: days.slice(-30).map((d) => [d, s[d]]),
    delta: ref != null && s[day] != null ? s[day] - s[ref] : null,
    since: ref || null,
  };
}

const GiB = 1073741824;
/**
 * nodes: [{ name, schedulable, allocMemB, allocCpu }]
 * reqByNode / limByNode / usedByNode: { node: { memB, cpu } }
 * reqSeries: [[tMs, memBytes]] — total memory requested over 7 days (for runway)
 */
export function capacityPlan({ nodes = [], reqByNode = {}, limByNode = {}, usedByNode = {}, reqSeries = [], now = Date.now() } = {}) {
  const pool = nodes.filter((n) => n.schedulable && n.allocMemB > 0);
  if (!pool.length) return { available: false, reason: "no schedulable nodes" };
  const sum = (m, k) => pool.reduce((a, n) => a + (m[n.name]?.[k] || 0), 0);
  const alloc = { mem: pool.reduce((a, n) => a + n.allocMemB, 0), cpu: pool.reduce((a, n) => a + (n.allocCpu || 0), 0) };
  const req = { mem: sum(reqByNode, "memB"), cpu: sum(reqByNode, "cpu") };
  const lim = { mem: sum(limByNode, "memB"), cpu: sum(limByNode, "cpu") };
  const used = { mem: sum(usedByNode, "memB"), cpu: sum(usedByNode, "cpu") };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  const largest = Math.max(...pool.map((n) => n.allocMemB));
  const fit = fitLine(reqSeries);
  const slopePerDay = fit ? fit.slope * 86400000 : null;
  const runwayDays = slopePerDay > 0 ? Math.max(0, Math.round((alloc.mem - req.mem) / slopePerDay)) : null;
  return {
    available: true, nodes: pool.length,
    memory: { usedPct: pct(used.mem, alloc.mem), reqPct: pct(req.mem, alloc.mem), limPct: pct(lim.mem, alloc.mem), allocGi: Math.round(alloc.mem / GiB), usedGi: Math.round(used.mem / GiB), reqGi: Math.round(req.mem / GiB) },
    cpu: { usedPct: pct(used.cpu, alloc.cpu), reqPct: pct(req.cpu, alloc.cpu), limPct: pct(lim.cpu, alloc.cpu), alloc: Math.round(alloc.cpu * 10) / 10 },
    askedNotUsedGi: Math.max(0, Math.round((req.mem - used.mem) / GiB)),
    nPlusOnePct: pool.length > 1 ? pct(req.mem, alloc.mem - largest) : null,
    largestGi: Math.round(largest / GiB),
    runwayDays, growthGiPerDay: slopePerDay != null ? Math.round((slopePerDay / GiB) * 10) / 10 : null,
    growing: slopePerDay > 0,
  };
}

/** Monthly cost of reclaimable resources at the configured rates (730 h a month). */
export function monthlyCost({ cpuCores = 0, memGi = 0, gpus = 0 } = {}, rates = {}) {
  const h = 730;
  const parts = {
    cpu: rates.cpuCoreHour ? cpuCores * rates.cpuCoreHour * h : null,
    memory: rates.memGiBHour ? memGi * rates.memGiBHour * h : null,
    gpu: rates.gpuHour ? gpus * rates.gpuHour * h : null,
  };
  const known = Object.values(parts).filter((v) => v != null);
  return { total: known.length ? Math.round(known.reduce((a, b) => a + b, 0)) : null, parts, currency: rates.currency || "₹" };
}

/** Rates as saved (numbers ≥ 0 or null) — nothing secret. */
export function cleanRates(r = {}) {
  const n = (v) => (v === "" || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  return { currency: String(r.currency || "₹").slice(0, 4), cpuCoreHour: n(r.cpuCoreHour), memGiBHour: n(r.memGiBHour), gpuHour: n(r.gpuHour) };
}
