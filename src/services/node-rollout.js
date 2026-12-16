// Node rollout watcher — one engine for every node rollout.
//
// Any change that makes the Machine Config Operator roll a node pool (an
// OpenShift upgrade, a KubeletConfig such as maxPods, a MachineConfig, a CA or
// pull-secret change) cordons, drains and reboots each node of the pool, one at
// a time. If one pod cannot leave, that node never reboots and the pool waits.
//
// This module reads the pool and its nodes and tells, node by node:
//   cordoned → drained → rebooting → Ready → workloads back
// and, for a node that waits longer than usual, WHY — each pod and its reason —
// with the fix (run through the existing fix runner: dry run, approval, temporary
// change undone when the rollout ends).
//
// Reasons checked:
//   pdb          a PodDisruptionBudget allows 0 disruptions
//   quota        a ResourceQuota is full, so the evicted pod's replacement is refused
//   terminating  a pod stuck Terminating (finalizer, long grace period)
//   volume       a volume still attached to the node
//   vm           a VM that cannot be evicted (virt-launcher pod)
//   capacity     evicted pods Pending: no room on other nodes
//   not-ready    the node does not come back Ready after its reboot
//   mcd          the Machine Config Daemon reports Degraded, with its message
//
// Read-only except through the fix runner. Upgrades use this same view in their
// Progress tab; other rollouts get a ROL-… record of their own.

import { kvGet, kvSet } from "../utils/kv-store.js";

const items = (r) => (Array.isArray(r) ? r : r?.items || []);
const cond = (o, t) => (o?.status?.conditions || []).find((c) => c.type === t) || null;
const MIN = 60000;
const ANN = { state: "machineconfiguration.openshift.io/state", cur: "machineconfiguration.openshift.io/currentConfig", want: "machineconfiguration.openshift.io/desiredConfig", reason: "machineconfiguration.openshift.io/reason" };
const SYSTEM_NS = /^(openshift(-.*)?|kube-.*|default|openshift-mcp|hypershift|open-cluster-management.*|multicluster-engine)$/;

/* ───────────────────────────── read ───────────────────────────── */

export async function collectRolloutData(k) {
  const safe = (p) => k.get(p).then(items).catch(() => []);
  const one = (p) => k.get(p).catch(() => null);
  const [mcps, nodes, pods, pdbs, deployments, replicasets, quotas, vas, mcs, kubeletconfigs, cv] = await Promise.all([
    safe("/apis/machineconfiguration.openshift.io/v1/machineconfigpools"),
    safe("/api/v1/nodes"),
    safe("/api/v1/pods"),
    safe("/apis/policy/v1/poddisruptionbudgets"),
    safe("/apis/apps/v1/deployments"),
    safe("/apis/apps/v1/replicasets"),
    safe("/api/v1/resourcequotas"),
    safe("/apis/storage.k8s.io/v1/volumeattachments"),
    safe("/apis/machineconfiguration.openshift.io/v1/machineconfigs"),
    safe("/apis/machineconfiguration.openshift.io/v1/kubeletconfigs"),
    one("/apis/config.openshift.io/v1/clusterversions/version"),
  ]);
  return { mcps, nodes, pods, pdbs, deployments, replicasets, quotas, vas, mcs, kubeletconfigs, cv };
}

/* ───────────────────────────── helpers ───────────────────────────── */

const matchLabels = (sel = {}, labels = {}) => Object.keys(sel.matchLabels || {}).length > 0 && Object.entries(sel.matchLabels).every(([k, v]) => labels?.[k] === v);
const isDaemon = (p) => (p.metadata?.ownerReferences || []).some((o) => o.kind === "DaemonSet");
const isMirror = (p) => !!p.metadata?.annotations?.["kubernetes.io/config.mirror"];
const done = (p) => ["Succeeded", "Failed"].includes(p.status?.phase);
export const evictable = (p) => !isDaemon(p) && !isMirror(p) && !done(p);

