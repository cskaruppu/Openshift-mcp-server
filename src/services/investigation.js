/**
 * Investigation: work an incident out the way an experienced SRE would —
 * confirm the symptom, look at every layer (container → workload → namespace
 * → node → cluster), check what changed and what it depends on, rule things
 * out, compare the possible fixes (each checked against quota, LimitRange,
 * node and cluster capacity), and only then conclude.
 *
 * gatherFacts() reads the cluster (real queries); investigate() is pure:
 * facts in, steps / capacity / options out. The AI only writes the final
 * sentence from these results.
 *
 * Step status: confirmed | problem | degraded | ruled_out | has_room | unknown
 */
import { fence, FENCE_RULE } from "./sop-guard.js";

/* ───────────── units ───────────── */
export function memMi(q) {
  if (q == null || q === "") return null;
  const m = /^(\d+(?:\.\d+)?)\s*(Ki|Mi|Gi|Ti|K|M|G|T)?$/.exec(String(q).trim());
  if (!m) return null;
  const f = { "": 1 / 1048576, Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1048576, K: 1e3 / 1048576, M: 1e6 / 1048576, G: 1e9 / 1048576, T: 1e12 / 1048576 }[m[2] || ""];
  return Math.round(Number(m[1]) * f);
}
export function cpuM(q) {
  if (q == null || q === "") return null;
  const s = String(q).trim();
  return s.endsWith("m") ? Number(s.slice(0, -1)) : Math.round(Number(s) * 1000);
}
const gi = (mi) => (mi == null ? "?" : mi >= 1024 ? `${Math.round((mi / 1024) * 10) / 10} Gi` : `${Math.round(mi)} Mi`);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

export const KIND_OF_RULE = {
  oomKilled: "oom", crashLoop: "crash", podNotReady: "notready", zeroReady: "replicas", replicaMismatch: "replicas",
  podPending: "pending", pvcPending: "pending", imagePull: "image", nodeNotReady: "node", nodePressure: "node", pvcFilling: "volume",
  containerCreating: "volume", initFailure: "crash",
};

/* ───────────── facts (cluster reads) ───────────── */

/**
 * Everything the checks need, read in the incident's cluster context.
 * deps: { get(path) → JSON, depends() → graph dependsOn | null, elsewhere() → image rows | null, recurrence → {count,last30,verdict,resetAfterFix} }
 */
