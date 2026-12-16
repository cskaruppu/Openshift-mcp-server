/**
 * Upgrade impact assessment — what a cluster upgrade will do to the VMs and
 * applications running on it, and which operators must move first.
 *
 * The 22-point preflight (tools/upgrade-preflight.js) answers "is the platform
 * ready?". This answers the change board's next question: "what breaks while
 * the nodes reboot?". During a minor or patch upgrade every worker is drained
 * and rebooted, one at a time. A VM either live-migrates, restarts, or (if it
 * insists on live migration but cannot) blocks the drain. An application with
 * one replica has a short outage; a PodDisruptionBudget with no slack stalls
 * the drain; local storage stops until its node is back.
 *
 * Every number here is computed from the cluster. No model is involved; the
 * chat layer may add a plain-language summary on top, never a number.
 * Read-only: nothing on the cluster is changed.
 */

const SYSTEM_NS = /^(openshift(-.*)?|kube-.*|default|openshift-mcp|hypershift|open-cluster-management.*|multicluster-engine)$/;
const mi = (v) => {
  if (v == null || v === "") return 0;
  const m = String(v).trim().match(/^([\d.]+)\s*([KMGTPE]i?|[kmgtpe]|)$/);
  if (!m) return Number(v) / (1024 * 1024) || 0;
  const n = Number(m[1]);
  const f = { "": 1 / (1024 * 1024), k: 1000 / 1048576, K: 1000 / 1048576, Ki: 1 / 1024, M: 1e6 / 1048576, Mi: 1, G: 1e9 / 1048576, Gi: 1024, T: 1e12 / 1048576, Ti: 1048576 }[m[2]] ?? 1;
  return n * f;
};
const gi = (mib) => Math.round((mib / 1024) * 10) / 10;
const minorOf = (v) => { const m = String(v || "").match(/^v?(\d+)\.(\d+)/); return m ? [Number(m[1]), Number(m[2])] : null; };
const minorLt = (a, b) => { const x = minorOf(a), y = minorOf(b); return !!(x && y && (x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]))); };
const items = (r) => (Array.isArray(r) ? r : r?.items || []);
const cond = (o, type) => (o?.status?.conditions || []).find((c) => c.type === type) || null;

/* ───────────────────────────── collection ───────────────────────────── */

/** Read everything the analysis needs. `get(path)` is a cluster-aware GET. Missing APIs read as empty. */
export async function collectImpactData(get) {
  const safe = (p) => get(p).then(items).catch(() => []);
  const one = (p) => get(p).catch(() => null);
  const [vmis, migrations, hcos, pvcs, pvs, nodes, pods, deployments, statefulsets, pdbs, csrs, mcps, clusterOperators, installPlans, vms, quotas, cronjobs, veleroBackups] = await Promise.all([
    safe("/apis/kubevirt.io/v1/virtualmachineinstances"),
    safe("/apis/kubevirt.io/v1/virtualmachineinstancemigrations"),
    safe("/apis/hco.kubevirt.io/v1beta1/hyperconvergeds"),
    safe("/api/v1/persistentvolumeclaims"),
    safe("/api/v1/persistentvolumes"),
    safe("/api/v1/nodes"),
    safe("/api/v1/pods?fieldSelector=status.phase%3DRunning"),
    safe("/apis/apps/v1/deployments"),
    safe("/apis/apps/v1/statefulsets"),
    safe("/apis/policy/v1/poddisruptionbudgets"),
    safe("/apis/certificates.k8s.io/v1/certificatesigningrequests"),
    safe("/apis/machineconfiguration.openshift.io/v1/machineconfigpools"),
    safe("/apis/config.openshift.io/v1/clusteroperators"),
    safe("/apis/operators.coreos.com/v1alpha1/installplans"),
    safe("/apis/kubevirt.io/v1/virtualmachines"),
    safe("/api/v1/resourcequotas"),
    safe("/apis/batch/v1/cronjobs"),
    safe("/apis/velero.io/v1/backups"),
  ]);
  const kubevirtApi = vmis.length > 0 || hcos.length > 0 || !!(await one("/apis/kubevirt.io/v1"));
  return { vmis, migrations, hco: hcos[0] || null, kubevirtApi, pvcs, pvs, nodes, pods, deployments, statefulsets, pdbs, csrs, mcps, clusterOperators, installPlans, vms, quotas, cronjobs, veleroBackups };
}

/* ───────────────────────────── nodes ───────────────────────────── */