/** Which pool a node belongs to: a custom pool wins over worker / master. */
export function poolOfNode(node, mcps) {
  const labels = node.metadata?.labels || {};
  const fits = mcps.filter((m) => matchLabels(m.spec?.nodeSelector, labels));
  return fits.find((m) => !["worker", "master"].includes(m.metadata.name)) || fits.find((m) => m.metadata.name === "master") || fits[0] || null;
}

/** The Deployment behind a pod (via its ReplicaSet). */
export function ownerDeployment(pod, { replicasets = [], deployments = [] }) {
  const rsRef = (pod.metadata?.ownerReferences || []).find((o) => o.kind === "ReplicaSet");
  if (!rsRef) return null;
  const rs = replicasets.find((r) => r.metadata?.namespace === pod.metadata.namespace && r.metadata?.name === rsRef.name);
  const depName = (rs?.metadata?.ownerReferences || []).find((o) => o.kind === "Deployment")?.name || rsRef.name.replace(/-[a-z0-9]{5,10}$/, "");
  return deployments.find((d) => d.metadata?.namespace === pod.metadata.namespace && d.metadata?.name === depName) || null;
}

/** Parse a quantity (cpu or memory) to a number in base units; and back. */
export function qty(v) {
  const m = String(v ?? "").trim().match(/^([\d.]+)\s*(m|k|Ki|M|Mi|G|Gi|T|Ti)?$/);
  if (!m) return Number(v) || 0;
  const f = { m: 0.001, k: 1e3, Ki: 1024, M: 1e6, Mi: 1024 ** 2, G: 1e9, Gi: 1024 ** 3, T: 1e12, Ti: 1024 ** 4 }[m[2]] || 1;
  return Number(m[1]) * f;
}
export function raised(resource, hard) {
  if (/(^|\.)pods$|^count\//.test(resource)) return String(Math.ceil(Number(hard) + Math.max(2, Number(hard) * 0.1)));
  if (/cpu/.test(resource)) return `${Math.ceil(qty(hard) * 1.1 * 1000)}m`;
  if (/memory|storage/.test(resource)) return `${Math.ceil((qty(hard) * 1.1) / 1024 ** 2)}Mi`;
  return String(Math.ceil(Number(hard) * 1.1));
}

/** ResourceQuotas that are full (used ≥ hard) for pods or compute. */
export function fullQuotas(quotas, namespaces = null) {
  const out = [];
  for (const q of quotas) {
    const ns = q.metadata?.namespace;
    if (namespaces && !namespaces.has(ns)) continue;
    for (const [res, hard] of Object.entries(q.status?.hard || q.spec?.hard || {})) {
      if (!/pods|cpu|memory/.test(res)) continue;
      const used = q.status?.used?.[res];
      if (used == null) continue;
      const u = qty(used), h = qty(hard);
      if (h > 0 && u >= h * 0.95) out.push({ namespace: ns, name: q.metadata.name, resource: res, used: String(used), hard: String(hard), full: u >= h });
    }
  }
  return out;
}

/* ───────────────────────────── view ───────────────────────────── */

/**
 * The state of every node in every pool, with stuck reasons.
 * `memory` keeps the times first observed (cordoned, drained, rebooting, ready)
 * per node — the API does not keep that history; the record does.
 */
export function buildView(data, { now = Date.now(), memory = {}, usualMin = null } = {}) {
  const { mcps = [], nodes = [], pods = [], pdbs = [], quotas = [], vas = [] } = data;
  const mem = JSON.parse(JSON.stringify(memory || {}));
  const pools = mcps.map((m) => ({
    name: m.metadata.name, paused: !!m.spec?.paused,
    machines: m.status?.machineCount ?? 0, updated: m.status?.updatedMachineCount ?? 0, ready: m.status?.readyMachineCount ?? 0,
    degraded: cond(m, "Degraded")?.status === "True" ? (cond(m, "NodeDegraded")?.message || cond(m, "Degraded")?.message || "degraded") : null,
    updating: cond(m, "Updating")?.status === "True",
    updatingSince: cond(m, "Updating")?.status === "True" ? cond(m, "Updating").lastTransitionTime : null,
    target: m.spec?.configuration?.name || null, current: m.status?.configuration?.name || null,
    sources: (m.spec?.configuration?.source || []).map((s) => s.name),
    nodes: [],
  }));
  const pendingUnschedulable = pods.filter((p) => p.status?.phase === "Pending" && (p.status?.conditions || []).some((c) => c.type === "PodScheduled" && c.status === "False" && c.reason === "Unschedulable"));
  for (const n of nodes) {
    const pool = poolOfNode(n, mcps);
    const pv = pools.find((p) => p.name === pool?.metadata?.name);
    if (!pv) continue;
    const name = n.metadata.name;
    const ann = n.metadata?.annotations || {};
    const state = ann[ANN.state] || "Done";
    const curCfg = ann[ANN.cur], wantCfg = ann[ANN.want];
    const ready = cond(n, "Ready")?.status === "True";
    const cordoned = !!n.spec?.unschedulable;
    const onNode = pods.filter((p) => p.spec?.nodeName === name);
    const blocking = onNode.filter(evictable);
    const m0 = mem[name] || {};
    const cordonAt = (n.spec?.taints || []).find((t) => t.key === "node.kubernetes.io/unschedulable")?.timeAdded || m0.cordonedAt || null;
    const upToDate = curCfg && wantCfg && curCfg === wantCfg && curCfg === pv.target;
    // Phase, from what the node shows now.
    let phase;
    if (state === "Degraded") phase = "degraded";
    else if (upToDate && ready && state === "Done" && !cordoned) phase = "done";
    else if (!cordoned && state !== "Working" && !(wantCfg && curCfg !== wantCfg)) phase = pv.target && curCfg !== pv.target ? "waiting" : "done";
    else if (!ready) phase = "rebooting";
    else if (cordoned && blocking.length) phase = "draining";
    else if (cordoned) phase = "drained";
    else phase = "updating";
    // Remember first-seen times.
    const at = new Date(now).toISOString();
    if (cordonAt && !m0.cordonedAt) m0.cordonedAt = cordonAt;
    if (phase === "drained" && !m0.drainedAt) m0.drainedAt = at;
    if (phase === "rebooting" && !m0.rebootAt) { m0.rebootAt = at; if (!m0.drainedAt) m0.drainedAt = at; }
    if (phase === "done" && (m0.cordonedAt || m0.rebootAt) && !m0.readyAt) m0.readyAt = at;
    if (phase === "done" && m0.readyAt && m0.cordonedAt && !m0.minutes) m0.minutes = Math.max(1, Math.round((Date.parse(m0.readyAt) - Date.parse(m0.cordonedAt)) / MIN));
    mem[name] = m0;
    const readyPods = onNode.filter((p) => !isDaemon(p) && (p.status?.containerStatuses || []).every((c) => c.ready) && p.status?.phase === "Running").length;
    const appPods = onNode.filter((p) => !isDaemon(p) && !isMirror(p) && !done(p)).length;
    const since = m0.cordonedAt ? Math.round((now - Date.parse(m0.cordonedAt)) / MIN) : null;
    pv.nodes.push({ name, phase, state, ready, cordoned, since, times: m0, pods: { ready: readyPods, total: appPods, blocking: blocking.length }, mcdReason: ann[ANN.reason] || null, readyMessage: cond(n, "Ready")?.message || null });
  }
  // Usual time per node: the median of nodes that finished in this rollout, else 10 min.
  for (const pv of pools) {
    const mins = pv.nodes.map((x) => x.times.minutes).filter(Boolean).sort((a, b) => a - b);
    pv.usualMin = usualMin || (mins.length ? mins[Math.floor(mins.length / 2)] : Number(process.env.ROLLOUT_USUAL_NODE_MIN || 10));
    pv.order = pv.nodes.sort((a, b) => rank(a.phase) - rank(b.phase) || a.name.localeCompare(b.name)).map((x) => x.name);
    for (const nd of pv.nodes) {
      const over = nd.since != null && nd.since >= Math.max(pv.usualMin * 1.5, Number(process.env.ROLLOUT_STUCK_MIN || 10));
      const notReadyLong = nd.phase === "rebooting" && nd.times.rebootAt && (now - Date.parse(nd.times.rebootAt)) / MIN > Number(process.env.ROLLOUT_NOT_READY_MIN || 15);
      if (nd.phase === "degraded" || notReadyLong || (over && ["draining", "drained"].includes(nd.phase))) {
        nd.stuck = true;
        nd.reasons = reasonsFor(nd, data, { now, pendingUnschedulable });
      }
    }
  }
  return { pools, memory: mem, at: new Date(now).toISOString() };
}

const rank = (p) => ({ degraded: 0, draining: 1, drained: 2, rebooting: 3, updating: 4, done: 5, waiting: 6 }[p] ?? 7);

/** Why a node is stuck: each pod, its reason and the fix. */
export function reasonsFor(nd, data, { now = Date.now(), pendingUnschedulable = [] } = {}) {
  const { pods = [], pdbs = [], quotas = [], vas = [] } = data;
  const out = [];
  const add = (r) => { if (!out.some((x) => x.id === r.id)) out.push(r); };
  if (nd.phase === "degraded") {
    add({ id: `mcd:${nd.name}`, kind: "mcd", severity: "blocker", title: `Machine Config Daemon on ${nd.name} is Degraded`, detail: nd.mcdReason || "no reason given", recommendation: "Fix what the daemon reports (often an invalid KubeletConfig or MachineConfig). To roll back, delete or revert the config that started this rollout; the pool then renders the previous config.", fix: { mode: "guided", steps: [`oc describe node ${nd.name} | grep -A3 machineconfiguration`, "oc get kubeletconfig,machineconfig --sort-by=.metadata.creationTimestamp", "Revert or delete the last change; the pool re-renders and the node recovers"] } });
  }
  if (nd.phase === "rebooting") {
    add({ id: `notready:${nd.name}`, kind: "not-ready", severity: "blocker", title: `${nd.name} has not come back Ready after its reboot`, detail: nd.readyMessage || "kubelet not reporting Ready", recommendation: "Check the node console and kubelet. The pool waits until this node is Ready.", fix: { mode: "guided", steps: [`oc describe node ${nd.name}`, `oc adm node-logs ${nd.name} -u kubelet --tail=100`, "Open the node's console from your infrastructure (vSphere / BMC) if it does not answer"] } });
  }
  const onNode = pods.filter((p) => p.spec?.nodeName === nd.name && evictable(p));
  const namespaces = new Set(onNode.map((p) => p.metadata.namespace));
  for (const p of onNode) {
    const id = `${p.metadata.namespace}/${p.metadata.name}`;
    const labels = p.metadata?.labels || {};
    if (p.metadata?.deletionTimestamp) {
      const mins = Math.round((now - Date.parse(p.metadata.deletionTimestamp)) / MIN);
      const grace = p.metadata?.deletionGracePeriodSeconds ?? p.spec?.terminationGracePeriodSeconds ?? 30;
      const ends = new Date(Date.parse(p.metadata.deletionTimestamp) + grace * 1000);
      add({ id: `term:${id}`, kind: "terminating", severity: ends.getTime() > now ? "warning" : "blocker", pod: id, title: `${id} · Terminating for ${mins} min`, detail: `${(p.metadata.finalizers || []).length ? `finalizer ${p.metadata.finalizers.join(", ")} not removed · ` : ""}grace period ${grace} s${ends.getTime() > now ? ` (ends ${ends.toISOString().slice(11, 16)})` : " (over)"}`, recommendation: (p.metadata.finalizers || []).length ? "Its finalizer's owner (an operator) must finish its cleanup. If that owner is gone, an administrator can force-delete the pod." : "Wait for the grace period; if it stays, an administrator can force-delete it.", fix: { mode: "guided", steps: [`oc get pod ${p.metadata.name} -n ${p.metadata.namespace} -o jsonpath='{.metadata.finalizers}'`] }, alt: { mode: "admin", label: "Force delete…", op: { op: "force-delete-pod", namespace: p.metadata.namespace, name: p.metadata.name } } });
      continue;
    }
    if (labels["kubevirt.io"] === "virt-launcher") {
      const vm = labels["vm.kubevirt.io/name"] || labels["kubevirt.io/domain"] || p.metadata.name.replace(/^virt-launcher-/, "").replace(/-[a-z0-9]{5}$/, "");
      add({ id: `vm:${p.metadata.namespace}/${vm}`, kind: "vm", severity: "blocker", pod: id, title: `VM ${p.metadata.namespace}/${vm} cannot be evicted`, detail: "KubeVirt protects it (live migration not possible, or eviction strategy LiveMigrate)", recommendation: "Stop it for the rollout and start it when the node is back (planned downtime), or fix why it cannot migrate", fix: { mode: "window", label: `Stop ${vm} for the rollout`, op: { op: "vm-stop", namespace: p.metadata.namespace, name: vm }, restore: "started again when the rollout ends" } });
      continue;
    }
    const pdb = pdbs.find((b) => b.metadata?.namespace === p.metadata.namespace && matchLabels(b.spec?.selector, labels));
    if (pdb && (pdb.status?.disruptionsAllowed ?? 1) === 0) {
      const dep = ownerDeployment(p, data);
      const reps = dep?.spec?.replicas ?? 1;
      add({ id: `pdb:${pdb.metadata.namespace}/${pdb.metadata.name}`, kind: "pdb", severity: "blocker", pod: id, title: `${id} · PDB ${pdb.metadata.name} allows 0 disruptions`, detail: `${pdb.spec?.minAvailable != null ? `minAvailable ${pdb.spec.minAvailable}` : `maxUnavailable ${pdb.spec?.maxUnavailable}`} with ${pdb.status?.currentHealthy ?? "?"} healthy pod(s)`, recommendation: dep ? `Run one more replica of ${dep.metadata.name} for the rollout so one can be evicted` : "Relax the budget for the rollout (maxUnavailable: 1), restored after", fix: dep ? { mode: "window", label: `Scale ${dep.metadata.name} to ${reps + 1} for the rollout`, op: { op: "scale", kind: "Deployment", namespace: dep.metadata.namespace, name: dep.metadata.name, replicas: reps + 1, restoreTo: reps }, restore: `back to ${reps} when the rollout ends` } : { mode: "window", label: "Relax PDB to maxUnavailable 1", op: { op: "patch-pdb", namespace: pdb.metadata.namespace, name: pdb.metadata.name, spec: { minAvailable: null, maxUnavailable: 1 }, previous: { minAvailable: pdb.spec?.minAvailable ?? null, maxUnavailable: pdb.spec?.maxUnavailable ?? null } }, restore: "budget restored when the rollout ends" }, alt: dep ? { mode: "window", label: "Relax PDB instead", op: { op: "patch-pdb", namespace: pdb.metadata.namespace, name: pdb.metadata.name, spec: { minAvailable: null, maxUnavailable: 1 }, previous: { minAvailable: pdb.spec?.minAvailable ?? null, maxUnavailable: pdb.spec?.maxUnavailable ?? null } } } : null });
    }
  }
  // A full quota refuses the replacement of an evicted pod; its PDB then never recovers.
  for (const q of fullQuotas(quotas, namespaces).filter((x) => x.full)) {
    const to = raised(q.resource, q.hard);
    add({ id: `quota:${q.namespace}/${q.name}/${q.resource}`, kind: "quota", severity: "blocker", title: `${q.namespace} · ResourceQuota ${q.name} is full (${q.resource} ${q.used}/${q.hard})`, detail: "the replacement of an evicted pod is refused, so its budget never recovers and the drain waits", recommendation: `Raise ${q.resource} to ${to} for the rollout; it is restored when the rollout ends`, fix: { mode: "window", label: `Raise ${q.resource} to ${to} for the rollout`, op: { op: "raise-quota", namespace: q.namespace, name: q.name, resource: q.resource, value: to, restoreTo: q.hard }, restore: `back to ${q.hard} when the rollout ends` } });
  }
  // Evicted pods that cannot be scheduled anywhere.
  const stuckPending = pendingUnschedulable.filter((p) => /Insufficient|didn't match|untolerated/i.test((p.status?.conditions || []).find((c) => c.type === "PodScheduled")?.message || "")).slice(0, 5);
  if (stuckPending.length && ["draining", "drained"].includes(nd.phase)) {
    add({ id: `capacity:${nd.name}`, kind: "capacity", severity: "warning", title: `${stuckPending.length} pod(s) Pending — no room on the other nodes`, detail: stuckPending.map((p) => `${p.metadata.namespace}/${p.metadata.name}: ${((p.status?.conditions || []).find((c) => c.type === "PodScheduled")?.message || "").slice(0, 90)}`).join(" · "), recommendation: "Free capacity (scale down non-critical workloads, add a node) or wait until this node is back", fix: { mode: "guided", steps: ["oc get pods -A --field-selector=status.phase=Pending", "oc adm top nodes"] } });
  }
  // Drained but not rebooting: a volume may still be attached.
  const attached = vas.filter((v) => v.spec?.nodeName === nd.name && v.status?.attached);
  if (nd.phase === "drained" && attached.length) {
    add({ id: `volume:${nd.name}`, kind: "volume", severity: "warning", title: `${attached.length} volume(s) still attached to ${nd.name}`, detail: attached.slice(0, 4).map((v) => v.spec?.source?.persistentVolumeName || v.metadata.name).join(", "), recommendation: "A ReadWriteOnce volume must detach before its pod starts elsewhere. Check the CSI driver; detach the stale VolumeAttachment only if no pod uses it.", fix: { mode: "guided", steps: attached.slice(0, 4).map((v) => `oc describe volumeattachment ${v.metadata.name}`) } });
  }
  if (!out.length && ["draining", "drained"].includes(nd.phase)) {
    add({ id: `evict:${nd.name}`, kind: "eviction", severity: "warning", title: `${nd.name} drain slower than usual`, detail: `${nd.pods.blocking} pod(s) still on the node; no blocking reason found yet`, recommendation: "Usually pods with a long shutdown. Checked again every minute.", fix: { mode: "guided", steps: [`oc get pods -A --field-selector=spec.nodeName=${nd.name}`] } });
  }
  return out;
}

/** What started a rollout. */
export function triggerOf(pool, data) {
  const { mcs = [], kubeletconfigs = [], cv = null } = data;
  const progressing = cond(cv, "Progressing")?.status === "True";
  const desired = cv?.status?.desired?.version, hist = cv?.status?.history?.[0];
  if (progressing && hist?.state === "Partial") return { kind: "upgrade", name: `OpenShift ${desired}`, detail: `cluster upgrade to ${desired}` };
  const since = Date.parse(pool.updatingSince || 0) || Date.now();
  const recent = (o) => Math.max(Date.parse(o.metadata?.creationTimestamp || 0), ...(o.metadata?.managedFields || []).map((f) => Date.parse(f.time || 0)));
  const kc = kubeletconfigs.filter((k) => Math.abs(recent(k) - since) < 60 * MIN && (!k.spec?.machineConfigPoolSelector || matchLabels(k.spec.machineConfigPoolSelector, { [`pools.operator.machineconfiguration.openshift.io/${pool.name}`]: "" }) || true)).sort((a, b) => recent(b) - recent(a))[0];
  if (kc) {
    const by = (kc.metadata?.managedFields || []).slice().sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0))[0];
    const spec = kc.spec?.kubeletConfig || {};
    return { kind: "KubeletConfig", name: kc.metadata.name, detail: Object.entries(spec).slice(0, 3).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(", "), changedVia: by?.manager || null, at: by?.time || kc.metadata.creationTimestamp };
  }
  const mc = mcs.filter((m) => !/^rendered-/.test(m.metadata.name) && (pool.sources || []).includes(m.metadata.name) && Math.abs(recent(m) - since) < 60 * MIN).sort((a, b) => recent(b) - recent(a))[0];
  if (mc) {
    const by = (mc.metadata?.managedFields || []).slice().sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0))[0];
    return { kind: "MachineConfig", name: mc.metadata.name, detail: mc.metadata?.annotations?.["machineconfiguration.openshift.io/generated-by-controller-version"] ? "generated by the platform (pull secret, CA or another operator change)" : "", changedVia: by?.manager || null, at: by?.time || mc.metadata.creationTimestamp };
  }
  return { kind: "rendered config", name: pool.target, detail: "platform-managed change (pull secret, CA bundle or an operator)" };
}

