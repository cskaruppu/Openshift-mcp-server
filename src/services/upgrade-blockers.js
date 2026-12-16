// One list of what stands between a cluster and its upgrade — from the health
// checks, the VM / application / operator impact and the certificates — each
// with a recommendation and, where it is safe, a fix the product applies.
//
// severity:  blocker  — the upgrade should not start
//            drain    — the upgrade starts but a node drain would stall
//            impact   — planned impact (a restart, a short outage) to decide on
//            warning  — worth a look; does not hold the upgrade
// fix.mode:  auto     — applied now, after a dry run and the operator's approval
//            window   — a temporary change, undone after the post-upgrade check
//            procure  — certificate renewal / procurement (its own approval)
//            guided   — steps for a person; the product cannot do it safely
//            accept   — the impact is planned; recorded with who and why
// Every fix is a list of ops that fixes.js runs; nothing here touches the cluster.

const SYSTEM_NS = /^(openshift(-.*)?|kube-.*|default|openshift-mcp|hypershift|open-cluster-management.*|multicluster-engine)$/;
import { fullQuotas, raised } from "./node-rollout.js";
const items = (r) => (Array.isArray(r) ? r : r?.items || []);
const matches = (sel = {}, labels = {}) => Object.keys(sel.matchLabels || {}).length > 0 && Object.entries(sel.matchLabels).every(([k, v]) => labels[k] === v);
const BOOTSTRAP = /^system:(serviceaccount:openshift-machine-config-operator:node-bootstrapper|node:[\w.-]+)$/;

/** One line for a check item, whatever fields that check uses. */
const itemText = (i = {}) => {
  const name = i.name || i.alertname || i.labels?.alertname || i.resource || i.kind || i.namespace || null;
  const what = [i.issue, i.message || i.summary || i.description].filter(Boolean).join(" — ");
  return name && what ? `${name}: ${what}` : name || what || "";
};

const COVERED = new Set(["Installed Operators (OLM)", "Pod Disruption Budgets"]); // the impact analysis covers these per item