const isWorker = (n) => {
  const l = n.metadata?.labels || {};
  const cp = "node-role.kubernetes.io/master" in l || "node-role.kubernetes.io/control-plane" in l;
  const wk = "node-role.kubernetes.io/worker" in l;
  return wk || !cp;
};
const isReady = (n) => cond(n, "Ready")?.status === "True" && !n.spec?.unschedulable;

/** Free memory per schedulable worker: allocatable minus requests of pods already there (MiB). */
export function nodeFree({ nodes = [], pods = [] }) {
  const used = new Map();
  for (const p of pods) {
    const nn = p.spec?.nodeName; if (!nn) continue;
    let req = 0;
    for (const c of p.spec?.containers || []) req += mi(c.resources?.requests?.memory);
    used.set(nn, (used.get(nn) || 0) + req);
  }
  return nodes.filter((n) => isWorker(n) && isReady(n)).map((n) => {
    const alloc = mi(n.status?.allocatable?.memory);
    return { name: n.metadata.name, allocMi: alloc, freeMi: Math.max(0, alloc - (used.get(n.metadata.name) || 0)) };
  });
}

/* ───────────────────────────── VMs ───────────────────────────── */

const WHY = {
  DisksNotLiveMigratable: { label: "Disk is RWO", why: "a disk is ReadWriteOnce; live migration needs ReadWriteMany", option: "Move the disk to an RWX storage class before the window, or accept a restart" },
  HostDeviceNotLiveMigratable: { label: "Host device / GPU passthrough", why: "a passed-through host device (GPU, PCI) cannot move with the VM", option: "Stop the workload first and restart after its node is back" },
  InterfaceNotLiveMigratable: { label: "Interface not migratable", why: "an SR-IOV or bridge interface cannot be live-migrated", option: "Fail over to a standby VM before the window, or accept a restart" },
  HotplugNotLiveMigratable: { label: "Hot-plugged volume", why: "a hot-plugged volume prevents live migration", option: "Unplug or make the volume permanent before the window" },
  SecureBootNotLiveMigratable: { label: "Secure boot / vTPM", why: "persistent vTPM or secure-boot state is not migratable on this storage", option: "Accept a restart, or move vTPM state to RWX storage" },
};

function vmWhy(vmi, pvcByName) {
  const lm = cond(vmi, "LiveMigratable");
  if (!lm) return null;
  if (lm.status === "True") return null;
  const w = WHY[lm.reason] || { label: lm.reason || "Not live-migratable", why: lm.message || "KubeVirt reports this VM cannot be live-migrated", option: "Accept a restart, or remove the blocker before the window" };
  let detail = w.why;
  if (lm.reason === "DisksNotLiveMigratable") {
    const ns = vmi.metadata.namespace;
    const rwo = (vmi.spec?.volumes || []).map((v) => v.persistentVolumeClaim?.claimName || v.dataVolume?.name).filter(Boolean)
      .map((c) => pvcByName.get(`${ns}/${c}`)).filter((p) => p && !(p.spec?.accessModes || []).includes("ReadWriteMany"));
    const sc = [...new Set(rwo.map((p) => p.spec?.storageClassName).filter(Boolean))];
    if (sc.length) detail = `${w.why} (storage class ${sc.join(", ")})`;
  }
  return { reason: lm.reason || "Unknown", label: w.label, why: detail, option: w.option };
}

/**
 * What happens to every running VM when its node drains:
 *   migrate — live-migrates, no downtime
 *   restart — shut down and started on another node (eviction strategy None, External,
 *             or LiveMigrateIfPossible on a VM that cannot migrate)
 *   blocks  — eviction strategy LiveMigrate on a VM that cannot migrate: the eviction is
 *             refused and the node drain (and the upgrade) waits until someone acts
 */