export async function gatherFacts(s, deps) {
  const r = s.rca || {};
  const ev = r.evidenceItems || [];
  const ids = (kind, re = /./) => ev.filter((e) => e.kind === kind && re.test(e.text)).map((e) => e.id);
  const f = {
    rule: s.rule, kind: KIND_OF_RULE[s.rule] || "general", signal: s.signal, ns: s.namespace, target: s.target, node: s.node || null,
    severity: s.severity, evidence: ev, hypotheses: r.hypotheses || [], changes: r.changes || [], userImpact: r.userImpact || null,
    exit: parseExit(ev), ids, proposed: s.remediation || null, usage: s.remediation?.sizing?.measured || null, trend: r.trend || null,
    history: deps.recurrence || null, deps: null, elsewhere: null, pods: [], replicas: null, container: null,
    quota: null, limitRangeMaxMi: null, nodes: [], cluster: null, errors: [],
  };
  const safe = async (label, fn) => { try { return await fn(); } catch (e) { f.errors.push(`${label}: ${e.message}`); return null; } };
  // Workload, its container, its pods.
  if (s.namespace && s.target) {
    const wl = await safe("workload", async () => {
      for (const k of ["deployments", "statefulsets", "daemonsets"]) {
        const o = await deps.get(`/apis/apps/v1/namespaces/${s.namespace}/${k}/${encodeURIComponent(s.target)}`).catch(() => null);
        if (o?.metadata?.name) return o;
      }
      return null;
    });
    if (wl) {
      f.replicas = wl.spec?.replicas ?? null;
      const cs = wl.spec?.template?.spec?.containers || [];
      const c = cs.find((x) => x.name === s.remediation?.container) || cs[0] || {};
      f.container = { name: c.name, limitMi: memMi(c.resources?.limits?.memory), requestMi: memMi(c.resources?.requests?.memory), cpuLimitM: cpuM(c.resources?.limits?.cpu), cpuRequestM: cpuM(c.resources?.requests?.cpu), readinessProbe: !!c.readinessProbe, livenessProbe: !!c.livenessProbe, image: c.image || null };
      const sel = Object.entries(wl.spec?.selector?.matchLabels || {}).map(([k, v]) => `${k}=${v}`).join(",");
      const pl = sel ? await safe("pods", () => deps.get(`/api/v1/namespaces/${s.namespace}/pods?labelSelector=${encodeURIComponent(sel)}`)) : null;
      f.pods = (pl?.items || []).map((p) => {
        const st = (p.status?.containerStatuses || [])[0] || {};
        return { name: p.metadata.name, node: p.spec?.nodeName || null, phase: p.status?.phase, ready: (p.status?.containerStatuses || []).every((x) => x.ready) && (p.status?.containerStatuses || []).length > 0,
          restarts: (p.status?.containerStatuses || []).reduce((a, x) => a + (x.restartCount || 0), 0), waiting: st.state?.waiting?.reason || null,
          lastExit: st.lastState?.terminated ? { code: st.lastState.terminated.exitCode, reason: st.lastState.terminated.reason } : null };
      });
    }
  }
  // Namespace quota and LimitRange.
  if (s.namespace) {
    const q = await safe("quota", () => deps.get(`/api/v1/namespaces/${s.namespace}/resourcequotas`));
    for (const it of q?.items || []) {
      const h = it.status?.hard || {}, u = it.status?.used || {};
      const pick = (k, conv) => (h[k] != null ? { hard: conv(h[k]), used: conv(u[k] || 0) } : null);
      f.quota = { ...(f.quota || {}), memReq: pick("requests.memory", memMi) || f.quota?.memReq || null, memLim: pick("limits.memory", memMi) || f.quota?.memLim || null, cpuReq: pick("requests.cpu", cpuM) || f.quota?.cpuReq || null, cpuLim: pick("limits.cpu", cpuM) || f.quota?.cpuLim || null };
    }
    const lr = await safe("limitrange", () => deps.get(`/api/v1/namespaces/${s.namespace}/limitranges`));
    const max = (lr?.items || []).flatMap((x) => x.spec?.limits || []).filter((l) => l.type === "Container" && l.max?.memory).map((l) => memMi(l.max.memory));
    if (max.length) f.limitRangeMaxMi = Math.min(...max);
  }
  // Nodes: allocatable vs what pods request; pressure; the cluster total.
  const nodes = await safe("nodes", () => deps.get("/api/v1/nodes"));
  const all = await safe("all pods", () => deps.get("/api/v1/pods?limit=5000"));
  if (nodes) {
    const req = new Map();
    for (const p of all?.items || []) {
      if (["Succeeded", "Failed"].includes(p.status?.phase) || !p.spec?.nodeName) continue;
      const cur = req.get(p.spec.nodeName) || { mem: 0, cpu: 0 };
      for (const c of p.spec?.containers || []) { cur.mem += memMi(c.resources?.requests?.memory) || 0; cur.cpu += cpuM(c.resources?.requests?.cpu) || 0; }
      req.set(p.spec.nodeName, cur);
    }
    f.nodes = (nodes.items || []).map((n) => {
      const conds = n.status?.conditions || [];
      return { name: n.metadata.name, allocMi: memMi(n.status?.allocatable?.memory), allocM: cpuM(n.status?.allocatable?.cpu), reqMi: req.get(n.metadata.name)?.mem || 0, reqM: req.get(n.metadata.name)?.cpu || 0,
        ready: conds.some((c) => c.type === "Ready" && c.status === "True"), pressure: conds.filter((c) => /Pressure$/.test(c.type) && c.status === "True").map((c) => c.type),
        schedulable: !n.spec?.unschedulable && !(n.spec?.taints || []).some((t) => t.effect === "NoSchedule"), worker: !n.metadata?.labels?.["node-role.kubernetes.io/master"] && !n.metadata?.labels?.["node-role.kubernetes.io/control-plane"] };
    });
    const w = f.nodes.filter((n) => n.schedulable && n.ready);
    f.cluster = { allocMi: w.reduce((a, n) => a + (n.allocMi || 0), 0), reqMi: w.reduce((a, n) => a + n.reqMi, 0), allocM: w.reduce((a, n) => a + (n.allocM || 0), 0), reqM: w.reduce((a, n) => a + n.reqM, 0),
      largestFreeMi: Math.max(0, ...w.map((n) => (n.allocMi || 0) - n.reqMi)) };
  }
  // Memory use measured now (Prometheus, 7 days), not the value stored when the fix was planned.
  const live = await safe("usage", () => deps.usage?.());
  if (live?.measured?.peakMi != null) f.usage = live.measured;
  else if (live) f.usageWhy = explainProm(live.measured?.error || live.prometheus?.error || "");
  // Fallback: what the pods use right now (metrics API), when there is no history.
  if (f.usage?.peakMi == null && s.namespace && f.pods.length) {
    const pm = await safe("live metrics", () => deps.get(`/apis/metrics.k8s.io/v1beta1/namespaces/${s.namespace}/pods`));
    const mine = new Set(f.pods.map((p) => p.name));
    const vals = (pm?.items || []).filter((x) => mine.has(x.metadata?.name)).map((x) => Math.max(0, ...(x.containers || []).filter((c) => !f.container?.name || c.name === f.container.name).map((c) => memMi(c.usage?.memory) || 0)));
    if (vals.length) f.usageNowMi = Math.max(...vals);
  }
  f.deps = await safe("dependencies", () => deps.depends?.()) || null;
  f.elsewhere = await safe("image elsewhere", () => deps.elsewhere?.()) || null;
  return f;
}

/** Why Prometheus could not be used, in words an operator can act on. */
export function explainProm(msg = "") {
  const m = String(msg);
  if (/403|forbidden/i.test(m)) return "Prometheus refused the query (403): the service account needs the cluster-monitoring-view role";
  if (/401|unauthori/i.test(m)) return "Prometheus rejected the token (401)";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) return "the Thanos querier address does not resolve from here";
  if (/ECONNREFUSED|ETIMEDOUT|timed? ?out|socket/i.test(m)) return "the Thanos querier did not answer";
  if (/no container_memory/i.test(m)) return "Prometheus has no memory series for this container yet";
  return m ? m.slice(0, 120) : "Prometheus not reachable";
}

function parseExit(ev) {
  for (const e of ev) {
    const m = String(e.text).match(/exited (\d+)(?: \(([^)]+)\))?/);
    if (e.kind === "X" && m) return { code: Number(m[1]), reason: m[2] || null, id: e.id };
  }
  return null;
}

/* ───────────── capacity and fit ───────────── */

/** Would a memory limit (and request) fit at every layer? */
export function fitMemory(f, limitMi, requestMi = null) {
  const c = f.container || {};
  const replicas = Math.max(1, f.replicas ?? f.pods.length ?? 1);
  const dLim = Math.max(0, (limitMi - (c.limitMi || 0)) * replicas);
  const dReq = requestMi ? Math.max(0, (requestMi - (c.requestMi || 0)) * replicas) : 0;
  const q = f.quota || {};
  const quotaOk = (!q.memLim || q.memLim.used + dLim <= q.memLim.hard) && (!q.memReq || q.memReq.used + dReq <= q.memReq.hard);
  const lrOk = !f.limitRangeMaxMi || limitMi <= f.limitRangeMaxMi;
  const big = Math.max(0, ...f.nodes.filter((n) => n.schedulable && n.ready).map((n) => n.allocMi || 0));
  const nodeOk = !big || limitMi <= big * 0.8;
  const podNode = f.nodes.find((n) => n.name === f.pods[0]?.node);
  const nodeReqOk = !podNode || !dReq || podNode.reqMi + dReq / replicas <= podNode.allocMi;
  const clusterOk = !f.cluster || f.cluster.reqMi + dReq <= f.cluster.allocMi;
  return { quota: quotaOk, limitRange: lrOk, node: nodeOk && nodeReqOk, cluster: clusterOk, all: quotaOk && lrOk && nodeOk && nodeReqOk && clusterOk, dLim, dReq };
}