/** Build the list. data = collectImpactData(); certs = buildCertInventory() or null. */
export function buildItems(rec, { data = {}, preflight = null, certs = null } = {}) {
  const out = [];
  const add = (x) => { if (!out.some((o) => o.id === x.id)) out.push({ status: "open", ...x }); };
  const checks = preflight?.checks || [];

  // ── health checks ──
  for (const c of checks) {
    if (c.status !== "fail" && c.status !== "warning") continue;
    if (COVERED.has(c.category)) continue;
    if (c.category === "Certificate Expiry" && certs) continue; // traced per certificate below
    if (c.category === "Cluster Operators") {
      for (const it of (c.items || []).filter((i) => i.issue === "Degraded" || i.issue === "Unavailable")) {
        const co = items(data.clusterOperators).find((o) => o.metadata?.name === it.name);
        const opNs = (co?.status?.relatedObjects || []).map((r) => r.namespace || (r.resource === "namespaces" ? r.name : null)).find((n) => n && /-operator$/.test(n));
        add({
          id: `co:${it.name}`, severity: "blocker", source: "Health check · Cluster Operators",
          title: `Operator ${it.name} is ${it.issue.toLowerCase()}`, detail: it.message || "", recommendation: opNs ? `Restart the ${it.name} operator (${opNs}); if it stays degraded, follow its message or the matching SOP` : `Follow the operator's message; the product could not find its operator namespace`,
          fix: opNs ? { mode: "auto", label: "Restart operator", ops: [{ op: "restart-deployments", namespace: opNs }], command: `oc rollout restart deployment -n ${opNs}` } : { mode: "guided", label: "Open guided steps", steps: [`oc describe clusteroperator ${it.name}`, "Check the Degraded condition's message and the operator pods' logs"] },
        });
      }
      continue;
    }
    if (c.category === "Machine Config Pools") {
      for (const it of c.items || []) {
        if (it.issue === "Degraded") add({ id: `mcp:${it.name}:degraded`, severity: "blocker", source: "Health check · Machine Config Pools", title: `Node pool ${it.name} is degraded`, detail: it.message || "", recommendation: "Find the node that failed to apply its config (oc get nodes, machineconfiguration.openshift.io/state=Degraded) and fix or drain it", fix: { mode: "guided", label: "Open guided steps", steps: [`oc get mcp ${it.name} -o yaml`, "oc get nodes -o custom-columns=NAME:.metadata.name,STATE:.metadata.annotations.machineconfiguration\\.openshift\\.io/state", "oc describe node <node> — fix the reported error, then let the pool reconcile"] } });
      }
      continue;
    }
    add({
      id: `check:${c.category}`, severity: c.status === "fail" ? "blocker" : "warning", source: `Health check · ${c.category}`,
      title: `${c.category}: ${c.status === "fail" ? "failed" : "warning"}`, detail: c.details || "",
      recommendation: c.recommendation || (c.items || []).slice(0, 3).map(itemText).filter(Boolean).join("; ") || `Review the ${c.category} check before the upgrade`,
      fix: { mode: "guided", label: "Open guided steps", steps: (c.items || []).slice(0, 6).map(itemText).filter(Boolean).concat((c.items || []).length ? [] : [c.details || `Review the ${c.category} check`]) },
    });
  }

  // ── paused node pools (workers would never update) ──
  for (const m of items(data.mcps)) {
    if (m.spec?.paused) add({ id: `mcp:${m.metadata.name}:paused`, severity: "drain", source: "Health check · Machine Config Pools", title: `Node pool ${m.metadata.name} is paused`, detail: "A paused pool does not update its nodes, so the upgrade never completes", recommendation: "Unpause it before the window", fix: { mode: "auto", label: "Unpause", ops: [{ op: "unpause-mcp", name: m.metadata.name }], command: `oc patch mcp ${m.metadata.name} --type merge -p '{"spec":{"paused":false}}'` } });
  }

  // ── pending node certificate requests ──
  const pending = items(data.csrs).filter((c) => !(c.status?.conditions || []).some((x) => x.type === "Approved" || x.type === "Denied") && !c.status?.certificate);
  if (pending.length) {
    const expected = pending.filter((c) => BOOTSTRAP.test(c.spec?.username || ""));
    const other = pending.filter((c) => !BOOTSTRAP.test(c.spec?.username || ""));
    const nodes = [...new Set(expected.map((c) => (c.spec?.username || "").replace(/^system:node:/, "")).filter((n) => !/serviceaccount/.test(n)))];
    if (expected.length) add({ id: "csr:pending", severity: "blocker", source: "Health check · Certificates", title: `${expected.length} node certificate request${expected.length === 1 ? "" : "s"} pending`, detail: `Requested by the node bootstrapper or the nodes themselves${nodes.length ? ` (${nodes.join(", ")})` : ""} — expected requesters, safe to approve`, recommendation: "Approve them; nodes cannot join or renew their certificates while they wait", fix: { mode: "auto", label: "Approve", ops: [{ op: "approve-csr", names: expected.map((c) => c.metadata.name) }], command: `oc adm certificate approve ${expected.map((c) => c.metadata.name).join(" ")}` } });
    if (other.length) add({ id: "csr:unexpected", severity: "warning", source: "Health check · Certificates", title: `${other.length} certificate request${other.length === 1 ? "" : "s"} from other requesters`, detail: other.slice(0, 4).map((c) => `${c.metadata.name} by ${c.spec?.username}`).join("; "), recommendation: "Not approved automatically: check who asked and why", fix: { mode: "guided", label: "Review", steps: other.slice(0, 6).map((c) => `oc describe csr ${c.metadata.name}`) } });
  }

  // ── operators ──
  for (const o of rec.operators?.blockers || []) {
    add({ id: `op:${o.name}`, severity: "blocker", source: "Impact · Operators", title: `${o.name} ${o.version || ""} does not support ${rec.targetVersion}`.replace(/\s+/g, " "), detail: o.action || "", recommendation: `Update ${o.name} to a release that supports ${rec.targetVersion}, or remove it if unused`, fix: { mode: "guided", label: "Open guided steps", steps: [`oc get subscription -A | grep -i "${String(o.csv || o.name).split(".")[0]}"`, "Switch the Subscription's channel to one that supports the target, then approve the InstallPlan", "Re-check the upgrade"] } });
  }
  for (const o of rec.operators?.updateFirst || []) {
    const ip = items(data.installPlans).find((p) => p.spec?.approved === false && (!o.namespace || p.metadata?.namespace === o.namespace) && (p.spec?.clusterServiceVersionNames || []).some((n) => new RegExp(String(o.csv || o.name).split(".")[0].replace(/[^\w-]/g, ""), "i").test(n)));
    add({ id: `opfirst:${o.name}`, severity: "blocker", source: "Impact · Operators", title: `Update ${o.name} first`, detail: `${o.version || "installed"} → ${o.action}`, recommendation: `${o.name} follows the platform version and must be updated before OpenShift`, fix: ip ? { mode: "auto", label: "Approve its update", ops: [{ op: "approve-installplan", namespace: ip.metadata.namespace, name: ip.metadata.name }], command: `oc patch installplan ${ip.metadata.name} -n ${ip.metadata.namespace} --type merge -p '{"spec":{"approved":true}}'` } : { mode: "guided", label: "Open guided steps", steps: [`oc get subscription -n ${o.namespace || "<namespace>"}`, `Set the channel to one for ${String(rec.targetVersion).split(".").slice(0, 2).join(".")}`, "Approve the InstallPlan and wait for the CSV to succeed"] } });
  }

  // ── applications ──
  const deployments = items(data.deployments), statefulsets = items(data.statefulsets), pdbs = items(data.pdbs);
  for (const a of rec.apps?.blocks || []) {
    const pdb = pdbs.find((p) => p.metadata?.namespace === a.namespace && p.metadata?.name === a.name);
    const target = pdb && deployments.find((d) => d.metadata?.namespace === a.namespace && matches(pdb.spec?.selector, d.spec?.template?.metadata?.labels || {}));
    const reps = target?.spec?.replicas ?? 1;
    add({
      id: `pdb:${a.namespace}/${a.name}`, severity: "drain", source: "Impact · Applications",
      title: `PDB ${a.name} allows 0 disruptions${target ? ` · ${target.metadata.name} has ${reps} replica${reps === 1 ? "" : "s"}` : ""}`, detail: `${a.namespace} · ${a.effect}`,
      recommendation: target ? `Run one more replica of ${target.metadata.name} for the window so the drain can evict one` : "Relax the budget for the window (maxUnavailable: 1) or add a replica",
      fix: target ? { mode: "window", label: `Scale ${target.metadata.name} to ${reps + 1} for the window`, ops: [{ op: "scale", kind: "Deployment", namespace: a.namespace, name: target.metadata.name, replicas: reps + 1, restoreTo: reps }], command: `oc scale deploy/${target.metadata.name} -n ${a.namespace} --replicas=${reps + 1}`, restore: `back to ${reps} after the post-upgrade check` } : { mode: "guided", label: "Open guided steps", steps: [`oc get pdb ${a.name} -n ${a.namespace} -o yaml`, "Lower minAvailable or set maxUnavailable: 1 for the window, restore after"] },
      alt: { mode: "accept", label: "Accept a stalled drain" },
    });
  }
  for (const a of rec.apps?.outages || []) {
    const callers = a.callers?.length ? ` · callers: ${a.callers.slice(0, 4).join(", ")}` : "";
    if (a.problem === "single-replica") {
      const isDep = a.kind === "Deployment";
      add({
        id: `app:${a.namespace}/${a.name}`, severity: "impact", source: "Impact · Applications",
        title: `${a.name} runs 1 replica — short outage while its node drains`, detail: `${a.namespace} · ${a.kind}${a.node ? ` on ${a.node}` : ""}${callers}`,
        recommendation: isDep ? "Scale to 2 for the window: no outage, restored to 1 afterwards" : "A one-member StatefulSet (often a database) cannot be scaled safely — plan the short outage with its owner",
        fix: isDep ? { mode: "window", label: "Scale to 2 for the window", ops: [{ op: "scale", kind: "Deployment", namespace: a.namespace, name: a.name, replicas: 2, restoreTo: 1 }], command: `oc scale deploy/${a.name} -n ${a.namespace} --replicas=2`, restore: "back to 1 after the post-upgrade check" } : { mode: "accept", label: "Accept the short outage" },
        alt: isDep ? { mode: "accept", label: "Accept the short outage" } : null,
      });
    } else if (a.problem === "quorum") {
      add({ id: `app:${a.namespace}/${a.name}:quorum`, severity: "drain", source: "Impact · Applications", title: `${a.name}: quorum at risk`, detail: `${a.namespace} · ${a.effect}${callers}`, recommendation: "Spread the members across nodes before the window (pod anti-affinity), so one drain never takes a majority", fix: { mode: "guided", label: "Open guided steps", steps: [`Add podAntiAffinity (topologyKey kubernetes.io/hostname) to ${a.namespace}/${a.name}`, "Delete one member at a time on the crowded node so it reschedules elsewhere", "Re-check"] }, alt: { mode: "accept", label: "Accept the risk" } });
    } else {
      add({ id: `app:${a.namespace}/${a.name}:local`, severity: "impact", source: "Impact · Applications", title: `${a.name} uses local storage`, detail: `${a.namespace} · ${a.effect}${callers}`, recommendation: "It stops until its node is back; plan the gap, or move the data to a CSI volume later", fix: { mode: "accept", label: "Accept the gap" } });
    }
  }

  // ── VMs ──
  for (const v of rec.vm?.blocks || []) {
    add({
      id: `vm:${v.namespace}/${v.name}:blocks`, severity: "drain", source: "Impact · VMs",
      title: `VM ${v.name} must live-migrate but cannot — the drain would wait`, detail: `${v.namespace}${v.node ? ` · on ${v.node}` : ""} · ${v.label}: ${v.why}`,
      recommendation: `Stop it during the window and start it after the post-upgrade check (planned downtime), or fix the cause: ${v.option}`,
      fix: { mode: "window", label: "Stop it in the window", ops: [{ op: "vm-stop", namespace: v.namespace, name: v.name, when: "upgrade-start", restore: "vm-start" }], command: `virtctl stop ${v.name} -n ${v.namespace}   # at the start of the upgrade`, restore: "started again after the post-upgrade check" },
      alt: { mode: "guided", label: "Fix the cause", steps: [v.option] },
    });
  }
  for (const v of rec.vm?.restart || []) {
    const config = v.reason === "EvictionStrategy";
    add({
      id: `vm:${v.namespace}/${v.name}:restart`, severity: "impact", source: "Impact · VMs",
      title: `VM ${v.name} will restart`, detail: `${v.namespace}${v.node ? ` · on ${v.node}` : ""} · ${v.label || "cannot live-migrate"}${v.why ? `: ${v.why}` : ""}${v.os ? ` · ${v.os}` : ""}`,
      recommendation: config ? "It could live-migrate but its eviction strategy says shut down. Set evictionStrategy: LiveMigrate on the VM (takes effect from its next start); for this window, plan one restart." : `Plan a short restart in the window with the VM owner${v.option ? `; to avoid it next time: ${v.option}` : ""}`,
      fix: { mode: "accept", label: "Plan restart in window" },
      alt: { mode: "guided", label: config ? "Set LiveMigrate" : "Avoid next time", steps: config ? [`oc patch vm ${v.name} -n ${v.namespace} --type merge -p '{"spec":{"template":{"spec":{"evictionStrategy":"LiveMigrate"}}}}'`, "Applies from the VM's next start"] : [v.option || "Move its disks to ReadWriteMany storage"] },
    });
  }
  for (const m of rec.vm?.stuck || []) {
    add({ id: `vmim:${m.namespace}/${m.name}`, severity: "drain", source: "Impact · VMs", title: `Migration ${m.name} stuck in ${m.phase}`, detail: `${m.namespace} · VM ${m.vmi || "?"}`, recommendation: "Cancel it; KubeVirt retries the migration when the node drains", fix: { mode: "auto", label: "Cancel the migration", ops: [{ op: "cancel-migration", namespace: m.namespace, name: m.name }], command: `oc delete vmim ${m.name} -n ${m.namespace}` } });
  }
  if (rec.vm?.room && !rec.vm.room.enough) {
    add({ id: "vm:room", severity: "impact", source: "Impact · VMs", title: "Not enough free memory for live migration", detail: `Draining ${rec.vm.room.worstNode} needs ${rec.vm.room.needGi} GiB; the other workers have ${rec.vm.room.freeGi} GiB free`, recommendation: "Free capacity before the window (stop non-critical VMs, add a worker), or some VMs will wait or restart", fix: { mode: "guided", label: "Open guided steps", steps: ["Stop or shrink non-critical VMs for the window", "Or add a worker node before the window"] }, alt: { mode: "accept", label: "Accept" } });
  }

  // ── quota headroom: a full quota refuses the replacement of an evicted pod, and the drain stalls ──
  const appNs = new Set([...items(data.deployments), ...items(data.statefulsets)].map((w) => w.metadata?.namespace).filter((n) => n && !SYSTEM_NS.test(n)));
  const tight = fullQuotas(items(data.quotas)).filter((q) => appNs.has(q.namespace));
  if (tight.length) {
    add({
      id: "quota:headroom", severity: "blocker", source: "Pre-check · Quota headroom",
      title: `Quota headroom: ${new Set(tight.map((q) => q.namespace)).size} namespace${new Set(tight.map((q) => q.namespace)).size === 1 ? "" : "s"} would refuse replacement pods`,
      detail: tight.slice(0, 6).map((q) => `${q.namespace} ${q.resource} ${q.used}/${q.hard}`).join(" · "),
      recommendation: "Raise them for the window so evicted pods can be recreated during the drain; they are restored after the post-upgrade check",
      fix: { mode: "window", label: "Raise for the window", ops: tight.slice(0, 10).map((q) => ({ op: "raise-quota", namespace: q.namespace, name: q.name, resource: q.resource, value: raised(q.resource, q.hard), restoreTo: q.hard })), command: tight.slice(0, 4).map((q) => `oc patch resourcequota ${q.name} -n ${q.namespace} --type merge -p '{"spec":{"hard":{"${q.resource}":"${raised(q.resource, q.hard)}"}}}'`).join("\n"), restore: "restored after the post-upgrade check" },
      alt: { mode: "accept", label: "Accept the risk" },
    });
  }

  // ── etcd backup: found (a CronJob or OADP backup in the last 24 h) or confirmed by a person ──
  const backup = detectEtcdBackup(data);
  if (!backup && !rec.backup) {
    add({
      id: "etcd:backup", severity: "warning", source: "Pre-check · etcd backup",
      title: "etcd backup not found in the last 24 h",
      detail: "Looked for: a successful etcd backup CronJob and OADP (Velero) backups. OpenShift cannot be downgraded; an etcd backup is the last-resort recovery for a failed control plane.",
      recommendation: "Run /usr/local/bin/cluster-backup.sh on one control-plane node (oc debug node/<master>), then confirm the path here",
      fix: { mode: "confirm-backup", label: "Confirm backup path…" },
      alt: { mode: "guided", label: "Open guided steps", steps: ["oc debug node/<control-plane-node>", "chroot /host", "/usr/local/bin/cluster-backup.sh /home/core/assets/backup", "Copy the snapshot off the node, then confirm the path here"] },
    });
  }

  // ── certificates ──
  for (const c of certs?.certs || []) {
    if (c.status !== "blocker" && c.status !== "warning") continue;
    add({
      id: `cert:${c.id}`, severity: c.status === "blocker" ? "blocker" : "warning", source: "Health check · Certificates", kind: "certificate", certId: c.id,
      title: `${c.used?.[0]?.label || `Certificate ${c.namespace}/${c.name}`} ${c.daysLeft < 0 ? "has expired" : `expires in ${c.daysLeft} day${c.daysLeft === 1 ? "" : "s"}`}`,
      detail: `${c.sans?.[0] || c.subject} · issued by ${c.issuerOrg || c.issuer} · ${c.owner.label}${c.why ? ` · ${c.why}` : ""}`,
      recommendation: c.recommendation,
      fix: { mode: "procure", label: c.action === "renew-cert-manager" ? "Renew" : c.action === "refresh-external-secret" ? "Refresh" : "Procure / renew", certId: c.id },
      tag: c.owner.kind === "manual" ? `procured externally · ${c.issuerOrg || c.issuer}` : c.owner.label,
    });
  }

  const order = { blocker: 0, drain: 1, impact: 2, warning: 3 };
  out.sort((a, b) => order[a.severity] - order[b.severity]);
  return out;
}