export function analyseVMs(data, { targetVersion = "" } = {}) {
  const { vmis = [], migrations = [], hco = null, kubevirtApi = false, pvcs = [], nodes = [], pods = [] } = data;
  if (!kubevirtApi && !vmis.length) return { installed: false, total: 0, migrate: 0, restart: [], blocks: [], all: [] };
  const pvcByName = new Map(pvcs.map((p) => [`${p.metadata.namespace}/${p.metadata.name}`, p]));
  const clusterStrategy = hco?.spec?.evictionStrategy || null;
  const running = vmis.filter((v) => (v.status?.phase || "Running") === "Running");
  const all = running.map((v) => {
    const strategy = v.status?.evictionStrategy || v.spec?.evictionStrategy || clusterStrategy || "None";
    const why = vmWhy(v, pvcByName);
    const migratable = !why && cond(v, "LiveMigratable")?.status === "True";
    let outcome;
    if (strategy === "LiveMigrate") outcome = migratable ? "migrate" : (why ? "blocks" : "migrate");
    else if (strategy === "LiveMigrateIfPossible") outcome = migratable ? "migrate" : "restart";
    else outcome = "restart";
    const memMi = mi(v.spec?.domain?.memory?.guest || v.spec?.domain?.resources?.requests?.memory);
    const os = v.status?.guestOSInfo?.prettyName || v.metadata?.annotations?.["vm.kubevirt.io/os"] || v.metadata?.labels?.["os.template.kubevirt.io"] || null;
    const reason = outcome === "migrate" ? null : why || (strategy === "None" || strategy === "External"
      ? { reason: "EvictionStrategy", label: `Eviction strategy ${strategy}`, why: `the VM's eviction strategy is ${strategy}, so it is shut down when its node drains`, option: "Set evictionStrategy: LiveMigrate if its disks are RWX" }
      : null);
    return { name: v.metadata.name, namespace: v.metadata.namespace, node: v.status?.nodeName || null, os, vcpu: v.spec?.domain?.cpu?.cores ? (v.spec.domain.cpu.cores * (v.spec.domain.cpu.sockets || 1) * (v.spec.domain.cpu.threads || 1)) : null, memGi: gi(memMi), memMi, strategy, outcome, ...(reason ? { reason: reason.reason, label: reason.label, why: reason.why, option: reason.option } : {}) };
  });

  // Room to move: for each worker, can the others absorb the VMs that live-migrate off it?
  const free = nodeFree({ nodes, pods });
  let room = null;
  if (free.length > 1) {
    const moving = new Map();
    for (const v of all) if (v.outcome === "migrate" && v.node) moving.set(v.node, (moving.get(v.node) || 0) + v.memMi);
    let worst = null;
    for (const n of free) {
      const need = moving.get(n.name) || 0;
      const elsewhere = free.filter((x) => x.name !== n.name).reduce((a, x) => a + x.freeMi, 0);
      if (!worst || need - elsewhere > worst.need - worst.elsewhere) worst = { node: n.name, need, elsewhere };
    }
    if (worst) room = { enough: worst.need <= worst.elsewhere, worstNode: worst.node, needGi: gi(worst.need), freeGi: gi(worst.elsewhere) };
  }

  // Migrations now: a migration still running after 30 minutes is stuck; failures in the last day are a warning.
  const now = Date.now();
  const stuck = migrations.filter((m) => !["Succeeded", "Failed"].includes(m.status?.phase) && now - Date.parse(m.metadata?.creationTimestamp || 0) > 30 * 60_000).map((m) => ({ name: m.metadata.name, namespace: m.metadata.namespace, vmi: m.spec?.vmiName || null, phase: m.status?.phase || "Pending" }));
  const failed24h = migrations.filter((m) => m.status?.phase === "Failed" && now - Date.parse(m.metadata?.creationTimestamp || 0) < 24 * 3600_000).length;

  const lmc = hco?.spec?.liveMigrationConfig || {};
  const version = (hco?.status?.versions || []).find((x) => x.name === "operator")?.version || null;
  const upg = cond(hco, "Upgradeable");
  const operator = hco ? {
    version,
    upgradeable: upg ? upg.status === "True" : null,
    upgradeableMessage: upg && upg.status !== "True" ? (upg.message || upg.reason || null) : null,
    updateFirst: !!(version && targetVersion && minorLt(version, targetVersion)),
  } : null;

  return {
    installed: true, total: all.length,
    migrate: all.filter((v) => v.outcome === "migrate").length,
    restart: all.filter((v) => v.outcome === "restart"),
    blocks: all.filter((v) => v.outcome === "blocks"),
    all, room, stuck, failed24h, operator, clusterStrategy,
    limits: { perCluster: lmc.parallelMigrationsPerCluster ?? 5, perNode: lmc.parallelOutboundMigrationsPerNode ?? 2, bandwidth: lmc.bandwidthPerMigration || null },
  };
}

/* ───────────────────────────── applications ───────────────────────────── */

const appName = (p) => p.metadata?.labels?.["app.kubernetes.io/name"] || p.metadata?.labels?.app || (p.metadata?.ownerReferences?.[0]?.name || p.metadata?.name || "").replace(/-[a-f0-9]{8,10}(-[a-z0-9]{5})?$/, "").replace(/-[a-z0-9]{5}$/, "");
const matches = (sel = {}, labels = {}) => Object.entries(sel.matchLabels || {}).every(([k, v]) => labels[k] === v) && (Object.keys(sel.matchLabels || {}).length > 0 || (sel.matchExpressions || []).length > 0);