/** The four bars: container, namespace quota, the pod's node, the cluster — after the change. */
export function capacityLayers(f, limitMi = null, requestMi = null) {
  const c = f.container || {}, layers = [];
  const fit = limitMi ? fitMemory(f, limitMi, requestMi) : { dLim: 0, dReq: 0 };
  const peak = f.usage?.peakMi;
  if (limitMi || c.limitMi) {
    const lim = limitMi || c.limitMi;
    layers.push({ name: "Container (limit)", used: peak ?? null, total: lim, pct: peak != null ? pct(peak, lim) : null, text: peak != null ? `peak ${gi(peak)} of ${gi(lim)} · ${Math.max(0, 100 - pct(peak, lim))}% headroom` : `limit ${gi(lim)} · no usage history` });
  }
  const q = f.quota?.memLim || f.quota?.memReq;
  if (q) { const used = q.used + (f.quota?.memLim ? fit.dLim : fit.dReq); layers.push({ name: "Namespace quota", used, total: q.hard, pct: pct(used, q.hard), text: `${gi(used)} of ${gi(q.hard)} ${f.quota?.memLim ? "limits" : "requests"}` }); }
  else layers.push({ name: "Namespace quota", used: null, total: null, pct: null, text: "no memory quota" });
  const n = f.nodes.find((x) => x.name === f.pods.find((p) => !p.ready)?.node) || f.nodes.find((x) => x.name === f.pods[0]?.node);
  if (n) { const used = n.reqMi + (fit.dReq / Math.max(1, f.replicas || 1)); layers.push({ name: `Node ${n.name}`, used, total: n.allocMi, pct: pct(used, n.allocMi), text: `${pct(used, n.allocMi)}% requested${n.pressure.length ? ` · ${n.pressure.join(", ")}` : " · no pressure"}` }); }
  if (f.cluster) { const used = f.cluster.reqMi + fit.dReq; layers.push({ name: "Cluster", used, total: f.cluster.allocMi, pct: pct(used, f.cluster.allocMi), text: `${pct(used, f.cluster.allocMi)}% requested of ${gi(f.cluster.allocMi)}` }); }
  return layers;
}

/* ───────────── steps per issue type ───────────── */

const H = (f, id) => f.hypotheses.find((h) => h.id === id);
const hs = (h) => (!h ? "unknown" : h.status === "confirmed" ? "problem" : h.status === "ruled_out" ? "ruled_out" : "unknown");
const evOf = (h) => (h?.evidence || []).slice(0, 3);