/* ───────────────────────────── records ───────────────────────────── */

const K = { index: "rollouts:index", rec: (id) => `rollout:${id}`, seq: "rollouts:seq" };
async function nextId() { const n = Number((await kvGet(K.seq)) || 0) + 1; await kvSet(K.seq, n); return `ROL-${new Date().getUTCFullYear()}-${String(n).padStart(4, "0")}`; }
export async function getRollout(id) { return /^ROL-\d{4}-\d{4,}$/.test(String(id)) ? kvGet(K.rec(id)) : null; }
export async function listRollouts({ cluster } = {}) { return ((await kvGet(K.index)) || []).filter((r) => !cluster || r.cluster === cluster); }
export async function saveRollout(r) {
  r.updatedAt = new Date().toISOString();
  await kvSet(K.rec(r.id), r);
  const pool = r.view?.pools?.find((p) => p.name === r.pool) || {};
  const stuckNode = (pool.nodes || []).find((n) => n.stuck);
  const row = { id: r.id, cluster: r.cluster, pool: r.pool, status: r.status, trigger: r.trigger, updated: pool.updated ?? 0, machines: pool.machines ?? 0, stuckNode: stuckNode?.name || null, stuckMin: stuckNode?.since || null, startedAt: r.startedAt, updatedAt: r.updatedAt, upgradeId: r.upgradeId || null, incident: r.incident || null };
  await kvSet(K.index, [row, ...((await kvGet(K.index)) || []).filter((x) => x.id !== r.id)].slice(0, 300));
  return r;
}
const hist = (r, text, by = "watcher") => { r.history = [...(r.history || []), { at: new Date().toISOString(), by, text }].slice(-200); };