/**
 * Applications affected while workers drain one at a time. System namespaces are skipped.
 * `callers` (optional) maps "ns/name" → workloads that call it, from the knowledge graph.
 */
export function analyseApps(data, { callers = {} } = {}) {
  const { pods = [], deployments = [], statefulsets = [], pdbs = [], pvcs = [], pvs = [] } = data;
  const appNs = (ns) => !SYSTEM_NS.test(ns || "");
  const podsOf = (ns, sel) => pods.filter((p) => p.metadata?.namespace === ns && matches(sel, p.metadata?.labels || {}) && !/^virt-launcher-/.test(p.metadata?.name || ""));
  const found = [];
  const add = (x) => { const k = `${x.namespace}/${x.name}/${x.problem}`; if (!found.some((f) => `${f.namespace}/${f.name}/${f.problem}` === k)) found.push(x); };
  const who = (ns, name) => callers[`${ns}/${name}`] || [];

  for (const w of [...deployments.map((d) => ["Deployment", d]), ...statefulsets.map((s) => ["StatefulSet", s])]) {
    const [kind, o] = w; const ns = o.metadata?.namespace, name = o.metadata?.name;
    if (!appNs(ns)) continue;
    const replicas = o.spec?.replicas ?? 1;
    const ready = o.status?.readyReplicas ?? 0;
    if (replicas === 1 && ready >= 1) {
      const node = podsOf(ns, o.spec?.selector)[0]?.spec?.nodeName || null;
      add({ name, namespace: ns, kind, problem: "single-replica", label: "Single replica", node, effect: "Short outage while its node drains; it restarts on another node", fix: "Scale to 2 for the window", callers: who(ns, name), severity: "outage" });
    }
    if (kind === "StatefulSet" && replicas >= 3) {
      const per = new Map();
      for (const p of podsOf(ns, o.spec?.selector)) per.set(p.spec?.nodeName, (per.get(p.spec?.nodeName) || 0) + 1);
      const [node, count] = [...per.entries()].sort((a, b) => b[1] - a[1])[0] || [];
      if (node && count > Math.floor(replicas / 2)) add({ name, namespace: ns, kind, problem: "quorum", label: "Quorum at risk", node, effect: `${count} of ${replicas} members on ${node}; quorum is lost when it drains`, fix: "Spread members across nodes first (pod anti-affinity)", callers: who(ns, name), severity: "outage" });
    }
  }

  for (const b of pdbs) {
    const ns = b.metadata?.namespace;
    if (!appNs(ns)) continue;
    const st = b.status || {};
    if ((st.disruptionsAllowed ?? 1) === 0 && (st.expectedPods ?? 0) > 0 && (st.currentHealthy ?? 0) > 0) {
      const target = b.spec?.minAvailable != null ? `minAvailable ${b.spec.minAvailable}` : `maxUnavailable ${b.spec?.maxUnavailable}`;
      add({ name: b.metadata.name, namespace: ns, kind: "PodDisruptionBudget", problem: "pdb-blocks", label: "PDB blocks drain", node: null, effect: `${target} with ${st.currentHealthy} healthy pod(s) allows no disruption; the drain waits and the upgrade stalls`, fix: "Relax the budget (minAvailable lower, or maxUnavailable 1) or add a replica", callers: [], severity: "blocks" });
    }
  }

  const pvByName = new Map(pvs.map((p) => [p.metadata.name, p]));
  const pvcPv = new Map(pvcs.map((c) => [`${c.metadata.namespace}/${c.metadata.name}`, c.spec?.volumeName]));
  for (const p of pods) {
    const ns = p.metadata?.namespace;
    if (!appNs(ns) || /^virt-launcher-/.test(p.metadata?.name || "")) continue;
    const local = (p.spec?.volumes || []).some((v) => {
      if (v.hostPath) return true;
      const c = v.persistentVolumeClaim?.claimName; if (!c) return false;
      const pv = pvByName.get(pvcPv.get(`${ns}/${c}`));
      return !!(pv?.spec?.local || pv?.spec?.hostPath);
    });
    if (local) add({ name: appName(p), namespace: ns, kind: "Pod", problem: "local-storage", label: "Local storage", node: p.spec?.nodeName || null, effect: `Stops until ${p.spec?.nodeName || "its node"} is back; the data cannot move`, fix: "Accept the gap, or move the data to a CSI volume", callers: who(ns, appName(p)), severity: "outage" });
  }

  const total = deployments.filter((d) => appNs(d.metadata?.namespace)).length + statefulsets.filter((s) => appNs(s.metadata?.namespace)).length;
  const affected = new Set(found.filter((f) => f.kind !== "PodDisruptionBudget").map((f) => `${f.namespace}/${f.name}`));
  return {
    total, affected: found,
    outages: found.filter((f) => f.severity === "outage"),
    blocks: found.filter((f) => f.severity === "blocks"),
    unaffected: Math.max(0, total - affected.size),
  };
}

