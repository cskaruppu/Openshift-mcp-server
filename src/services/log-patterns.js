/**
 * Log patterns of a workload around an incident: read its pods' logs (read-only,
 * bounded), mine templates (log-templates.js), and compare the incident window
 * with the part of the same logs before it started and with the workload's
 * stored baseline (last 7 days, per cluster). Healthy templates update the
 * baseline and the cluster's "common templates" list (seen in many workloads,
 * never used as an SOP signature).
 */
import * as LT from "./log-templates.js";
import { clusterKey } from "../utils/cluster-id.js";
import { maskSecrets } from "./sop-library.js";

const keyOf = (cluster, ns, wl) => `logtpl:${clusterKey(cluster)}|${ns}/${wl}`;
const commonKey = (cluster) => `logtpl-common:${clusterKey(cluster)}`;
export const COMMON_AT = 3; // a template seen in this many healthy workloads is "common"

let _kv = null;
async function kv() { if (!_kv) _kv = (await import("../utils/kv-store.js")).kvStore; return _kv; }

/** Templates seen in at least COMMON_AT workloads of the cluster. */
export async function commonTemplates(cluster, store = null) {
  const s = store || await kv();
  const m = (await s.get(commonKey(cluster)).catch(() => null)) || {};
  return new Set(Object.entries(m).filter(([, w]) => (w || []).length >= COMMON_AT).map(([id]) => id));
}

/**
 * deps: { listPods(ns) → pod[], fetchLog(ns, pod, container, { sinceSeconds, tailLines, previous }) → text, store? (get/set) }
 * Returns null when there are no logs, else
 *   { lines, pods, templates, changed[], unchanged, baselineDays, window: { from, to, incidentAt } }
 */
export async function analyseWorkload({ cluster = "local", namespace, workload, incidentAt = null, now = Date.now(), listPods, fetchLog, store = null, maxPods = 4, tailLines = 3000 } = {}) {
  if (!namespace || !workload || !listPods || !fetchLog) return null;
  const s = store || await kv();
  const start = incidentAt ? Math.min(now, incidentAt) : now - 10 * 60_000;
  const sinceSeconds = Math.min(3600, Math.max(1800, Math.round((now - start) / 1000) + 20 * 60));
  const pods = (await listPods(namespace).catch(() => []) || [])
    .filter((p) => (p.metadata?.name || "").startsWith(`${workload}-`) || p.metadata?.labels?.app === workload || p.metadata?.labels?.["app.kubernetes.io/name"] === workload)
    .sort((a, b) => Number((b.status?.containerStatuses || []).some((c) => !c.ready)) - Number((a.status?.containerStatuses || []).some((c) => !c.ready)))
    .slice(0, maxPods);
  const lines = [];
  for (const p of pods) {
    const restarted = (p.status?.containerStatuses || []).some((c) => c.lastState?.terminated);
    for (const c of (p.spec?.containers || []).slice(0, 2)) {
      for (const previous of restarted ? [true, false] : [false]) {
        const text = await fetchLog(namespace, p.metadata.name, c.name, { sinceSeconds, tailLines, previous }).catch(() => "");
        for (const l of String(text || "").split("\n")) {
          if (!l.trim()) continue;
          const { at, msg } = LT.splitTimestamp(l);
          lines.push({ at, msg, pod: p.metadata.name });
        }
      }
    }
  }
  if (!lines.length) return null;
  const cut = start - 60_000;
  const before = lines.filter((l) => l.at != null && l.at < cut);
  const during = lines.filter((l) => l.at == null || l.at >= cut);
  const example = (m) => maskSecrets(m);
  const curT = LT.mine(during, { from: cut, to: now, example });
  const preT = LT.mine(before, { example });
  const bKey = keyOf(cluster, namespace, workload);
  const baseline = await s.get(bKey).catch(() => null);
  const windowMin = Math.max(1, Math.round((now - cut) / 60_000));
  const beforeMin = before.length ? Math.max(1, Math.round((cut - Math.min(...before.map((l) => l.at))) / 60_000)) : 0;
  const cmp = LT.compare(curT, { before: preT, baseline, windowMin, beforeMin, now });
  const common = await commonTemplates(cluster, s);
  const changed = cmp.changed.filter((t) => !common.has(t.id)).sort((a, b) => (a.firstAt ?? Infinity) - (b.firstAt ?? Infinity)).slice(0, 8)
    .map((t) => ({ id: t.id, template: t.template, count: t.count, firstAt: t.firstAt ? new Date(t.firstAt).toISOString() : null, lastAt: t.lastAt ? new Date(t.lastAt).toISOString() : null, status: t.status, basis: t.basis, usualPer30Min: t.usualPer30Min, example: t.example, buckets: t.buckets, pods: t.pods.length }));
  // Only the healthy part (before the incident) teaches the baseline and the common list.
  if (preT.length) {
    await s.set(bKey, LT.updateBaseline(baseline, preT, { now })).catch(() => {});
    const cm = (await s.get(commonKey(cluster)).catch(() => null)) || {};
    const me = `${namespace}/${workload}`;
    for (const t of preT) { const w = new Set(cm[t.id] || []); w.add(me); cm[t.id] = [...w].slice(0, 20); }
    const ids = Object.keys(cm); if (ids.length > 3000) for (const id of ids.slice(0, ids.length - 3000)) delete cm[id];
    await s.set(commonKey(cluster), cm).catch(() => {});
  }
  return {
    lines: lines.length, pods: pods.length, templates: curT.length + preT.filter((p) => !curT.some((c) => c.id === p.id)).length,
    changed, unchanged: Math.max(0, curT.length - changed.length), baselineDays: cmp.baselineDays,
    window: { from: new Date(cut).toISOString(), to: new Date(now).toISOString(), incidentAt: new Date(start).toISOString(), minutes: windowMin },
  };
}