function stepWorkload(f) {
  if (!f.pods.length) return { title: "Workload", status: f.replicas === 0 ? "problem" : "unknown", detail: f.replicas === 0 ? "Scaled to 0 replicas — nothing is running." : "No pods found for the workload." };
  const ready = f.pods.filter((p) => p.ready).length, total = f.pods.length;
  const bad = f.pods.filter((p) => !p.ready);
  const why = bad[0] ? ` (${bad[0].waiting || bad[0].phase}${bad[0].restarts ? ` · ${bad[0].restarts} restarts` : ""})` : "";
  return { title: "Workload", status: ready === total ? "ruled_out" : ready === 0 ? "problem" : "degraded",
    detail: ready === total ? `All ${total} pods ready.` : ready === 0 ? `None of ${total} pods ready${why} — the service is down.` : `${ready} of ${total} pods ready${why} → service at ${pct(ready, total)}% capacity, not down.` };
}
function stepChanges(f) {
  const c = f.changes.find((x) => x.onPath && x.minutesBefore != null && x.minutesBefore >= 0 && x.minutesBefore <= 24 * 60);
  const cid = f.ids("C")[0];
  if (f.history?.resetAfterFix) return { title: "What changed?", status: "problem", detail: f.history.resetAfterFix, evidence: cid ? [cid] : [] };
  if (c) return { title: "What changed?", status: "problem", detail: `${String(c.text).replace(/^\S+T\S+\s*/, "")} — ${c.minutesBefore} min before the failure.`, evidence: cid ? [cid] : [] };
  return { title: "What changed?", status: f.changes ? "ruled_out" : "unknown", detail: f.changes.length ? "Changes in the window, but none on this workload before the failure." : "No change on this workload in the last 24 h." };
}
function stepNamespace(f, limitMi) {
  const q = f.quota || {};
  if (!q.memLim && !q.memReq && !q.cpuReq && !f.limitRangeMaxMi) return { title: `Namespace ${f.ns}`, status: "has_room", detail: "No quota or LimitRange on the namespace." };
  const parts = [];
  if (q.memReq) parts.push(`memory requests ${gi(q.memReq.used)} / ${gi(q.memReq.hard)}`);
  if (q.memLim) parts.push(`limits ${gi(q.memLim.used)} / ${gi(q.memLim.hard)}`);
  if (q.cpuReq) parts.push(`CPU requests ${q.cpuReq.used}m / ${q.cpuReq.hard}m`);
  if (f.limitRangeMaxMi) parts.push(`LimitRange max ${gi(f.limitRangeMaxMi)} per container`);
  const fit = limitMi ? fitMemory(f, limitMi, f.proposed?.afterRequest ? memMi(f.proposed.afterRequest) : null) : null;
  const full = (q.memReq && q.memReq.used >= q.memReq.hard) || (q.memLim && q.memLim.used >= q.memLim.hard);
  return { title: `Namespace ${f.ns}`, status: fit ? (fit.quota && fit.limitRange ? "has_room" : "problem") : full ? "problem" : "has_room",
    detail: `Quota: ${parts.join(", ")}.${fit ? (fit.quota && fit.limitRange ? ` → ${gi(limitMi)} is allowed.` : ` → ${gi(limitMi)} would ${!fit.limitRange ? "exceed the LimitRange" : "exceed the quota"}.`) : ""}` };
}
function stepNode(f) {
  const bad = f.pods.find((p) => !p.ready) || f.pods[0];
  const n = f.nodes.find((x) => x.name === (bad?.node || f.node));
  if (!n) return { title: "Node", status: "unknown", detail: "The pod's node is not known." };
  const others = f.nodes.filter((x) => x.name !== n.name && x.schedulable && x.ready).sort((a, b) => ((b.allocMi || 0) - b.reqMi) - ((a.allocMi || 0) - a.reqMi))[0];
  const nid = f.ids("N")[0];
  return { title: `Node ${n.name}`, status: !n.ready || n.pressure.length ? "problem" : "ruled_out",
    detail: `Memory requested ${pct(n.reqMi, n.allocMi)}% of ${gi(n.allocMi)}${n.pressure.length ? `, ${n.pressure.join(", ")}` : ", no pressure"}${n.ready ? "" : ", NOT Ready"}.${others ? ` ${others.name} has ${gi((others.allocMi || 0) - others.reqMi)} free if the pod moves.` : ""}`, evidence: nid ? [nid] : [] };
}
function stepCluster(f, dReq = 0) {
  if (!f.cluster) return { title: "Cluster", status: "unknown", detail: "Node capacity not readable." };
  const before = pct(f.cluster.reqMi, f.cluster.allocMi), after = pct(f.cluster.reqMi + dReq, f.cluster.allocMi);
  return { title: "Cluster", status: after > 90 ? "problem" : "ruled_out", detail: `Requested ${before}% of ${gi(f.cluster.allocMi)} allocatable${dReq ? `; after the fix ${after}%` : ""}. Largest free block on one node ${gi(f.cluster.largestFreeMi)}.${after > 90 ? " The cluster is nearly full." : ""}` };
}
function stepDeps(f) {
  const d = f.deps;
  if (!d || d.error) return { title: "Dependencies", status: "unknown", detail: d?.error || "Dependencies not in the knowledge graph yet." };
  const svc = (d.calls || []).filter((c) => c.kind === "Service");
  if (!svc.length) return { title: "Dependencies", status: "ruled_out", detail: "It calls no other service in the cluster (from its configuration)." };
  const down = svc.filter((c) => c.ready < c.pods || c.pods === 0);
  const lid = f.ids("L", /refused|timeout|unreachable|no such host|dial tcp/i)[0];
  return down.length
    ? { title: "Dependencies", status: "problem", detail: `${down.map((c) => `${c.name} ${c.ready}/${c.pods} ready`).join(", ")} — ${down.length === 1 ? "it is" : "they are"} unhealthy.`, evidence: lid ? [lid] : [] }
    : { title: "Dependencies", status: "ruled_out", detail: `${svc.map((c) => `${c.name} ${c.ready}/${c.pods} ready`).join(", ")} → the cause is inside ${f.target}.` };
}
function stepElsewhere(f) {
  const rows = f.elsewhere?.rows || [];
  const parts = [];
  if (f.elsewhere?.insight) parts.push(f.elsewhere.insight.text.split(".")[0] + ".");
  else if (rows.filter((r) => !r.current).length) parts.push(`The same image runs on ${rows.filter((r) => !r.current).length} other workload(s).`);
  if (f.history?.count > 1) parts.push(`${f.history.count} occurrences in 90 days.`);
  if (!f.userImpact) parts.push("APM user impact: not connected.");
  else parts.push(`APM: ${f.userImpact.text}.`);
  return { title: "Elsewhere and history", status: f.userImpact && rows.length ? "ruled_out" : "unknown", detail: parts.join(" ") };
}