/* ───────────────────────────── operators ───────────────────────────── */

// Operators whose version tracks the OpenShift minor and must be updated before the platform.
const PLATFORM_ALIGNED = [
  [/kubevirt-hyperconverged|openshift-virtualization|^cnv/i, "OpenShift Virtualization", 1],
  [/odf-operator|ocs-operator|openshift-data-foundation/i, "OpenShift Data Foundation", 2],
  [/local-storage/i, "Local Storage", 3],
  [/mtv-operator|forklift/i, "Migration Toolkit for Virtualization", 4],
];

/** Operator compatibility and update order, from the preflight's OLM inventory. */
export function analyseOperators(preflight, { targetVersion = "", vm = null } = {}) {
  const ops = preflight?.allOLMOperators || [];
  const rows = ops.map((o) => {
    const id = `${o.csvName || ""} ${o.name || ""}`;
    const aligned = PLATFORM_ALIGNED.find(([re]) => re.test(id));
    let status = "supported", action = "none";
    if (o.compatible === "no") { status = "blocker"; action = o.issue || "Not supported on the target version"; }
    else if (aligned && o.version && minorOf(o.version)?.[0] === 4 && minorLt(o.version, targetVersion)) { status = "update-first"; action = `Update to a ${String(targetVersion).split(".").slice(0, 2).join(".")} release before the platform`; }
    else if (o.compatible === "warning") { status = "warning"; action = o.issue || "Check before the upgrade"; }
    return { name: aligned ? aligned[1] : (o.name || o.csvName), csv: o.csvName || null, namespace: o.namespace || null, version: o.version || null, status, action, order: aligned ? aligned[2] : 9 };
  });
  if (vm?.operator?.updateFirst && !rows.some((r) => r.name === "OpenShift Virtualization" && r.status === "update-first")) {
    const ex = rows.find((r) => r.name === "OpenShift Virtualization");
    if (ex) Object.assign(ex, { status: "update-first", action: `Update to a ${String(targetVersion).split(".").slice(0, 2).join(".")} release before the platform` });
    else rows.push({ name: "OpenShift Virtualization", csv: null, namespace: "openshift-cnv", version: vm.operator.version, status: "update-first", action: `Update to a ${String(targetVersion).split(".").slice(0, 2).join(".")} release before the platform`, order: 1 });
  }
  const rank = { blocker: 0, "update-first": 1, warning: 2, supported: 3 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.order - b.order || String(a.name).localeCompare(String(b.name)));
  const updateFirst = rows.filter((r) => r.status === "update-first").sort((a, b) => a.order - b.order);
  return {
    total: rows.length, rows,
    blockers: rows.filter((r) => r.status === "blocker"),
    updateFirst,
    warnings: rows.filter((r) => r.status === "warning"),
    order: [...updateFirst.map((r) => r.name), "OpenShift platform", "other operators"],
  };
}

/* ───────────────────────────── assessment ───────────────────────────── */

export const ESTIMATE = {
  controlPlaneMin: Number(process.env.UPGRADE_EST_CONTROL_PLANE_MIN) || 35,
  perWorkerMin: Number(process.env.UPGRADE_EST_PER_WORKER_MIN) || 12,
  contingencyMin: Number(process.env.UPGRADE_EST_CONTINGENCY_MIN) || 30,
};

function windowEstimate(nodes = []) {
  const workers = nodes.filter((n) => isWorker(n) && !("node-role.kubernetes.io/master" in (n.metadata?.labels || {}) || "node-role.kubernetes.io/control-plane" in (n.metadata?.labels || {}))).length;
  const work = ESTIMATE.controlPlaneMin + workers * ESTIMATE.perWorkerMin;
  return { workers, controlPlaneMin: ESTIMATE.controlPlaneMin, workerRollMin: workers * ESTIMATE.perWorkerMin, contingencyMin: ESTIMATE.contingencyMin, totalMin: work + ESTIMATE.contingencyMin, estimate: true };
}