/**
 * One tick for a cluster: open a record when a pool starts updating, update
 * it, close it when the pool is done (undoing its temporary changes).
 * deps = { k, runOp, restoreOp, upgradeId }.
 */
export async function tick({ cluster, k, runOp, restoreOp, upgradeId = null, now = Date.now() }) {
  const data = await collectRolloutData(k);
  const open = (await listRollouts({ cluster })).filter((r) => !["done", "cancelled"].includes(r.status));
  const out = [];
  const peek = buildView(data, { now });
  for (const pv of peek.pools) {
    const rolling = pv.target && pv.current && pv.target !== pv.current || pv.updating || pv.nodes.some((n) => ["draining", "drained", "rebooting", "degraded"].includes(n.phase));
    let row = open.find((r) => r.pool === pv.name);
    if (!row && !rolling) continue;
    let r = row ? await getRollout(row.id) : null;
    if (!r) {
      r = { id: await nextId(), cluster, pool: pv.name, fromConfig: pv.current, toConfig: pv.target, trigger: triggerOf(pv, data), status: "running", startedAt: pv.updatingSince || new Date(now).toISOString(), memory: {}, windowChanges: [], history: [], upgradeId };
      hist(r, `${r.trigger.kind} ${r.trigger.name}${r.trigger.detail ? ` (${r.trigger.detail})` : ""} — pool ${pv.name} started rolling its nodes`);
    }
    if (upgradeId && !r.upgradeId) r.upgradeId = upgradeId;
    const view = buildView(data, { now, memory: r.memory });
    r.memory = view.memory;
    const pool = view.pools.find((p) => p.name === r.pool);
    const before = r.view?.pools?.find((p) => p.name === r.pool);
    for (const n of pool?.nodes || []) {
      const was = before?.nodes?.find((x) => x.name === n.name);
      if (was && was.phase !== n.phase) hist(r, `${n.name}: ${was.phase} → ${n.phase}`);
      if (n.stuck && !was?.stuck) hist(r, `${n.name} over the usual time (${pool.usualMin} min per node) — ${n.reasons.map((x) => x.kind).join(", ")}`);
    }
    r.view = { ...view, pools: view.pools.filter((p) => p.name === r.pool) };
    delete r.view.memory;
    const finished = pool && pool.updated === pool.machines && pool.target === pool.current && !pool.updating && pool.nodes.every((n) => n.phase === "done");
    if (finished) {
      for (const w of r.windowChanges || []) {
        if (!w.restore || w.restoredAt || !w.appliedAt) continue;
        try { hist(r, `Restored: ${await runOp(w.restore, { k, by: "system" })}`); w.restoredAt = new Date(now).toISOString(); }
        catch (e) { hist(r, `Restore failed: ${e.message}`); }
      }
      r.status = "done"; r.doneAt = new Date(now).toISOString();
      hist(r, `Pool ${r.pool} done: ${pool.machines}/${pool.machines} nodes on ${pool.target}`);
    } else if (r.status !== "held") {
      r.status = pool?.nodes.some((n) => n.stuck) ? "stuck" : pool?.paused ? "held" : "running";
    }
    out.push(await saveRollout(r));
  }
  return out;
}

