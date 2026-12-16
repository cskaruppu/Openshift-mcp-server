// The upgrade record after readiness: fix blockers, start the upgrade, follow
// it, check the cluster against its state before, and undo the temporary
// changes made for the window.
//
// One record (UPG-…) carries every stage. Stages:
//   readiness → fix → change → window → upgrade → monitor → validate → done
//
// Cluster access is passed in as k = { get, post, patch, put, del } so the
// logic can be tested without a cluster.

import * as STORE from "./upgrade-assessment-store.js";
import { verdictFrom } from "./upgrade-blockers.js";

const items = (r) => (Array.isArray(r) ? r : r?.items || []);
const cond = (o, t) => (o?.status?.conditions || []).find((c) => c.type === t) || null;
const nowIso = () => new Date().toISOString();
const DRY = (path) => `${path}${path.includes("?") ? "&" : "?"}dryRun=All`;
const BOOTSTRAP = /^system:(serviceaccount:openshift-machine-config-operator:node-bootstrapper|node:[\w.-]+)$/;
const SYSTEM_NS = /^(openshift(-.*)?|kube-.*|default|openshift-mcp|hypershift|open-cluster-management.*|multicluster-engine)$/;

/* ───────────────────────────── stages ───────────────────────────── */

export const STAGES = ["readiness", "fix", "change", "window", "upgrade", "monitor", "validate"];

/** Where the record stands. */
export function stageOf(rec) {
  if (rec.validation?.done) return "done";
  if (rec.execution?.completedAt) return "validate";
  if (rec.execution?.startedAt) return ["canary", "go-no-go", "workers"].includes(rec.execution.phase) || rec.execution.progress?.phase === "monitor" ? "monitor" : "upgrade";
  const its = rec.items || [];
  const open = its.filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open").length;
  const accepted = !!rec.change?.riskAccepted;
  if (open && !accepted) return "fix";
  if (!rec.change?.number || rec.change.status === "rejected") return "change";
  if (rec.change.status === "pending") return "change";
  return "window";
}

/* ───────────────────────────── fixes ───────────────────────────── */