/**
 * Put it together: verdict, score, what to do first, and the window needed.
 *   blocked            — an operator does not support the target, or a preflight check fails
 *   fix_first          — something would stall the node drain (a PDB, or a VM that must migrate but cannot)
 *   ready_with_impact  — the upgrade can go ahead; some VMs restart or apps have a short outage
 *   ready              — no impact found
 */
export function buildAssessment({ cluster = "local", fromVersion = "", targetVersion = "", preflight = null, data = {}, callers = {}, now = Date.now() } = {}) {
  const vm = analyseVMs(data, { targetVersion });
  const apps = analyseApps(data, { callers });
  const operators = analyseOperators(preflight, { targetVersion, vm });
  const pf = preflight?.summary || { total: 0, pass: 0, warning: 0, fail: 0 };
  const failing = (preflight?.checks || []).filter((c) => c.status === "fail").map((c) => ({ category: c.category, details: c.details || "" }));
  const warnings = (preflight?.checks || []).filter((c) => c.status === "warning").map((c) => ({ category: c.category, details: c.details || "" }));

  const blockers = [
    ...operators.blockers.map((o) => `${o.name} ${o.version || ""} does not support ${targetVersion}`.replace(/\s+/g, " ")),
    ...failing.filter((f) => f.category !== "Installed Operators (OLM)").map((f) => `${f.category}: ${f.details}`),
  ];
  const drainBlockers = [
    ...apps.blocks.map((a) => `PDB ${a.namespace}/${a.name} allows no disruption`),
    ...vm.blocks.map((v) => `VM ${v.namespace}/${v.name} must live-migrate but cannot (${v.label})`),
    ...(vm.stuck || []).map((m) => `Migration ${m.namespace}/${m.name} stuck in ${m.phase}`),
  ];
  const verdict = blockers.length ? "blocked" : drainBlockers.length ? "fix_first"
    : (vm.restart.length || apps.outages.length || operators.updateFirst.length || (vm.room && !vm.room.enough)) ? "ready_with_impact" : "ready";
  const score = Math.max(0, Math.min(100, Math.round(100 - 25 * blockers.length - 10 * drainBlockers.length - 3 * vm.restart.length - 2 * apps.outages.length - 4 * operators.updateFirst.length - (vm.room && !vm.room.enough ? 10 : 0) - Math.min(10, warnings.length))));

  const doFirst = [
    ...operators.updateFirst.map((o) => `Update ${o.name} (${o.version || "installed"}) to a ${String(targetVersion).split(".").slice(0, 2).join(".")} release`),
    ...blockers.map((b) => `Resolve blocker: ${b}`),
    ...apps.blocks.map((a) => `Relax PDB ${a.namespace}/${a.name}`),
    ...vm.blocks.map((v) => `VM ${v.name}: ${v.option}`),
    ...(vm.room && !vm.room.enough ? [`Free capacity: draining ${vm.room.worstNode} needs ${vm.room.needGi} GiB for live migration, other workers have ${vm.room.freeGi} GiB`] : []),
    ...(vm.restart.length ? [`Decide on ${vm.restart.length} VM(s) that will restart: ${vm.restart.slice(0, 5).map((v) => v.name).join(", ")}${vm.restart.length > 5 ? "…" : ""}`] : []),
  ];
  const window = windowEstimate(data.nodes || []);
  const headline = {
    blocked: `Not ready: ${blockers.length} blocker${blockers.length === 1 ? "" : "s"} must be resolved first`,
    fix_first: `Fix ${drainBlockers.length} item${drainBlockers.length === 1 ? "" : "s"} first: ${drainBlockers.length === 1 ? "it would" : "they would"} stall the node drain`,
    ready_with_impact: "Ready to upgrade, with planned impact",
    ready: "Ready to upgrade: no VM or application impact found",
  }[verdict];
  const impactLine = [
    vm.installed ? `${vm.migrate} of ${vm.total} VMs live-migrate${vm.restart.length ? `, ${vm.restart.length} restart` : ""}` : null,
    apps.outages.length ? `${apps.outages.length} app${apps.outages.length === 1 ? "" : "s"} with a short outage` : null,
    operators.updateFirst.length ? `${operators.updateFirst.length} operator${operators.updateFirst.length === 1 ? "" : "s"} to update first` : null,
  ].filter(Boolean).join(" · ");

  return {
    cluster, fromVersion, targetVersion,
    upgradeType: minorOf(fromVersion) && minorOf(targetVersion) && minorOf(fromVersion).join(".") !== minorOf(targetVersion).join(".") ? "minor" : "patch",
    at: new Date(now).toISOString(),
    verdict, score, headline, impactLine,
    platform: { ...pf, failing, warnings },
    vm, apps, operators, blockers, drainBlockers, doFirst, window,
    computed: true,
  };
}