/** OOM kill: is it OOM, limit vs use, changes, workload, namespace, node, cluster, dependencies, elsewhere. */
function oomSteps(f, limitMi) {
  const x = f.exit, u = f.usage || {};
  const lim = f.container?.limitMi;
  const growth = u.growthMiPerH ?? f.trend?.growthMiPerH;
  const isLeak = growth != null && growth > 5;
  const fit = limitMi ? fitMemory(f, limitMi, f.proposed?.afterRequest ? memMi(f.proposed.afterRequest) : null) : null;
  return [
    { title: "Is it really an OOM kill?", status: x?.code === 137 || /oom/i.test(x?.reason || "") ? "confirmed" : "unknown",
      detail: x ? `Exit code ${x.code}${x.reason ? `, reason ${x.reason}` : ""}. ${f.ids("E", /Evicted/i).length ? "Also evicted by the node." : "Not a node eviction (no Evicted event)."} ${f.ids("E", /Unhealthy|probe/i).length ? "Probe failures seen too." : "Not a probe kill."}` : "No termination record read.", evidence: [x?.id, ...f.ids("E", /oom/i)].filter(Boolean).slice(0, 2) },
    { title: "Container: limit vs real use", status: u.peakMi != null ? "problem" : "unknown",
      detail: u.peakMi != null ? `Limit ${gi(lim)}. Peak in 7 days ${gi(u.peakMi)}${u.p95Mi != null ? `, p95 ${gi(u.p95Mi)}` : ""}${growth != null ? `, growth ${growth} Mi/h` : ""} → ${isLeak ? "keeps growing: a leak or unbounded cache" : "spikes, not a leak"}.` : `Limit ${gi(lim)}. No 7-day history: ${f.usageWhy || "Prometheus not reachable"}.${f.usageNowMi != null ? ` Right now the largest pod uses ${gi(f.usageNowMi)}${lim ? ` (${Math.round((f.usageNowMi / lim) * 100)}% of the limit)` : ""}.` : ""} How far above the limit it needs to go is unknown.`, evidence: [...f.ids("M"), ...f.ids("R")].slice(0, 2) },
    stepChanges(f), stepWorkload(f), stepNamespace(f, limitMi), stepNode(f), stepCluster(f, fit?.dReq || 0), stepDeps(f), stepElsewhere(f),
  ];
}
function crashSteps(f) {
  const x = f.exit;
  const dep = stepDeps(f);
  const depH = H(f, "dependency"), cfgH = H(f, "config"), chH = H(f, "change"), prH = H(f, "probe"), memH = H(f, "memory");
  return [
    { title: "What kind of crash?", status: x ? "confirmed" : "unknown", detail: x ? (x.code === 137 ? "Exit 137 — killed for memory, not a crash in the app." : `Exit ${x.code}${x.reason ? ` (${x.reason})` : ""} → the app exits on its own, not killed for memory.`) : "No exit code read.", evidence: x ? [x.id] : [] },
    { title: "Bad rollout?", status: hs(chH), detail: chH?.why || "No rollout information.", evidence: evOf(chH) },
    { title: "Config / secrets", status: hs(cfgH), detail: cfgH?.why || "Not checked.", evidence: evOf(cfgH) },
    dep.status === "problem" ? dep : { ...dep, status: depH?.status === "confirmed" ? "problem" : dep.status, detail: depH?.status === "confirmed" ? `${depH.why} ${dep.detail}` : dep.detail, evidence: [...(dep.evidence || []), ...evOf(depH)].slice(0, 3) },
    { title: "Resources", status: memH?.status === "confirmed" ? "problem" : "ruled_out", detail: memH?.status === "confirmed" ? "Killed for memory (exit 137)." : "No OOM kill; not starved of memory.", evidence: evOf(memH) },
    { title: "Probes", status: hs(prH), detail: prH?.why || "Not checked.", evidence: evOf(prH) },
    stepNode(f), stepWorkload(f),
  ];
}
function pendingSteps(f) {
  const cap = H(f, "capacity"), quota = H(f, "quota"), storage = H(f, "storage");
  const c = f.container || {};
  const fitsSomewhere = f.nodes.some((n) => n.schedulable && n.ready && (n.allocMi || 0) - n.reqMi >= (c.requestMi || 0) && (n.allocM || 0) - n.reqM >= (c.cpuRequestM || 0));
  return [
    { title: "Why is it not scheduled?", status: "confirmed", detail: f.ids("E", /FailedScheduling/i).length ? "The scheduler reports FailedScheduling." : f.signal || "Pending.", evidence: f.ids("E", /FailedScheduling|Insufficient|unbound/i).slice(0, 2) },
    { title: "Enough room on a node?", status: cap?.status === "confirmed" || !fitsSomewhere ? "problem" : "ruled_out", detail: `Pod asks for ${gi(c.requestMi)} / ${c.cpuRequestM ?? "?"}m. ${fitsSomewhere ? "At least one node has that free." : "No ready, schedulable node has that free."}`, evidence: evOf(cap) },
    { title: "Namespace quota", status: hs(quota), detail: quota?.why || stepNamespace(f).detail, evidence: evOf(quota) },
    { title: "Volume bound?", status: hs(storage), detail: storage?.why || "No volume information.", evidence: evOf(storage) },
    { title: "Node selectors / taints", status: f.ids("E", /didn't match|taint|affinity/i).length ? "problem" : "ruled_out", detail: f.ids("E", /didn't match|taint|affinity/i).length ? "Nodes are excluded by selector, affinity or taints." : "No selector or taint mismatch reported." },
    stepCluster(f), stepChanges(f),
  ];
}
function imageSteps(f) {
  const auth = H(f, "auth"), missing = H(f, "missing"), ch = H(f, "change");
  return [
    { title: "Which pull error?", status: "confirmed", detail: f.ids("E", /pull|image/i).length ? f.evidence.find((e) => e.kind === "E" && /pull|image/i.test(e.text))?.text.slice(0, 160) : f.signal, evidence: f.ids("E", /pull|image/i).slice(0, 2) },
    { title: "Credentials (pull secret)", status: hs(auth), detail: auth?.why || "Not checked.", evidence: evOf(auth) },
    { title: "Does the image / tag exist?", status: hs(missing), detail: missing?.why || "Not checked.", evidence: evOf(missing) },
    { title: "Did a change set a new image?", status: hs(ch), detail: ch?.why || "No change seen.", evidence: evOf(ch) },
    { title: "Same image elsewhere", status: (f.elsewhere?.rows || []).some((r) => !r.current && r.ready === r.pods) ? "ruled_out" : "unknown", detail: (f.elsewhere?.rows || []).some((r) => !r.current && r.ready === r.pods) ? "The same image runs on another workload — the registry and image are fine there." : "No other copy of this image to compare." },
    stepWorkload(f),
  ];
}
function nodeSteps(f) {
  const n = f.nodes.find((x) => x.name === (f.node || f.target));
  const pods = n ? f.nodes.length : 0; void pods;
  return [
    { title: "Node state", status: n ? (!n.ready ? "problem" : n.pressure.length ? "problem" : "ruled_out") : "unknown", detail: n ? `${n.ready ? "Ready" : "NOT Ready"}${n.pressure.length ? `, ${n.pressure.join(", ")}` : ""}${n.schedulable ? "" : ", cordoned"}.` : "Node not found.", evidence: f.ids("N").slice(0, 2) },
    { title: "Memory / disk pressure", status: n?.pressure.length ? "problem" : "ruled_out", detail: n ? `Requested ${pct(n.reqMi, n.allocMi)}% memory, ${pct(n.reqM, n.allocM)}% CPU of allocatable.` : "—" },
    { title: "Can the others take its pods?", status: f.cluster && f.cluster.reqMi + (n?.reqMi || 0) <= f.cluster.allocMi ? "has_room" : "problem", detail: f.cluster && n ? `Moving ${gi(n.reqMi)} of requests leaves the cluster at ${pct(f.cluster.reqMi, f.cluster.allocMi - (n.allocMi || 0))}% on the remaining nodes.` : "Unknown." },
    stepChanges(f), stepElsewhere(f),
  ];
}
function volumeSteps(f) {
  const m = f.evidence.find((e) => /\d+%/.test(e.text) && /used|full|capacity/i.test(e.text));
  return [
    { title: "How full, how fast?", status: "confirmed", detail: m ? m.text.slice(0, 160) : f.signal, evidence: m ? [m.id] : [] },
    { title: "Can it be expanded?", status: f.proposed?.action === "expand_pvc" ? "has_room" : "unknown", detail: f.proposed?.action === "expand_pvc" ? `Proposed: ${f.proposed.beforeStorage || "?"} → ${f.proposed.afterStorage || "?"} (cannot be shrunk back; the dry run checks the storage class).` : "No expansion proposed." },
    stepChanges(f), stepWorkload(f),
  ];
}
function notReadySteps(f) {
  const pr = H(f, "probe"), dep = stepDeps(f);
  return [
    { title: "Running but not ready?", status: "confirmed", detail: f.signal || "Pods not ready.", evidence: f.ids("E", /Unhealthy|Readiness/i).slice(0, 2) },
    { title: "Readiness probe", status: hs(pr), detail: pr?.why || (f.container?.readinessProbe ? "A readiness probe is set." : "No readiness probe."), evidence: evOf(pr) },
    dep, stepChanges(f), stepWorkload(f), stepNode(f),
  ];
}
function replicaSteps(f) {
  return [stepWorkload(f), ...pendingSteps(f).slice(1, 4), stepChanges(f), stepCluster(f)];
}
function generalSteps(f) {
  return [{ title: "Symptom", status: "confirmed", detail: f.signal || f.rule }, stepWorkload(f), stepChanges(f), stepDeps(f), stepNode(f), stepCluster(f), stepElsewhere(f)];
}