/** Hold: pause the pool — the node in progress finishes, no further reboots. */
export async function hold(id, { k, runOp, by, reason = "" }) {
  const r = await getRollout(id);
  if (!r) throw Object.assign(new Error("Rollout not found"), { status: 404 });
  await runOp({ op: "pause-pool", name: r.pool }, { k, by });
  r.status = "held"; r.held = { by, at: new Date().toISOString(), reason: String(reason || "").slice(0, 300) };
  hist(r, `Held by ${by}${reason ? `: ${reason}` : ""} — pool ${r.pool} paused`, by);
  return saveRollout(r);
}
export async function resume(id, { k, runOp, by }) {
  const r = await getRollout(id);
  if (!r) throw Object.assign(new Error("Rollout not found"), { status: 404 });
  await runOp({ op: "unpause-pool", name: r.pool }, { k, by });
  r.status = "running"; r.held = null;
  hist(r, `Resumed by ${by} — pool ${r.pool} unpaused`, by);
  return saveRollout(r);
}

/** Fix one stuck reason (dry run first). Window fixes are undone when the pool is done. */
export async function fixReason(id, reasonId, { k, runOp, restoreOp, dryRun = true, by, useAlt = false, isAdmin = false }) {
  const r = await getRollout(id);
  if (!r) throw Object.assign(new Error("Rollout not found"), { status: 404 });
  const reason = (r.view?.pools || []).flatMap((p) => p.nodes).flatMap((n) => n.reasons || []).find((x) => x.id === reasonId);
  if (!reason) throw Object.assign(new Error("That reason is no longer current — the node may have moved on"), { status: 409 });
  const f = useAlt ? reason.alt : reason.fix;
  if (!f?.op) throw new Error("No automatic fix for this reason");
  if (f.mode === "admin" && !isAdmin) throw Object.assign(new Error("Only an administrator can do this"), { status: 403 });
  const output = await runOp(f.op, { k, dryRun, by });
  if (dryRun) return { dryRun: true, output };
  r.windowChanges = [...(r.windowChanges || []), { reasonId, op: f.op, appliedAt: new Date().toISOString(), by, restore: restoreOp(f.op) }];
  hist(r, `${by}: ${output}`, by);
  return saveRollout(r);
}

/** The incident a long-stuck rollout raises: one, linked. */
export function incidentDetection(r) {
  const pool = r.view?.pools?.find((p) => p.name === r.pool);
  const n = pool?.nodes.find((x) => x.stuck);
  if (!n) return null;
  return {
    signature: `rolloutStuck:node:${n.name}`, title: `Node rollout stuck — ${n.name} (${r.id}, ${r.trigger?.kind} ${r.trigger?.name})`,
    severity: "SEV-2", rule: "nodeRolloutStuck", signal: "NodeRolloutStuck", kind: "node", node: n.name, target: n.name,
    source: "node-rollout", rolloutId: r.id,
    evidence: (n.reasons || []).map((x) => `${x.title}: ${x.detail}`).slice(0, 8),
    affected: (n.reasons || []).filter((x) => x.pod).map((x) => ({ namespace: x.pod.split("/")[0], pod: x.pod.split("/")[1], node: n.name, signal: x.kind })),
  };
}

export const _isSystemNs = (ns) => SYSTEM_NS.test(ns || "");