/* ───────────────────────────── comparison ───────────────────────────── */

/** What changed between two assessments (the approved one and a re-run). */
export function diffAssessments(prev, next) {
  if (!prev || !next) return [];
  const out = [];
  const vmKey = (v) => `${v.namespace}/${v.name}`;
  const vmState = (a) => new Map((a.vm?.all || []).map((v) => [vmKey(v), v]));
  const pv = vmState(prev), nv = vmState(next);
  for (const [k, v] of nv) {
    const p = pv.get(k);
    if (!p && v.outcome !== "migrate") out.push({ item: `VM ${v.name}`, before: "—", now: v.outcome === "blocks" ? `Blocks drain · ${v.label}` : `Will restart · ${v.label || "not migratable"}`, kind: "new", action: v.option || "Review" });
    else if (p && p.outcome !== v.outcome) out.push({ item: `VM ${v.name}`, before: p.outcome, now: v.outcome, kind: v.outcome === "migrate" ? "fixed" : "new", action: v.outcome === "migrate" ? "none" : (v.option || "Review") });
  }
  const appKey = (a) => `${a.namespace}/${a.name}/${a.problem}`;
  const pa = new Map((prev.apps?.affected || []).map((a) => [appKey(a), a])), na = new Map((next.apps?.affected || []).map((a) => [appKey(a), a]));
  for (const [k, a] of na) if (!pa.has(k)) out.push({ item: `${a.name} (${a.namespace})`, before: "—", now: a.label, kind: "new", action: a.fix });
  for (const [k, a] of pa) if (!na.has(k)) out.push({ item: `${a.name} (${a.namespace})`, before: a.label, now: "Fixed", kind: "fixed", action: "none" });
  const po = new Map((prev.operators?.rows || []).map((r) => [r.name, r])), no = new Map((next.operators?.rows || []).map((r) => [r.name, r]));
  for (const [n, r] of no) {
    const p = po.get(n);
    if (p && (p.status !== r.status || p.version !== r.version)) out.push({ item: n, before: `${p.version || ""} ${p.status}`.trim(), now: `${r.version || ""} ${r.status}`.trim(), kind: r.status === "supported" ? "fixed" : "changed", action: r.status === "supported" ? "none" : r.action });
    else if (!p && r.status !== "supported") out.push({ item: n, before: "—", now: r.status, kind: "new", action: r.action });
  }
  if (prev.verdict !== next.verdict) out.unshift({ item: "Verdict", before: prev.verdict, now: next.verdict, kind: "changed", action: next.headline });
  return out;
}

/* ───────────────────────────── outputs ───────────────────────────── */

const fmtMin = (m) => `${Math.floor(m / 60) ? `${Math.floor(m / 60)} h ` : ""}${m % 60} min`;

/** Plain-text impact for the ServiceNow change request. */
export function impactText(rec) {
  const L = [];
  L.push(`Upgrade ${rec.cluster} ${rec.fromVersion} → ${rec.targetVersion}  (assessment ${rec.id || ""})`);
  L.push(`Verdict: ${rec.headline} · score ${rec.score}`);
  L.push(`Window needed (estimate): ${fmtMin(rec.window.totalMin)} incl. ${rec.window.contingencyMin} min contingency`);
  L.push("", "IMPACT");
  L.push("- Control plane: no application outage expected (API stays available)");
  if (rec.vm.installed) {
    L.push(`- VMs: ${rec.vm.migrate} of ${rec.vm.total} live-migrate (no downtime)`);
    for (const v of rec.vm.restart) L.push(`    restart: ${v.namespace}/${v.name} on ${v.node || "?"} — ${v.label}`);
    for (const v of rec.vm.blocks) L.push(`    BLOCKS DRAIN: ${v.namespace}/${v.name} — ${v.label}`);
  } else L.push("- VMs: OpenShift Virtualization not installed");
  if (rec.apps.affected.length) {
    L.push(`- Applications (${rec.apps.affected.length}):`);
    for (const a of rec.apps.affected) L.push(`    ${a.namespace}/${a.name}: ${a.label} — ${a.effect}${a.callers?.length ? ` (callers: ${a.callers.slice(0, 4).join(", ")})` : ""}`);
  } else L.push("- Applications: none affected");
  L.push("", "PRE-REQUISITES");
  if (rec.doFirst.length) rec.doFirst.forEach((d, i) => L.push(`${i + 1}. ${d}`)); else L.push("none");
  L.push("", `Operator order: ${rec.operators.order.join(" → ")}`);
  L.push("", "Computed by TCS Agentic AI from the live cluster; read-only assessment.");
  return L.join("\n");
}