/* ───────────── options per issue type ───────────── */

function oomOptions(f) {
  const p = f.proposed || {};
  const A = memMi(p.afterMemory);
  const opts = [];
  const reset = !!f.history?.resetAfterFix;
  const fitTxt = (fit) => `Fits quota ${fit.quota && fit.limitRange ? "✓" : "✕"} node ${fit.node ? "✓" : "✕"} cluster ${fit.cluster ? "✓" : "✕"}`;
  if (A && p.action === "increase_memory") {
    const fit = fitMemory(f, A, p.afterRequest ? memMi(p.afterRequest) : null);
    opts.push({ id: "A", title: reset ? `Raise to ${gi(A)} and change Git` : `Raise to ${gi(A)}`, fits: fit, action: "approve", tone: fit.all ? "good" : "bad",
      sub: `${fitTxt(fit)} · reversible`, points: [p.sizing?.basis?.[1] || p.sizing?.basis?.[0] || "Sized from measured use", ...(reset ? ["Git PR stops Argo CD setting it back"] : [])] });
    if (reset) opts.push({ id: "B", title: `Raise to ${gi(A)} only`, fits: fit, action: "approve", tone: "bad", label: "won't hold", sub: `${fitTxt(fit)} · but the limit is set back on the next sync`, points: [`Same as the last ${Math.max(1, (f.history?.count || 2) - 1)} fixes`] });
  }
  const ins = f.elsewhere?.insight;
  if (ins) {
    const v = memMi(ins.limit), fit = fitMemory(f, v);
    opts.push({ id: "C", title: `Use ${ins.limit} like ${ins.from.split(" ")[0]}`, fits: fit, action: "use-memory", limit: ins.limit, from: ins.from, tone: fit.all ? "ok" : "bad", label: "proven elsewhere",
      sub: `${fitTxt(fit)}${A ? ` · ${gi(Math.max(0, v - A))} more than the sized value` : ""}`, points: ["Choose if use keeps growing"] });
  }
  const growth = f.usage?.growthMiPerH ?? f.trend?.growthMiPerH;
  if (growth > 5) opts.push({ id: "D", title: "Fix the leak / cap the cache", action: "manual", tone: "ok", label: "permanent", sub: `Memory grows ~${Math.round(growth)} Mi/h — more memory only buys time`, points: ["Profile the app or cap its cache in config"] });
  if (!opts.length) opts.push({ id: "M", title: "Set a memory limit by hand", action: "manual", tone: "ok", sub: "No safe automatic size", points: [] });
  // Nothing automatic fits: making room comes first, and says which layer blocks it.
  if (!opts.some((o) => o.fits?.all && o.label !== "won't hold") && !opts.some((o) => o.action === "manual")) {
    const f0 = opts.find((o) => o.fits)?.fits || {};
    const where = [!f0.quota && "the namespace quota", !f0.limitRange && "the LimitRange", !f0.node && "the node size", !f0.cluster && "the cluster capacity"].filter(Boolean).join(", ");
    opts.push({ id: "room", title: "Make room first", action: "manual", tone: "good", sub: `The new limit does not fit ${where || "the namespace"}: raise or free it, then apply the fix`, points: [] });
  }
  // Recommended: the first option that fits and will hold.
  const rec = opts.find((o) => o.fits?.all && o.label !== "won't hold" && o.action !== "manual") || opts.find((o) => o.action === "manual") || opts[0];
  rec.recommended = true;
  return opts;
}
function crashOptions(f) {
  const opts = [];
  const down = (f.deps?.calls || []).filter((c) => c.kind === "Service" && (c.pods === 0 || c.ready < c.pods));
  for (const d of down.slice(0, 2)) opts.push({ id: `dep-${d.name}`, title: d.pods === 0 ? `Scale ${d.workload || d.name} back up` : `Fix ${d.workload || d.name} first`, action: "manual", tone: "good",
    command: d.pods === 0 && d.workload ? `oc scale deployment/${d.workload} -n ${d.ns || f.ns} --replicas=1` : null, sub: `${d.name} is ${d.ready}/${d.pods} ready — ${f.target} cannot work without it`, points: ["Then find who scaled it down (change history)"] });
  const p = f.proposed || {};
  if (p.command) opts.push({ id: "fix", title: p.action === "rollout_undo" ? "Roll back to the previous version" : p.action === "rollout_restart" ? `Restart ${f.target}` : "Apply the proposed fix", action: "approve", command: p.command,
    tone: down.length && p.action === "rollout_restart" ? "bad" : "ok", label: down.length && p.action === "rollout_restart" ? "won't help" : null, sub: p.rationale ? String(p.rationale).slice(0, 140) : "", points: [] });
  if (H(f, "config")?.status === "confirmed") opts.push({ id: "cfg", title: "Fix the missing configuration", action: "manual", tone: "good", sub: H(f, "config").why, points: [] });
  if (!opts.length) opts.push({ id: "M", title: "Investigate the application logs", action: "manual", tone: "ok", sub: "No safe automatic fix", points: [] });
  (opts.find((o) => o.tone === "good") || opts.find((o) => o.label !== "won't help") || opts[0]).recommended = true;
  return opts;
}
function genericOptions(f) {
  const p = f.proposed || {}, opts = [];
  if (p.command) opts.push({ id: "fix", title: "Apply the proposed fix", action: "approve", command: p.command, tone: "ok", sub: String(p.rationale || "").slice(0, 160), points: [] });
  if (f.kind === "pending") {
    if (H(f, "quota")?.status === "confirmed") opts.push({ id: "quota", title: "Raise the namespace quota (or free some)", action: "manual", tone: "good", sub: "The quota is exhausted", points: [] });
    if (H(f, "capacity")?.status === "confirmed") opts.push({ id: "cap", title: "Add a node or lower the pod's request", action: "manual", tone: "good", sub: `Largest free block ${gi(f.cluster?.largestFreeMi)}`, points: [] });
    if (H(f, "storage")?.status === "confirmed") opts.push({ id: "pvc", title: "Fix the storage class / volume", action: "manual", tone: "good", sub: "The pod waits for a volume", points: [] });
  }
  if (f.kind === "image") {
    if (H(f, "auth")?.status === "confirmed") opts.push({ id: "secret", title: "Renew the pull secret", action: "manual", tone: "good", sub: "The registry refused the credentials", points: [] });
    if (H(f, "missing")?.status === "confirmed") opts.push({ id: "tag", title: "Point to an existing tag (or roll back)", action: "manual", tone: "good", sub: "The tag does not exist", points: [] });
  }
  if (f.kind === "node") opts.push({ id: "drain", title: "Cordon and drain the node, then check the kubelet", action: "manual", tone: "ok", command: `oc adm cordon ${f.node || f.target} && oc adm drain ${f.node || f.target} --ignore-daemonsets --delete-emptydir-data`, sub: "Moves its pods to the other nodes", points: [] });
  if (!opts.length) opts.push({ id: "M", title: "Needs a person", action: "manual", tone: "ok", sub: "No safe automatic fix", points: [] });
  (opts.find((o) => o.tone === "good") || opts[0]).recommended = true;
  return opts;
}