/** Keep decisions across a re-run: an item fixed or accepted before stays so if it is still the same item. */
export function carryDecisions(items, previous = []) {
  const byId = new Map(previous.map((p) => [p.id, p]));
  return items.map((it) => {
    const p = byId.get(it.id);
    if (!p) return it;
    if (p.status === "accepted") return { ...it, status: "accepted", accepted: p.accepted };
    if (p.status === "scheduled") return { ...it, status: "scheduled", scheduled: p.scheduled };
    if (p.status === "fixed") return { ...it, status: "open", previouslyFixed: p.fixed }; // still found: the fix did not hold
    return it;
  });
}

/** Verdict and score from the open items. */
export function verdictFrom(items, rec) {
  const open = (s) => items.filter((i) => i.severity === s && i.status === "open").length;
  const b = open("blocker"), d = open("drain"), im = open("impact"), w = open("warning");
  const verdict = b ? "blocked" : d ? "fix_first" : (im || items.some((i) => ["accepted", "scheduled"].includes(i.status))) ? "ready_with_impact" : "ready";
  const score = Math.max(0, Math.min(100, Math.round(100 - 25 * b - 10 * d - Math.min(30, 3 * im) - Math.min(10, w))));
  const fixable = items.filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open" && ["auto", "window", "procure"].includes(i.fix?.mode)).length;
  const headline = {
    blocked: `Fix first — ${b + d} blocker${b + d === 1 ? "" : "s"}${fixable ? `, ${fixable} fixable here` : ""}`,
    fix_first: `Fix ${d} item${d === 1 ? "" : "s"} first — ${d === 1 ? "it would" : "they would"} stall the node drain${fixable ? ` · ${fixable} fixable here` : ""}`,
    ready_with_impact: "Ready to upgrade, with planned impact",
    ready: "Ready to upgrade: no VM or application impact found",
  }[verdict];
  return { verdict, score, headline, counts: { blocker: b, drain: d, impact: im, warning: w, fixable } };
}

export const isSystemNs = (ns) => SYSTEM_NS.test(ns || "");

/** A recent etcd backup the cluster shows: a CronJob that succeeded or an OADP backup, within `hours`. */
export function detectEtcdBackup(data, { now = Date.now(), hours = 24 } = {}) {
  const within = (t) => t && now - Date.parse(t) < hours * 3600_000;
  const cj = items(data.cronjobs).find((c) => /etcd/i.test(c.metadata?.name || "") && /backup|snapshot/i.test(c.metadata?.name || "") && within(c.status?.lastSuccessfulTime));
  if (cj) return { kind: "cronjob", name: `${cj.metadata.namespace}/${cj.metadata.name}`, at: cj.status.lastSuccessfulTime };
  const vb = items(data.veleroBackups).filter((b) => b.status?.phase === "Completed" && within(b.status?.completionTimestamp)).sort((a, b) => Date.parse(b.status.completionTimestamp) - Date.parse(a.status.completionTimestamp))[0];
  if (vb) return { kind: "oadp", name: vb.metadata.name, at: vb.status.completionTimestamp };
  return null;
}