const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function vmCsv(rec) {
  const rows = [["vm", "namespace", "node", "os", "memory_gib", "eviction_strategy", "outcome", "reason", "option"]];
  for (const v of rec.vm.all || []) rows.push([v.name, v.namespace, v.node, v.os, v.memGi, v.strategy, v.outcome, v.label || "", v.option || ""]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
export function appCsv(rec) {
  const rows = [["application", "namespace", "kind", "problem", "node", "effect", "callers", "suggested_fix"]];
  for (const a of rec.apps.affected || []) rows.push([a.name, a.namespace, a.kind, a.label, a.node, a.effect, (a.callers || []).join(" "), a.fix]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
/** Printable report (the browser's Print → Save as PDF gives the PDF). */
export function reportHtml(rec) {
  const row = (cells) => `<tr>${cells.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
  const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${rows.map(row).join("") || `<tr><td colspan="${head.length}">none</td></tr>`}</table>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(rec.id)} upgrade assessment</title>
<style>body{font:13px/1.45 Inter,Arial,sans-serif;color:#14213d;margin:28px}h1{font-size:20px;margin:0}h2{font-size:14px;margin:22px 0 6px;text-transform:uppercase;letter-spacing:.06em;color:#4a5568}
.m{color:#7b8494}table{width:100%;border-collapse:collapse;margin-top:4px}th,td{text-align:left;border-bottom:1px solid #dde3ec;padding:5px 6px;vertical-align:top}th{font-size:11px;color:#7b8494;text-transform:uppercase}
.v{border:1px solid #ecc98a;background:#fdf4e3;border-radius:8px;padding:10px 14px;margin:14px 0}@media print{body{margin:10mm}}</style></head><body>
<h1>Upgrade assessment · ${esc(rec.cluster)} ${esc(rec.fromVersion)} → ${esc(rec.targetVersion)}</h1>
<div class="m">${esc(rec.id)} · ${esc(rec.at)} · ${esc(rec.upgradeType)} upgrade · computed from the live cluster, read-only</div>
<div class="v"><b>${esc(rec.headline)}</b> · score ${rec.score}<br>${esc(rec.impactLine)}<br>Window needed (estimate): ${esc(fmtMin(rec.window.totalMin))}</div>
<h2>Do first</h2><ol>${rec.doFirst.map((d) => `<li>${esc(d)}</li>`).join("") || "<li>nothing</li>"}</ol>
<h2>Platform checks</h2><p>${rec.platform.pass} pass · ${rec.platform.warning} warning · ${rec.platform.fail} fail (of ${rec.platform.total})</p>
<h2>VMs</h2>${rec.vm.installed ? `<p>${rec.vm.migrate} of ${rec.vm.total} live-migrate.${rec.vm.room ? ` Room to move: ${rec.vm.room.enough ? "enough" : "NOT enough"} (draining ${esc(rec.vm.room.worstNode)} needs ${rec.vm.room.needGi} GiB, others have ${rec.vm.room.freeGi} GiB).` : ""}</p>${table(["VM", "Namespace", "Node", "Outcome", "Why", "Option"], [...rec.vm.blocks, ...rec.vm.restart].map((v) => [v.name, v.namespace, v.node, v.outcome, v.why || v.label, v.option]))}` : "<p>OpenShift Virtualization not installed.</p>"}
<h2>Applications</h2>${table(["Application", "Namespace", "Problem", "Effect", "Who is affected", "Suggested fix"], rec.apps.affected.map((a) => [a.name, a.namespace, a.label, a.effect, (a.callers || []).join(", "), a.fix]))}
<p class="m">${rec.apps.unaffected} other applications keep running during the upgrade.</p>
<h2>Operators</h2>${table(["Operator", "Installed", "Status", "Action"], rec.operators.rows.map((o) => [o.name, o.version, o.status, o.action]))}
<p class="m">Order: ${esc(rec.operators.order.join(" → "))}</p>
${rec.change?.number ? `<h2>Change</h2><p>${esc(rec.change.number)} · ${esc(rec.change.state || "")}</p>` : ""}
</body></html>`;
}