/** What would change the conclusion (said up front, like a careful engineer). */
function changeMind(f, kind) {
  if (kind === "oom") return [
    "Memory keeps growing after the fix → it is a leak: cap the cache or fix the code instead",
    f.elsewhere?.insight ? `Kills continue at the new limit → use ${f.elsewhere.insight.limit} (proven on ${f.elsewhere.insight.from.split(" ")[0]})` : "Kills continue at the new limit → size again from the new peak",
    ...(f.history?.resetAfterFix ? ["The limit is reset again → the Git change was not merged"] : []),
  ];
  if (kind === "crash") return ["The dependency is back but the crashes continue → look at the app's own logs", "Crashes start right after a rollout → roll back"];
  if (kind === "pending") return ["A node frees up and the pod stays Pending → selectors or taints, not capacity"];
  return ["New evidence after the fix → the investigation is run again"];
}

/**
 * Pure: facts → { steps, counts, capacity, options, changeMind }.
 */
export function investigate(f) {
  const kind = f.kind;
  const sized = memMi(f.proposed?.afterMemory);
  const steps = (kind === "oom" ? oomSteps(f, sized) : kind === "crash" ? crashSteps(f) : kind === "pending" ? pendingSteps(f) : kind === "image" ? imageSteps(f)
    : kind === "node" ? nodeSteps(f) : kind === "volume" ? volumeSteps(f) : kind === "notready" ? notReadySteps(f) : kind === "replicas" ? replicaSteps(f) : generalSteps(f))
    .map((s, i) => ({ n: i + 1, evidence: [], ...s, evidence: (s.evidence || []).filter(Boolean) }));
  const count = (st) => steps.filter((s) => s.status === st).length;
  const counts = { checks: steps.length, problems: count("problem"), degraded: count("degraded"), ruledOut: count("ruled_out") + count("has_room"), unknown: count("unknown"), confirmed: count("confirmed") };
  const options = kind === "oom" ? oomOptions(f) : kind === "crash" ? crashOptions(f) : genericOptions(f);
  const rec = options.find((o) => o.recommended);
  const capacity = kind === "oom" ? capacityLayers(f, rec?.limit ? memMi(rec.limit) : sized, f.proposed?.afterRequest ? memMi(f.proposed.afterRequest) : null) : capacityLayers(f);
  return { kind, steps, counts, capacity, options, changeMind: changeMind(f, kind), errors: f.errors || [] };
}