/** Run one op. dryRun asks the API server to validate without applying. */
export async function runOp(op, { k, dryRun = false, by = "operator" }) {
  switch (op.op) {
    case "approve-csr": {
      const out = [];
      for (const name of op.names || []) {
        const csr = await k.get(`/apis/certificates.k8s.io/v1/certificatesigningrequests/${name}`);
        if (!BOOTSTRAP.test(csr.spec?.username || "")) throw new Error(`${name} was requested by ${csr.spec?.username} — not a node or the node bootstrapper; not approved`);
        if ((csr.status?.conditions || []).some((c) => c.type === "Approved")) { out.push(`${name}: already approved`); continue; }
        if (dryRun) { out.push(`${name}: requester ${csr.spec.username} ✓`); continue; }
        const body = { ...csr, status: { ...(csr.status || {}), conditions: [...(csr.status?.conditions || []), { type: "Approved", status: "True", reason: "TCSAgenticAIUpgrade", message: `Approved by ${by} before the upgrade`, lastUpdateTime: nowIso() }] } };
        await k.put(`/apis/certificates.k8s.io/v1/certificatesigningrequests/${name}/approval`, body);
        out.push(`${name}: approved`);
      }
      return out.join("\n");
    }
    case "unpause-mcp": {
      const p = `/apis/machineconfiguration.openshift.io/v1/machineconfigpools/${op.name}`;
      await k.patch(dryRun ? DRY(p) : p, { spec: { paused: false } }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}node pool ${op.name} unpaused`;
    }
    case "restart-deployments": {
      const deps = items(await k.get(`/apis/apps/v1/namespaces/${op.namespace}/deployments`));
      if (!deps.length) throw new Error(`No deployments in ${op.namespace}`);
      for (const d of deps) {
        const p = `/apis/apps/v1/namespaces/${op.namespace}/deployments/${d.metadata.name}`;
        await k.patch(dryRun ? DRY(p) : p, { spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": nowIso() } } } } }, "application/merge-patch+json");
      }
      return `${dryRun ? "[dry run] " : ""}restarted ${deps.map((d) => d.metadata.name).join(", ")}`;
    }
    case "scale": {
      if (op.kind !== "Deployment") throw new Error("Only Deployments are scaled automatically");
      const p = `/apis/apps/v1/namespaces/${op.namespace}/deployments/${op.name}`;
      const cur = await k.get(p);
      await k.patch(dryRun ? DRY(p) : p, { spec: { replicas: op.replicas } }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}${op.namespace}/${op.name}: ${cur.spec?.replicas ?? 1} → ${op.replicas} replicas`;
    }
    case "approve-installplan": {
      const p = `/apis/operators.coreos.com/v1alpha1/namespaces/${op.namespace}/installplans/${op.name}`;
      await k.patch(dryRun ? DRY(p) : p, { spec: { approved: true } }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}InstallPlan ${op.namespace}/${op.name} approved`;
    }
    case "cancel-migration": {
      const p = `/apis/kubevirt.io/v1/namespaces/${op.namespace}/virtualmachineinstancemigrations/${op.name}`;
      if (dryRun) { await k.get(p); return `[dry run] migration ${op.name} exists and can be cancelled`; }
      await k.del(p);
      return `migration ${op.name} cancelled`;
    }
    case "vm-stop": case "vm-start": {
      const p = `/apis/kubevirt.io/v1/namespaces/${op.namespace}/virtualmachines/${op.name}`;
      if (dryRun) { const vm = await k.get(p); return `[dry run] VM ${op.name} found (${vm.status?.printableStatus || "status unknown"}); it will be ${op.op === "vm-stop" ? "stopped when the upgrade starts" : "started"}`; }
      await k.put(`/apis/subresources.kubevirt.io/v1/namespaces/${op.namespace}/virtualmachines/${op.name}/${op.op === "vm-stop" ? "stop" : "start"}`, {});
      return `VM ${op.name} ${op.op === "vm-stop" ? "stopped" : "started"}`;
    }
    case "raise-quota": {
      const p = `/api/v1/namespaces/${op.namespace}/resourcequotas/${op.name}`;
      const q = await k.get(p);
      const before = q.spec?.hard?.[op.resource];
      await k.patch(dryRun ? DRY(p) : p, { spec: { hard: { [op.resource]: String(op.value) } } }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}ResourceQuota ${op.namespace}/${op.name}: ${op.resource} ${before ?? "—"} → ${op.value}`;
    }
    case "patch-pdb": {
      const p = `/apis/policy/v1/namespaces/${op.namespace}/poddisruptionbudgets/${op.name}`;
      const spec = op.spec || { minAvailable: null, maxUnavailable: op.maxUnavailable ?? 1 };
      await k.patch(dryRun ? DRY(p) : p, { spec }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}PDB ${op.namespace}/${op.name}: ${JSON.stringify(spec)}`;
    }
    case "force-delete-pod": {
      const p = `/api/v1/namespaces/${op.namespace}/pods/${op.name}`;
      if (dryRun) { await k.get(p); return `[dry run] pod ${op.namespace}/${op.name} would be deleted with grace period 0`; }
      await k.patch(p, { metadata: { finalizers: null } }, "application/merge-patch+json").catch(() => {});
      await k.del(`${p}?gracePeriodSeconds=0`);
      return `pod ${op.namespace}/${op.name} force-deleted`;
    }
    case "pause-pool": case "unpause-pool": {
      const p = `/apis/machineconfiguration.openshift.io/v1/machineconfigpools/${op.name}`;
      await k.patch(dryRun ? DRY(p) : p, { spec: { paused: op.op === "pause-pool" } }, "application/merge-patch+json");
      return `${dryRun ? "[dry run] " : ""}node pool ${op.name} ${op.op === "pause-pool" ? "paused" : "unpaused"}`;
    }
    case "canary-pool": {
      // Red Hat's canary rollout: a custom pool that takes the worker configs, holding one node.
      if (dryRun) { await k.get(`/api/v1/nodes/${op.node}`); return `[dry run] node ${op.node} would form pool ${op.pool}`; }
      await k.post("/apis/machineconfiguration.openshift.io/v1/machineconfigpools", {
        apiVersion: "machineconfiguration.openshift.io/v1", kind: "MachineConfigPool",
        metadata: { name: op.pool, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" } },
        spec: {
          machineConfigSelector: { matchExpressions: [{ key: "machineconfiguration.openshift.io/role", operator: "In", values: ["worker", op.pool] }] },
          nodeSelector: { matchLabels: { [`node-role.kubernetes.io/${op.pool}`]: "" } },
          maxUnavailable: 1,
        },
      }).catch((e) => { if (!/409|AlreadyExists/i.test(e.message)) throw e; });
      await k.patch(`/api/v1/nodes/${op.node}`, { metadata: { labels: { [`node-role.kubernetes.io/${op.pool}`]: "" } } }, "application/merge-patch+json");
      return `node ${op.node} moved to canary pool ${op.pool}`;
    }
    case "remove-canary-pool": {
      if (dryRun) return `[dry run] canary pool ${op.pool} would be removed`;
      await k.patch(`/api/v1/nodes/${op.node}`, { metadata: { labels: { [`node-role.kubernetes.io/${op.pool}`]: null } } }, "application/merge-patch+json").catch(() => {});
      await k.del(`/apis/machineconfiguration.openshift.io/v1/machineconfigpools/${op.pool}`).catch(() => {});
      return `canary pool ${op.pool} removed; ${op.node} is back in the worker pool`;
    }
    default: throw new Error(`Unknown fix ${op.op}`);
  }
}

/** The inverse of a window change, run after the post-upgrade check. */
export function restoreOp(op) {
  if (op.op === "scale") return { ...op, replicas: op.restoreTo };
  if (op.op === "vm-stop") return { ...op, op: "vm-start" };
  if (op.op === "raise-quota" && op.restoreTo != null) return { ...op, value: op.restoreTo };
  if (op.op === "patch-pdb" && op.previous) return { ...op, spec: op.previous };
  return null;
}

/**
 * Fix one item. dryRun validates. A real run of a window fix records the
 * temporary change so it is undone after the post-upgrade check; a VM stop is
 * scheduled for the start of the upgrade instead of now.
 */
export async function fixItem(id, itemId, { k, dryRun = false, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Upgrade not found"), { status: 404 });
  const it = (rec.items || []).find((x) => x.id === itemId);
  if (!it) throw Object.assign(new Error("Item not found"), { status: 404 });
  if (!["auto", "window"].includes(it.fix?.mode)) throw new Error("This item has no fix the product can apply");
  if (it.status !== "open") throw new Error(`Item is ${it.status}`);
  const output = [];
  const deferred = it.fix.ops.filter((o) => o.when === "upgrade-start");
  for (const op of it.fix.ops) output.push(await runOp(op, { k, dryRun: dryRun || op.when === "upgrade-start", by }));
  if (dryRun) return { dryRun: true, output: output.join("\n") };
  const at = nowIso();
  const windowChanges = [...(rec.windowChanges || [])];
  if (it.fix.mode === "window") for (const op of it.fix.ops) windowChanges.push({ itemId, op, appliedAt: op.when === "upgrade-start" ? null : at, by, restore: restoreOp(op) });
  const itemsNext = rec.items.map((x) => (x.id === itemId ? { ...x, status: deferred.length ? "scheduled" : "fixed", ...(deferred.length ? { scheduled: { by, at, note: "runs when the upgrade starts" } } : { fixed: { by, at, output: output.join("\n") } }) } : x));
  const v = verdictFrom(itemsNext, rec);
  return store.updateAssessment(id, { items: itemsNext, windowChanges, ...v, history: [...(rec.history || []), { at, by, kind: "fix", text: `${it.title} — ${it.fix.label}` }] });
}

/** Accept a planned impact (or, for an administrator, a blocker) with a reason. */
export async function acceptItem(id, itemId, { by, reason = "", isAdmin = false, store = STORE }) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Upgrade not found"), { status: 404 });
  const it = (rec.items || []).find((x) => x.id === itemId);
  if (!it) throw Object.assign(new Error("Item not found"), { status: 404 });
  const why = String(reason || "").trim();
  if (["blocker", "drain"].includes(it.severity)) {
    if (!isAdmin) throw Object.assign(new Error("Only an administrator can accept a blocker"), { status: 403 });
    if (why.length < 15) throw new Error("Give a reason of at least 15 characters");
  }
  const at = nowIso();
  const itemsNext = rec.items.map((x) => (x.id === itemId ? { ...x, status: "accepted", accepted: { by, at, reason: why || "Planned in the window" } } : x));
  return store.updateAssessment(id, { items: itemsNext, ...verdictFrom(itemsNext, rec), history: [...(rec.history || []), { at, by, kind: "accept", text: `${it.title}${why ? ` — ${why}` : ""}` }] });
}

/* ───────────────────────────── snapshot ───────────────────────────── */

/** The cluster's state, to compare before and after. */
export async function snapshot(k, { probe = null } = {}) {
  const safe = (p) => k.get(p).then(items).catch(() => []);
  const [cos, deps, sts, vmis, nodes, routes] = await Promise.all([
    safe("/apis/config.openshift.io/v1/clusteroperators"), safe("/apis/apps/v1/deployments"), safe("/apis/apps/v1/statefulsets"),
    safe("/apis/kubevirt.io/v1/virtualmachineinstances"), safe("/api/v1/nodes"), safe("/apis/route.openshift.io/v1/routes"),
  ]);
  const app = (w) => !SYSTEM_NS.test(w.metadata?.namespace || "");
  const appsAll = [...deps, ...sts].filter(app);
  const ready = appsAll.filter((w) => (w.status?.readyReplicas ?? 0) >= (w.spec?.replicas ?? 1));
  const healthyOps = cos.filter((o) => cond(o, "Available")?.status === "True" && cond(o, "Degraded")?.status !== "True");
  const out = {
    at: nowIso(),
    operators: { healthy: healthyOps.length, total: cos.length },
    apps: { ready: ready.length, total: appsAll.length, notReady: appsAll.filter((w) => !ready.includes(w)).map((w) => `${w.metadata.namespace}/${w.metadata.name}`).slice(0, 20) },
    vms: { running: vmis.filter((v) => v.status?.phase === "Running").length, total: vmis.length },
    nodes: { ready: nodes.filter((n) => cond(n, "Ready")?.status === "True").length, total: nodes.length },
    routes: null,
  };
  if (probe) {
    const hosts = routes.filter(app).map((r) => ({ host: r.spec?.host, tls: !!r.spec?.tls })).filter((r) => r.host).slice(0, 20);
    const res = await Promise.all(hosts.map((h) => probe(h).catch(() => ({ ok: false }))));
    out.routes = { answering: res.filter((r) => r.ok).length, total: hosts.length, failing: hosts.filter((_, i) => !res[i].ok).map((h) => h.host).slice(0, 10) };
  }
  return out;
}

/* ───────────────────────────── upgrade ───────────────────────────── */

const minor = (v) => String(v || "").split(".").slice(0, 2).join(".");
export const CANARY_POOL = "worker-canary";
const isWorkerPool = (name) => name !== "master" && name !== CANARY_POOL;

/** etcd backup: found on the cluster, or confirmed by a person. Required to start unless turned off or the risk was accepted. */
export function backupOk(rec) {
  if (process.env.UPGRADE_REQUIRE_ETCD_BACKUP === "false") return true;
  return !!(rec.backup || rec.backupDetected || rec.change?.riskAccepted);
}

/** A person confirms where the etcd backup is. */
export async function confirmBackup(id, { path, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Upgrade not found"), { status: 404 });
  const p = String(path || "").trim();
  if (p.length < 5) throw new Error("Give the backup location (file path or object-store URL)");
  const at = nowIso();
  const itemsNext = (rec.items || []).map((x) => (x.id === "etcd:backup" ? { ...x, status: "fixed", fixed: { by, at, output: `Backup confirmed: ${p}` } } : x));
  return store.updateAssessment(id, { backup: { path: p.slice(0, 500), by, at }, items: itemsNext, ...verdictFrom(itemsNext, rec), history: [...(rec.history || []), { at, by, kind: "backup", text: `etcd backup confirmed: ${p}` }] });
}

/** The canary: a worker with the fewest pods and no single-replica app on it. */
export function pickCanary(data, rec) {
  const workers = items(data.nodes).filter((n) => "node-role.kubernetes.io/worker" in (n.metadata?.labels || {}) && !("node-role.kubernetes.io/master" in (n.metadata?.labels || {})) && cond(n, "Ready")?.status === "True");
  if (workers.length < 3) return null; // a canary only makes sense with a few workers
  const single = new Set((rec.apps?.outages || []).filter((a) => a.problem === "single-replica").map((a) => a.node).filter(Boolean));
  const podsOn = (n) => items(data.pods).filter((p) => p.spec?.nodeName === n.metadata.name && !(p.metadata?.ownerReferences || []).some((o) => o.kind === "DaemonSet")).length;
  const ranked = workers.filter((n) => !single.has(n.metadata.name)).sort((a, b) => podsOn(a) - podsOn(b));
  const n = ranked[0] || null;
  return n ? { node: n.metadata.name, pods: podsOn(n) } : null;
}

/**
 * Start the upgrade. Needs an approved change (or a locally saved one when
 * ServiceNow is not connected), no open blocker unless the risk was accepted,
 * and an etcd backup. Worker pools are paused first so the control plane and
 * operators update before any worker reboots; one worker forms a canary pool.
 */
export async function startUpgrade(id, { k, by, force = false, store = STORE, probe = null, canary = true }) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Upgrade not found"), { status: 404 });
  if (rec.status !== "current") throw new Error("This record was superseded by a newer check — open the latest one");
  if (rec.execution?.startedAt) return rec;
  const ch = rec.change || {};
  if (!(ch.status === "approved" || ch.status === "local")) throw Object.assign(new Error(ch.number ? `Change ${ch.number} is ${ch.state || ch.status} — it must be approved first` : "Raise the change first"), { status: 409, code: "change_not_approved" });
  const open = (rec.items || []).filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open");
  if (open.length && !ch.riskAccepted) throw Object.assign(new Error(`${open.length} blocker(s) are still open`), { status: 409, code: "blockers_open" });
  if (!backupOk(rec)) throw Object.assign(new Error("Confirm an etcd backup first (or accept the risk on the change)"), { status: 409, code: "backup_missing" });
  const cv = await k.get("/apis/config.openshift.io/v1/clusterversions/version");
  const current = cv.status?.desired?.version;
  if (current === rec.targetVersion) throw new Error(`The cluster is already on ${rec.targetVersion}`);
  const steps = [];
  // Channel: a minor upgrade needs a channel for the target minor.
  const channel = cv.spec?.channel || "";
  const kind = (channel.match(/^(stable|fast|eus|candidate)-/) || [])[1] || "stable";
  let cvNow = cv;
  if (minor(current) !== minor(rec.targetVersion) && !channel.endsWith(minor(rec.targetVersion))) {
    const want = `${kind}-${minor(rec.targetVersion)}`;
    await k.patch("/apis/config.openshift.io/v1/clusterversions/version", { spec: { channel: want } }, "application/merge-patch+json");
    steps.push(`Channel ${channel || "(none)"} → ${want}`);
    cvNow = await k.get("/apis/config.openshift.io/v1/clusterversions/version").catch(() => cv);
  }
  const avail = (cvNow.status?.availableUpdates || []).find((u) => u.version === rec.targetVersion);
  if (!avail && !force) throw Object.assign(new Error(`${rec.targetVersion} is not in the cluster's update graph yet (channel ${cvNow.spec?.channel || channel}) — wait for it, or choose a listed version`), { status: 409, code: "not_in_graph" });
  const baseline = await snapshot(k, { probe });
  const windowChanges = [...(rec.windowChanges || [])];
  // Pause worker pools: the control plane and operators go first.
  const mcps = items(await k.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools").catch(() => []));
  const paused = [];
  for (const m of mcps.filter((x) => isWorkerPool(x.metadata.name) && !x.spec?.paused)) {
    try { steps.push(await runOp({ op: "pause-pool", name: m.metadata.name }, { k, by })); paused.push(m.metadata.name); } catch (e) { steps.push(`pause ${m.metadata.name}: ${e.message}`); }
  }
  // Canary pool with one worker.
  let can = null;
  if (canary && process.env.UPGRADE_CANARY !== "false") {
    const data = { nodes: await k.get("/api/v1/nodes").catch(() => []), pods: await k.get("/api/v1/pods").catch(() => []) };
    can = pickCanary(data, rec);
    if (can) {
      try { steps.push(await runOp({ op: "canary-pool", pool: CANARY_POOL, node: can.node }, { k, by })); }
      catch (e) { steps.push(`canary: ${e.message} — continuing without a canary`); can = null; }
    }
  }
  // VM stops scheduled for the start of the upgrade.
  for (const w of windowChanges.filter((x) => x.op.when === "upgrade-start" && !x.appliedAt)) {
    try { steps.push(await runOp(w.op, { k, by })); w.appliedAt = nowIso(); } catch (e) { steps.push(`${w.op.op} ${w.op.name}: ${e.message}`); }
  }
  await k.patch("/apis/config.openshift.io/v1/clusterversions/version", { spec: { desiredUpdate: { version: rec.targetVersion, ...(avail?.image ? { image: avail.image } : {}) } } }, "application/merge-patch+json");
  steps.push(`Cluster version set to ${rec.targetVersion}`);
  const at = nowIso();
  return store.updateAssessment(id, {
    windowChanges, baseline,
    execution: { startedAt: at, by, from: current, channel: cvNow.spec?.channel || channel, steps, paused, canary: can, phase: "control-plane", progress: { phase: "upgrade", percent: 0, message: "Starting" } },
    locked: rec.locked || { by: "system", at, reason: "Upgrade in progress" },
    history: [...(rec.history || []), { at, by, kind: "upgrade", text: `Upgrade started ${current} → ${rec.targetVersion}${paused.length ? ` · worker pools paused` : ""}${can ? ` · canary ${can.node}` : ""}` }],
  });
}

/**
 * Follow the upgrade: operators, and every node of every pool through the
 * shared rollout watcher — with the reason and fix for any node that waits.
 */
export async function progressOf(k, rec, { now = Date.now(), memory = null } = {}) {
  const { collectRolloutData, buildView } = await import("./node-rollout.js");
  const [data, cos] = await Promise.all([
    collectRolloutData(k),
    k.get("/apis/config.openshift.io/v1/clusteroperators").then(items).catch(() => []),
  ]);
  const cv = data.cv || {};
  const target = rec.targetVersion;
  const h = cv.status?.history?.[0] || {};
  const opsDone = cos.filter((o) => (o.status?.versions || []).some((v) => v.name === "operator" && v.version === target)).length;
  const view = buildView(data, { now, memory: memory ?? rec.execution?.memory ?? {} });
  const pools = view.pools.map((p) => ({ ...p }));
  const cvDone = h.version === target && h.state === "Completed";
  const poolsDone = pools.every((p) => p.updated === p.machines && !p.updating && !p.paused);
  const failing = cond(cv, "Failing");
  // Legacy summary of stuck nodes (kept for older cards): one row per reason with a fix.
  const stuck = [];
  for (const p of pools) for (const n of p.nodes) for (const r of n.reasons || []) {
    stuck.push({ node: n.name, minutes: n.since, reason: r.id, kind: r.kind, title: r.title, pod: r.pod || null, pdb: r.kind === "pdb" ? r.id.replace(/^pdb:/, "") : null, fix: r.fix?.op || null });
  }
  const phase = cvDone && poolsDone ? "complete" : cvDone ? "monitor" : "upgrade";
  const percent = Math.round(((cos.length ? opsDone / cos.length : 0) * 70) + (pools.length ? (pools.reduce((a, p) => a + (p.machines ? p.updated / p.machines : 1), 0) / pools.length) * 30 : 0));
  return {
    at: new Date(now).toISOString(), phase, percent: phase === "complete" ? 100 : Math.min(99, percent),
    message: failing?.status === "True" ? `Failing: ${failing.message || failing.reason}` : cond(cv, "Progressing")?.message || h.state || "",
    failing: failing?.status === "True" ? (failing.message || failing.reason || "failing") : null,
    version: h.version || null, state: h.state || null,
    operators: { updated: opsDone, total: cos.length, degraded: cos.filter((o) => cond(o, "Degraded")?.status === "True").map((o) => o.metadata.name) },
    pools, stuck, memory: view.memory, cvDone, opsDone: cos.length > 0 && opsDone === cos.length,
  };
}

/** Canary go / no-go: the canary node back Ready on the target, its pods back, no new restarts. */
export async function canaryChecks(k, rec) {
  const node = rec.execution?.canary?.node;
  if (!node) return null;
  const [n, pods, vmis] = await Promise.all([
    k.get(`/api/v1/nodes/${node}`).catch(() => null),
    k.get("/api/v1/pods").then(items).catch(() => []),
    k.get("/apis/kubevirt.io/v1/virtualmachineinstances").then(items).catch(() => []),
  ]);
  const on = pods.filter((p) => p.spec?.nodeName === node && !(p.metadata?.ownerReferences || []).some((o) => o.kind === "DaemonSet") && !["Succeeded", "Failed"].includes(p.status?.phase));
  const readyPods = on.filter((p) => p.status?.phase === "Running" && (p.status?.containerStatuses || []).every((c) => c.ready));
  const since = Date.parse((n?.status?.conditions || []).find((c) => c.type === "Ready")?.lastTransitionTime || 0);
  const restarts = on.reduce((a, p) => a + (p.status?.containerStatuses || []).filter((c) => c.lastState?.terminated && Date.parse(c.lastState.terminated.finishedAt || 0) > since).length, 0);
  const ann = n?.metadata?.annotations || {};
  const vmOn = vmis.filter((v) => v.status?.nodeName === node);
  const rows = [
    { check: "Node Ready on the new config", ok: cond(n, "Ready")?.status === "True" && ann["machineconfiguration.openshift.io/state"] === "Done" && ann["machineconfiguration.openshift.io/currentConfig"] === ann["machineconfiguration.openshift.io/desiredConfig"], detail: cond(n, "Ready")?.lastTransitionTime || "" },
    { check: "Pods back and ready", ok: on.length === 0 || readyPods.length === on.length, detail: `${readyPods.length}/${on.length}` },
    { check: "Restarts since its reboot", ok: restarts === 0, detail: String(restarts) },
    { check: "VMs running on it", ok: vmOn.every((v) => v.status?.phase === "Running"), detail: `${vmOn.filter((v) => v.status?.phase === "Running").length}/${vmOn.length}` },
  ];
  return { node, at: nowIso(), rows, ok: rows.every((r) => r.ok) };
}

/**
 * Poll and store progress, and move the phases on:
 *   control-plane → canary → go / no-go (a person decides; a failed check holds) → workers → complete
 */
export async function refreshProgress(id, { k, store = STORE }) {
  const rec = await store.getAssessment(id);
  if (!rec?.execution?.startedAt || rec.execution.completedAt) return rec;
  const p = await progressOf(k, rec);
  const ex = { ...rec.execution, progress: { ...p, memory: undefined }, memory: p.memory };
  const hist = [...(rec.history || [])];
  const note = (text) => hist.push({ at: nowIso(), by: "system", kind: "upgrade", text });
  const master = p.pools.find((x) => x.name === "master");
  const masterDone = !master || (master.updated === master.machines && !master.updating);
  const canaryPool = p.pools.find((x) => x.name === CANARY_POOL);
  if (ex.phase === "control-plane" && masterDone && p.opsDone) {
    ex.phase = ex.canary && canaryPool ? "canary" : "workers";
    note(ex.phase === "canary" ? `Control plane and operators on ${rec.targetVersion} — canary ${ex.canary.node} updating` : "Control plane and operators done — unpausing worker pools");
    if (ex.phase === "workers" && !ex.held) for (const name of ex.paused || []) { try { await runOp({ op: "unpause-pool", name }, { k, by: "system" }); } catch (e) { note(`unpause ${name}: ${e.message}`); } }
  }
  if (ex.phase === "canary" && canaryPool && canaryPool.updated === canaryPool.machines && !canaryPool.updating) {
    const c = await canaryChecks(k, rec);
    ex.canaryResult = c;
    if (c?.ok) { ex.phase = "go-no-go"; note(`Canary ${c.node} healthy — waiting for a person to continue`); }
    else if (c) { ex.phase = "go-no-go"; ex.held = { by: "system", at: nowIso(), reason: `Canary check failed: ${c.rows.filter((r) => !r.ok).map((r) => r.check).join(", ")}` }; note(ex.held.reason + " — held"); }
  }
  if (ex.phase === "workers" && p.pools.filter((x) => isWorkerPool(x.name)).every((x) => x.updated === x.machines && !x.updating)) {
    if (ex.canary && !ex.canaryRemoved) {
      try { note(await runOp({ op: "remove-canary-pool", pool: CANARY_POOL, node: ex.canary.node }, { k, by: "system" })); ex.canaryRemoved = true; } catch (e) { note(`canary cleanup: ${e.message}`); }
    }
  }
  const allDone = p.cvDone && p.pools.every((x) => x.updated === x.machines && !x.updating && !x.paused) && (ex.phase === "workers" || !ex.canary);
  if (allDone) { ex.completedAt = p.at; ex.phase = "complete"; note(`Upgrade complete: ${rec.targetVersion} on every node`); }
  ex.progress.phase = allDone ? "complete" : ex.progress.phase;
  return store.updateAssessment(id, { execution: ex, history: hist.slice(-200) });
}

/** Go: the canary is healthy — unpause the worker pools. */
export async function goAfterCanary(id, { k, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  const ex = rec?.execution;
  if (!ex || ex.phase !== "go-no-go") throw Object.assign(new Error("Nothing waiting for a go / no-go"), { status: 409 });
  const steps = [];
  for (const name of ex.paused || []) steps.push(await runOp({ op: "unpause-pool", name }, { k, by }));
  const at = nowIso();
  return store.updateAssessment(id, { execution: { ...ex, phase: "workers", held: null, go: { by, at } }, history: [...(rec.history || []), { at, by, kind: "upgrade", text: `Go after canary by ${by} — ${steps.join("; ")}` }] });
}

/** Hold: pause the worker pools (the node in progress finishes). Resume: unpause them. */
export async function holdUpgrade(id, { k, by, reason = "", store = STORE }) {
  const rec = await store.getAssessment(id);
  const ex = rec?.execution;
  if (!ex?.startedAt || ex.completedAt) throw Object.assign(new Error("No upgrade running"), { status: 409 });
  const mcps = items(await k.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools").catch(() => []));
  const steps = [];
  for (const m of mcps.filter((x) => x.metadata.name !== "master" && !x.spec?.paused)) steps.push(await runOp({ op: "pause-pool", name: m.metadata.name }, { k, by }));
  const at = nowIso();
  return store.updateAssessment(id, { execution: { ...ex, held: { by, at, reason: String(reason || "").slice(0, 300), pools: mcps.filter((x) => x.metadata.name !== "master" && !x.spec?.paused).map((x) => x.metadata.name) } }, history: [...(rec.history || []), { at, by, kind: "upgrade", text: `Held by ${by}${reason ? `: ${reason}` : ""} — ${steps.join("; ") || "pools already paused"}` }] });
}
export async function resumeUpgrade(id, { k, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  const ex = rec?.execution;
  if (!ex?.held) throw Object.assign(new Error("Not held"), { status: 409 });
  const steps = [];
  const pools = ex.phase === "control-plane" ? [] : ex.phase === "canary" || ex.phase === "go-no-go" ? (ex.held.pools || []).filter((n) => n === CANARY_POOL) : [...new Set([...(ex.held.pools || []), ...(ex.paused || [])])];
  for (const name of pools) steps.push(await runOp({ op: "unpause-pool", name }, { k, by }));
  const at = nowIso();
  return store.updateAssessment(id, { execution: { ...ex, held: null }, history: [...(rec.history || []), { at, by, kind: "upgrade", text: `Resumed by ${by}${steps.length ? ` — ${steps.join("; ")}` : ""}` }] });
}

/** Fix a stuck-node reason during the upgrade (dry run first); window changes are undone after the check. */
export async function rolloutFix(id, reasonId, { k, by, dryRun = true, useAlt = false, isAdmin = false, store = STORE }) {
  const rec = await store.getAssessment(id);
  const reason = (rec?.execution?.progress?.pools || []).flatMap((p) => p.nodes || []).flatMap((n) => n.reasons || []).find((r) => r.id === reasonId);
  if (!reason) throw Object.assign(new Error("That reason is no longer current — refresh"), { status: 409 });
  const f = useAlt ? reason.alt : reason.fix;
  if (!f?.op) throw new Error("No automatic fix for this reason");
  if (f.mode === "admin" && !isAdmin) throw Object.assign(new Error("Only an administrator can do this"), { status: 403 });
  const output = await runOp(f.op, { k, by, dryRun });
  if (dryRun) return { dryRun: true, output };
  const at = nowIso();
  return store.updateAssessment(id, { windowChanges: [...(rec.windowChanges || []), { itemId: `rollout:${reasonId}`, op: f.op, appliedAt: at, by, restore: restoreOp(f.op) }], history: [...(rec.history || []), { at, by, kind: "fix", text: output }] });
}

/** Kept for older cards: scale for a PDB-stuck drain. */
export async function fixStuckDrain(id, pdb, { k, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  const s = rec?.execution?.progress?.stuck?.find((x) => x.pdb === pdb && x.fix);
  if (!s) throw new Error("No automatic fix for this drain");
  return rolloutFix(id, s.reason, { k, by, dryRun: false, store });
}

/**
 * Post-upgrade check: compare with the baseline, undo the window changes, and
 * report. The upgrade is "validated" when nothing got worse.
 */
export async function validate(id, { k, by, store = STORE, probe = null }) {
  const rec = await store.getAssessment(id);
  if (!rec?.execution?.completedAt) throw Object.assign(new Error("The upgrade has not completed yet"), { status: 409 });
  const after = await snapshot(k, { probe });
  const before = rec.baseline || null;
  const restored = [];
  for (const w of rec.windowChanges || []) {
    if (!w.restore || w.restoredAt || !w.appliedAt) continue;
    try { restored.push({ itemId: w.itemId, ok: true, text: await runOp(w.restore, { k, by }) }); w.restoredAt = nowIso(); }
    catch (e) { restored.push({ itemId: w.itemId, ok: false, text: `${w.restore.op} ${w.restore.name}: ${e.message}` }); }
  }
  const cmp = (a, b) => (a == null || b == null ? "n/a" : a >= b ? "same" : "worse");
  const rows = [
    { check: "Cluster operators healthy", before: before ? `${before.operators.healthy}/${before.operators.total}` : "—", after: `${after.operators.healthy}/${after.operators.total}`, result: cmp(after.operators.healthy, before?.operators.healthy) },
    { check: "Applications ready", before: before ? `${before.apps.ready}/${before.apps.total}` : "—", after: `${after.apps.ready}/${after.apps.total}`, result: cmp(after.apps.ready, before?.apps.ready), detail: after.apps.notReady.slice(0, 5).join(", ") },
    { check: "VMs running", before: before ? `${before.vms.running}/${before.vms.total}` : "—", after: `${after.vms.running}/${after.vms.total}`, result: cmp(after.vms.running, before?.vms.running) },
    { check: "Nodes ready", before: before ? `${before.nodes.ready}/${before.nodes.total}` : "—", after: `${after.nodes.ready}/${after.nodes.total}`, result: cmp(after.nodes.ready, before?.nodes.ready) },
    ...(after.routes ? [{ check: "Routes answering", before: before?.routes ? `${before.routes.answering}/${before.routes.total}` : "—", after: `${after.routes.answering}/${after.routes.total}`, result: cmp(after.routes.answering, before?.routes?.answering), detail: after.routes.failing.join(", ") }] : []),
  ];
  const ok = rows.every((r) => r.result !== "worse") && restored.every((r) => r.ok);
  const at = nowIso();
  return store.updateAssessment(id, {
    windowChanges: rec.windowChanges, after,
    validation: { done: true, ok, at, by, rows, restored },
    history: [...(rec.history || []), { at, by, kind: "validate", text: ok ? "Post-upgrade check passed" : "Post-upgrade check found differences" }],
  });
}
