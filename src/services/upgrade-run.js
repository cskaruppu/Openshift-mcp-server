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
  if (rec.execution?.startedAt) return rec.execution.progress?.phase === "monitor" ? "monitor" : "upgrade";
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
    default: throw new Error(`Unknown fix ${op.op}`);
  }
}

/** The inverse of a window change, run after the post-upgrade check. */
export function restoreOp(op) {
  if (op.op === "scale") return { ...op, replicas: op.restoreTo };
  if (op.op === "vm-stop") return { ...op, op: "vm-start" };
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

/**
 * Start the upgrade. Needs an approved change (or a locally saved one when
 * ServiceNow is not connected) and no open blocker unless the risk was accepted.
 */
export async function startUpgrade(id, { k, by, force = false, store = STORE, probe = null }) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Upgrade not found"), { status: 404 });
  if (rec.status !== "current") throw new Error("This record was superseded by a newer check — open the latest one");
  if (rec.execution?.startedAt) return rec;
  const ch = rec.change || {};
  if (!(ch.status === "approved" || ch.status === "local")) throw Object.assign(new Error(ch.number ? `Change ${ch.number} is ${ch.state || ch.status} — it must be approved first` : "Raise the change first"), { status: 409, code: "change_not_approved" });
  const open = (rec.items || []).filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open");
  if (open.length && !ch.riskAccepted) throw Object.assign(new Error(`${open.length} blocker(s) are still open`), { status: 409, code: "blockers_open" });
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
  // VM stops scheduled for the start of the upgrade.
  const windowChanges = [...(rec.windowChanges || [])];
  for (const w of windowChanges.filter((x) => x.op.when === "upgrade-start" && !x.appliedAt)) {
    try { steps.push(await runOp(w.op, { k, by })); w.appliedAt = nowIso(); } catch (e) { steps.push(`${w.op.op} ${w.op.name}: ${e.message}`); }
  }
  await k.patch("/apis/config.openshift.io/v1/clusterversions/version", { spec: { desiredUpdate: { version: rec.targetVersion, ...(avail?.image ? { image: avail.image } : {}) } } }, "application/merge-patch+json");
  steps.push(`Cluster version set to ${rec.targetVersion}`);
  const at = nowIso();
  return store.updateAssessment(id, {
    windowChanges, baseline,
    execution: { startedAt: at, by, from: current, channel: cvNow.spec?.channel || channel, steps, progress: { phase: "upgrade", percent: 0, message: "Starting" } },
    locked: rec.locked || { by: "system", at, reason: "Upgrade in progress" },
    history: [...(rec.history || []), { at, by, kind: "upgrade", text: `Upgrade started ${current} → ${rec.targetVersion}` }],
  });
}

/**
 * Follow the upgrade: operators, node pools, and node drains that are stuck
 * on a PodDisruptionBudget — named, with the fix.
 */