/** Prompt for the conclusion: the checks, not raw data. */
/** What the organisation's documents contributed (from the incident's SOP plan). */
export function knowledgeOf(plan) {
  if (!plan) return null;
  const byDoc = new Map();
  for (const x of plan.sources || []) {
    const g = byDoc.get(x.docId) || { docId: x.docId, title: x.title, kind: x.kind, url: x.url || null, owner: x.owner || null, updatedAt: x.updatedAt || null, why: x.why || [], sections: [], quotes: [] };
    g.sections.push(x.section); if (x.quote) g.quotes.push({ section: x.section, heading: x.heading || null, text: x.quote });
    byDoc.set(x.docId, g);
  }
  return {
    docs: [...byDoc.values()],
    documented: plan.checks?.documented || null, proven: plan.checks?.proven || null, applies: plan.checks?.applies || null,
    confidence: plan.confidence?.total ?? null, conflict: plan.conflict || null, summary: plan.summary || null,
    steps: (plan.steps || []).filter((x) => x.quote).slice(0, 4).map((x) => ({ title: x.title, ref: `${x.quote.docId} ${x.quote.section}`, text: x.quote.text })),
    method: plan.retrieval?.method || null,
  };
}

/** How the conclusion was reached, step by step, each step pointing at what it rests on. */
export function reasoningOf(s, inv, k) {
  const st = inv.steps || [];
  const first = st[0];
  const probs = st.filter((x) => x.status === "problem");
  const ruled = st.filter((x) => ["ruled_out", "has_room"].includes(x.status)).map((x) => x.title.replace(/^(Node|Namespace) .*$/, "$1").toLowerCase());
  const unknown = st.filter((x) => x.status === "unknown").map((x) => x.title.toLowerCase());
  const rec = (inv.options || []).find((o) => o.recommended);
  const out = [];
  out.push({ stage: "Symptom", text: first ? `${first.title.replace(/\?$/, "")}: ${first.detail}` : s.signal || s.title, refs: first?.evidence || [] });
  out.push({ stage: "What the checks found", text: probs.length ? probs.map((x) => `${x.title}: ${x.detail}`).join(" ") : "No layer is short of capacity or misconfigured.", refs: probs.flatMap((x) => x.evidence || []).slice(0, 4) });
  if (ruled.length || unknown.length) out.push({ stage: "Ruled out", text: `${ruled.length ? [...new Set(ruled)].join(", ") : "nothing"}${unknown.length ? `; could not check: ${unknown.join(", ")}` : ""}.`, refs: [] });
  if (k?.steps?.length) out.push({ stage: "What your documents say", text: k.steps.map((x) => `“${x.text}”`).slice(0, 2).join(" "), refs: k.steps.slice(0, 2).map((x) => x.ref) });
  else out.push({ stage: "What your documents say", text: "No SOP covers this problem — the plan comes from the evidence and past fixes. Add one to the SOP library.", refs: [] });
  if (k?.proven || inv.history) out.push({ stage: "What happened before", text: [k?.proven?.text, s.occurrences > 1 || inv.history?.count > 1 ? `${inv.history?.count || s.occurrences} occurrences in 90 days` : null].filter(Boolean).join(" · ") || "First time on this cluster.", refs: [] });
  if (k?.conflict) out.push({ stage: "Conflict", text: k.conflict, refs: [] });
  out.push({ stage: "Therefore", text: rec ? `${rec.title}${rec.sub ? ` — ${rec.sub}` : ""}.` : "No safe option; a person has to decide.", refs: k?.documented?.ok ? [String(k.documented.text).split(" (")[0]] : [] });
  return out;
}

export function conclusionPrompt(s, inv, k = null) {
  const steps = inv.steps.map((x) => `${x.n}. ${x.title} — ${x.status}: ${x.detail}${x.evidence?.length ? ` [${x.evidence.join("] [")}]` : ""}`).join("\n");
  const opts = inv.options.map((o) => `${o.id}: ${o.title}${o.recommended ? " (recommended)" : ""}${o.label ? ` [${o.label}]` : ""} — ${o.sub}`).join("\n");
  return `Incident: ${s.title} (${s.namespace}/${s.target}).
Checks done, in order (status: confirmed / problem / degraded / ruled_out / has_room / unknown):
${steps}
Options compared:
${opts}
${k?.steps?.length ? `What the organisation's SOPs say (cite as [docId §n]). ${FENCE_RULE}
${k.steps.map((x) => fence(x.ref, x.text)).join("\n")}
` : ""}Write the conclusion an experienced SRE would give: 2-3 sentences. Say what is wrong and why (citing the evidence ids already shown in brackets${k?.steps?.length ? ", and the SOP section that supports the fix" : ""}), what was ruled out, and which option to take. Use only the facts above.
JSON: {"conclusion": "..."}`;
}

/** The conclusion without AI: the problems, what was ruled out, the recommended option. */
export function plainConclusion(s, inv) {
  const probs = inv.steps.filter((x) => x.status === "problem").map((x) => x.detail.replace(/\.$/, ""));
  const ruled = inv.steps.filter((x) => ["ruled_out", "has_room"].includes(x.status)).map((x) => x.title.replace(/^(Node|Namespace|Cluster) .*$/, "$1").toLowerCase());
  const rec = inv.options.find((o) => o.recommended);
  return `${probs.length ? `${probs.join("; ")}.` : "No single problem confirmed."}${ruled.length ? ` Ruled out: ${[...new Set(ruled)].join(", ")}.` : ""}${rec ? ` Recommended: ${rec.title}.` : ""}`;
}
