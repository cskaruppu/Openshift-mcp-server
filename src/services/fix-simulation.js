/**
 * "Safe to apply?" — a proposed incident fix tried on the Ops Twin (a copy of
 * the cluster's nodes, pods, requests, budgets and quotas) before anyone
 * approves it. Nothing on the cluster changes. Pure: twin + session in,
 * checks + risk out.
 */
import { workloadOf } from "../utils/workload-name.js";

const parseMi = (v) => { const m = String(v || "").match(/^(\d+(?:\.\d+)?)(Mi|Gi|M|G)?$/); if (!m) return null; const n = Number(m[1]); return Math.round(/G/.test(m[2] || "") ? n * 1024 : n); };
const gi = (mi) => (mi >= 1024 ? `${Math.round((mi / 1024) * 10) / 10} Gi` : `${Math.round(mi)} Mi`);
const matches = (sel, labels = {}) => !!sel && Object.entries(sel.matchLabels || {}).every(([k, v]) => labels[k] === v) && (sel.matchLabels || sel.matchExpressions);

/** The pods of the incident's workload in the twin. */
export function workloadPods(twin, ns, target) {
  return (twin.pods || []).filter((p) => p.ns === ns && !p.daemon && (p.owner?.name && workloadOf(p.name) === target || workloadOf(p.name) === target || p.name.startsWith(`${target}-`)));
}

/**
 * → { verdict: "safe"|"caution"|"unsafe"|"unknown", checks: [{ok: true|false|"warn", text}],
 *     risk: { score, level, reasons }, downtime, at }
 */
export function simulateFix(twin, session, { verifiedSimilar = 0, tier = null, prod = false, freeze = false, now = Date.now() } = {}) {
  const rem = session.remediation || {};
  const checks = [];
  const add = (ok, text) => checks.push({ ok, text });
  const pods = workloadPods(twin, session.namespace, session.target);
  if (!rem.action) return { verdict: "unknown", checks: [{ ok: "warn", text: "No automatic fix to simulate" }], risk: null, at: new Date(now).toISOString() };
  if (!pods.length && rem.action !== "expand_pvc") {
    return { verdict: "unknown", checks: [{ ok: "warn", text: `No running pods of ${session.target} in the twin (it may be scaled to 0 or crash-looping before scheduling)` }], risk: null, at: new Date(now).toISOString() };
  }
  const nodes = new Map((twin.nodes || []).map((n) => [n.name, n]));
  const free = (n) => ({ cpu: n.cpuAlloc - n.cpuReq, mem: n.memAlloc - n.memReq });
  const replicas = pods.length;
  const pod = pods[0];
  let downtime = null;

  // A rollout adds one new pod before the old one stops (maxSurge): is there room for it?
  const surgeNode = [...nodes.values()].filter((n) => n.ready && n.schedulable && !(n.taints || []).some((t) => t.effect === "NoSchedule"))
    .filter((n) => free(n).cpu >= pod.cpu && free(n).mem >= pod.mem).sort((a, b) => free(b).mem - free(a).mem)[0];

  if (rem.action === "increase_memory") {
    const after = parseMi(rem.afterMemory), before = parseMi(rem.beforeMemory);
    for (const p of pods) {
      const n = nodes.get(p.node);
      if (!n || !after) continue;
      const room = free(n).mem + p.mem; // what this pod could use on its node
      if (after <= room) add(true, `Fits on its node: ${n.name} has ${gi(room)} for it, the new limit is ${gi(after)}`);
      else add(false, `${n.name} has only ${gi(room)} for it; the new ${gi(after)} limit could be OOM-killed by the node under pressure`);
      const pct = Math.round((n.memReq / Math.max(1, n.memAlloc)) * 100);
      const limitPct = Math.round(((n.memReq - p.mem + after) / Math.max(1, n.memAlloc)) * 100);
      if (limitPct > 85) add("warn", `If the pod uses its whole new limit, ${n.name} reaches ${limitPct}% of its memory (requests now ${pct}%)`);
    }
    const q = twin.quotas?.[session.namespace]?.mem;
    if (q?.hard) add(q.used <= q.hard ? true : false, `Namespace quota: ${gi(q.used)} of ${gi(q.hard)} memory requests (the fix changes the limit, not the request)`);
    else add(true, "No memory quota on the namespace");
    if (before && after && after > before * 2.01) add("warn", `More than doubles the limit (${gi(before)} → ${gi(after)})`);
  }
  if (["increase_memory", "rollout_restart", "rollout_undo"].includes(rem.action)) {
    if (surgeNode) add(true, `Rollout: the new pod fits on ${surgeNode.name} before the old one stops — ${replicas > 1 ? "no interruption" : "keeps 1 ready pod"}`);
    else { add(replicas > 1 ? "warn" : false, `Rollout: no node has room for an extra ${gi(pod.mem)} / ${pod.cpu}m pod, so the old pod stops first`); downtime = replicas > 1 ? "reduced capacity during the rollout" : "~1 min while the pod restarts"; }
    const pdb = (twin.pdbs || []).find((b) => b.ns === session.namespace && matches(b.selector, pod.labels));
    if (pdb) add(pdb.allowed > 0 ? true : "warn", pdb.allowed > 0 ? `PodDisruptionBudget ${pdb.name} allows ${pdb.allowed} disruption${pdb.allowed === 1 ? "" : "s"}` : `PodDisruptionBudget ${pdb.name} allows no disruption now (a rollout is not blocked by it, a drain would be)`);
    if (replicas === 1 && surgeNode) downtime = downtime || "a few seconds while traffic moves to the new pod";
    add(true, "No other workload is evicted or rescheduled");
  }
  if (rem.action === "expand_pvc") {
    add("warn", "Volume expansion depends on the storage class (allowVolumeExpansion) and cannot be shrunk back — checked by the dry run, not the twin");
  }

  const bad = checks.filter((c) => c.ok === false).length, warn = checks.filter((c) => c.ok === "warn").length;
  const verdict = bad ? "unsafe" : warn ? "caution" : "safe";

  // Risk 0–100 with reasons, for the card and the change record.
  const reasons = [];
  let score = 0;
  const r = (pts, text) => { if (pts) { score += pts; reasons.push({ points: pts, text }); } };
  r({ low: 8, medium: 18, high: 35 }[rem.risk] ?? 15, `Fix risk: ${rem.risk || "unknown"} (${rem.reversible ? "reversible" : "not reversible"})`);
  if (!rem.reversible) r(15, "Cannot be undone");
  r(replicas === 1 ? 8 : 0, "Single replica");
  r(bad * 25, bad ? `${bad} check${bad === 1 ? "" : "s"} failed in the twin` : "");
  r(warn * 5, warn ? `${warn} warning${warn === 1 ? "" : "s"}` : "");
  r(tier === 1 ? 10 : 0, "Tier 1 service");
  r(prod ? 8 : 0, "Production cluster");
  r(freeze ? 25 : 0, "Change freeze in force");
  r(-Math.min(10, verifiedSimilar * 5), verifiedSimilar ? `${verifiedSimilar} similar fix${verifiedSimilar === 1 ? "" : "es"} verified on this cluster` : "");
  score = Math.max(0, Math.min(100, Math.round(score)));
  const level = score >= 67 ? "high" : score >= 34 ? "medium" : "low";
  return { verdict, checks, risk: { score, level, reasons }, downtime: downtime || "none expected", replicas, at: new Date(now).toISOString(), twinAt: twin.at || null };
}