export async function progressOf(k, rec, { now = Date.now() } = {}) {
  const [cv, cos, mcps, nodes, pdbs, pods, deps] = await Promise.all([
    k.get("/apis/config.openshift.io/v1/clusterversions/version"),
    k.get("/apis/config.openshift.io/v1/clusteroperators").then(items).catch(() => []),
    k.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools").then(items).catch(() => []),
    k.get("/api/v1/nodes").then(items).catch(() => []),
    k.get("/apis/policy/v1/poddisruptionbudgets").then(items).catch(() => []),
    k.get("/api/v1/pods?fieldSelector=status.phase%3DRunning").then(items).catch(() => []),
    k.get("/apis/apps/v1/deployments").then(items).catch(() => []),
  ]);
  const target = rec.targetVersion;
  const h = cv.status?.history?.[0] || {};
  const opsDone = cos.filter((o) => (o.status?.versions || []).some((v) => v.name === "operator" && v.version === target)).length;
  const pools = mcps.map((m) => ({ name: m.metadata.name, machines: m.status?.machineCount ?? 0, updated: m.status?.updatedMachineCount ?? 0, degraded: cond(m, "Degraded")?.status === "True", updating: cond(m, "Updating")?.status === "True", paused: !!m.spec?.paused }));
  const cvDone = h.version === target && h.state === "Completed";
  const poolsDone = pools.every((p) => p.updated === p.machines && !p.updating);
  const failing = cond(cv, "Failing");
  // Stuck drains: a node cordoned for its update for more than 10 minutes, with a pod whose PDB allows no disruption.
  const stuck = [];
  for (const n of nodes) {
    const ann = n.metadata?.annotations || {};
    if (!n.spec?.unschedulable || ann["machineconfiguration.openshift.io/state"] !== "Working") continue;
    const since = (n.spec?.taints || []).find((t) => t.key === "node.kubernetes.io/unschedulable")?.timeAdded;
    const mins = since ? Math.round((now - Date.parse(since)) / 60000) : null;
    if (mins !== null && mins < 10) continue;
    for (const p of pods.filter((x) => x.spec?.nodeName === n.metadata.name)) {
      const b = pdbs.find((x) => x.metadata?.namespace === p.metadata?.namespace && (x.status?.disruptionsAllowed ?? 1) === 0 && Object.entries(x.spec?.selector?.matchLabels || {}).every(([kk, v]) => p.metadata?.labels?.[kk] === v) && Object.keys(x.spec?.selector?.matchLabels || {}).length);
      if (!b) continue;
      const d = deps.find((x) => x.metadata?.namespace === p.metadata.namespace && Object.entries(x.spec?.selector?.matchLabels || {}).every(([kk, v]) => p.metadata?.labels?.[kk] === v));
      if (stuck.some((s) => s.pdb === `${b.metadata.namespace}/${b.metadata.name}`)) continue;
      const reps = d?.spec?.replicas ?? 1;
      stuck.push({ node: n.metadata.name, minutes: mins, pod: `${p.metadata.namespace}/${p.metadata.name}`, pdb: `${b.metadata.namespace}/${b.metadata.name}`, fix: d ? { op: "scale", kind: "Deployment", namespace: d.metadata.namespace, name: d.metadata.name, replicas: reps + 1, restoreTo: reps } : null });
    }
  }
  const phase = cvDone && poolsDone ? "complete" : cvDone ? "monitor" : "upgrade";
  const percent = Math.round(((cos.length ? opsDone / cos.length : 0) * 70) + (pools.length ? (pools.reduce((a, p) => a + (p.machines ? p.updated / p.machines : 1), 0) / pools.length) * 30 : 0));
  return {
    at: new Date(now).toISOString(), phase, percent: phase === "complete" ? 100 : Math.min(99, percent),
    message: failing?.status === "True" ? `Failing: ${failing.message || failing.reason}` : cond(cv, "Progressing")?.message || h.state || "",
    failing: failing?.status === "True" ? (failing.message || failing.reason || "failing") : null,
    version: h.version || null, state: h.state || null,
    operators: { updated: opsDone, total: cos.length, degraded: cos.filter((o) => cond(o, "Degraded")?.status === "True").map((o) => o.metadata.name) },
    pools, stuck,
  };
}

/** Poll and store progress. */
export async function refreshProgress(id, { k, store = STORE }) {
  const rec = await store.getAssessment(id);
  if (!rec?.execution?.startedAt || rec.execution.completedAt) return rec;
  const p = await progressOf(k, rec);
  const execution = { ...rec.execution, progress: p };
  if (p.phase === "complete") execution.completedAt = p.at;
  return store.updateAssessment(id, { execution });
}

/** Scale for a stuck drain, as a window change. */
export async function fixStuckDrain(id, pdb, { k, by, store = STORE }) {
  const rec = await store.getAssessment(id);
  const s = rec?.execution?.progress?.stuck?.find((x) => x.pdb === pdb);
  if (!s?.fix) throw new Error("No automatic fix for this drain");
  const out = await runOp(s.fix, { k, by });
  return store.updateAssessment(id, { windowChanges: [...(rec.windowChanges || []), { itemId: `drain:${pdb}`, op: s.fix, appliedAt: nowIso(), by, restore: restoreOp(s.fix) }], history: [...(rec.history || []), { at: nowIso(), by, kind: "fix", text: `Drain on ${s.node}: ${out}` }] });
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
