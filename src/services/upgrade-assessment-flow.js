/**
 * Upgrade assessment flow: run → save → raise change → follow approval → re-run.
 *
 * Dependencies are passed in so the flow can be tested without a cluster or
 * ServiceNow. index.js wires the real ones (cluster-aware GET, the 22-point
 * preflight, the knowledge graph, the ServiceNow client, chat history).
 */

import { collectImpactData, buildAssessment, diffAssessments, impactText, vmCsv, appCsv, reportHtml } from "./upgrade-impact.js";
import * as STORE from "./upgrade-assessment-store.js";
import { buildItems, carryDecisions, verdictFrom, detectEtcdBackup } from "./upgrade-blockers.js";
import { collectCertData, buildCertInventory } from "./cert-inventory.js";

/** The unified list drives the verdict; the text fields the change and report read follow it. */
function applyItems(rec, its) {
  const v = verdictFrom(its, rec);
  const open = its.filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open");
  return {
    ...rec, items: its, ...v,
    blockers: its.filter((i) => i.severity === "blocker" && i.status === "open").map((i) => i.title),
    drainBlockers: its.filter((i) => i.severity === "drain" && i.status === "open").map((i) => i.title),
    doFirst: [
      ...open.map((i) => `${i.title}: ${i.recommendation || i.fix?.label || ""}`.trim()),
      ...its.filter((i) => i.status === "scheduled" || (i.status === "fixed" && i.fix?.mode === "window")).map((i) => `${i.fix.label} (${i.fix.restore || "temporary"})`),
      ...its.filter((i) => i.severity === "impact" && i.status === "open").map((i) => `Decide: ${i.title} — ${i.recommendation}`),
    ].slice(0, 30),
  };
}

/** Chat token for an assessment card. The card loads the live record by ID, so its status stays current. */
export const assessmentToken = (rec) => `@@UPGRADE_ASSESSMENT|${JSON.stringify({ id: rec.id, cluster: rec.cluster, targetVersion: rec.targetVersion }).replace(/@@/g, "@ @")}@@`;

/** Run the impact assessment against the live cluster and save it. */
export async function runAssessment({ cluster = "local", targetVersion, fromVersion = "", conversationId = null, auto = null, by = null,
  get, preflight, callersFor = null, store = STORE, now = Date.now } = {}) {
  if (!targetVersion) throw Object.assign(new Error("A target version is required"), { status: 400 });
  if (!fromVersion) {
    const cv = await get("/apis/config.openshift.io/v1/clusterversions/version").catch(() => null);
    fromVersion = cv?.status?.desired?.version || cv?.status?.history?.[0]?.version || "";
  }
  const [pf, data, certData] = await Promise.all([
    preflight(targetVersion, fromVersion || undefined).catch((e) => ({ error: e.message, summary: { total: 0, pass: 0, warning: 0, fail: 0 }, checks: [], allOLMOperators: [] })),
    collectImpactData(get),
    collectCertData(get).catch(() => null),
  ]);
  // First pass without callers, then ask the graph only about the apps that matter (keeps it fast).
  let rec = buildAssessment({ cluster, fromVersion, targetVersion, preflight: pf, data, now: now() });
  if (callersFor && rec.apps.affected.length) {
    const callers = {};
    await Promise.all(rec.apps.affected.filter((a) => a.kind !== "PodDisruptionBudget").slice(0, 20).map(async (a) => {
      try { callers[`${a.namespace}/${a.name}`] = (await callersFor(a.namespace, a.name)) || []; } catch { /* graph may not know it */ }
    }));
    rec = buildAssessment({ cluster, fromVersion, targetVersion, preflight: pf, data, callers, now: now() });
  }
  if (pf.error) rec.platform.error = pf.error;
  rec.platform.checks = (pf.checks || []).map((c) => ({ category: c.category, status: c.status, details: c.details || "" }));
  const prev = (await store.listAssessments({ cluster, limit: 50 })).find((a) => a.targetVersion === targetVersion && a.status === "current");
  const approvedBase = prev ? await store.getAssessment(prev.id) : null;
  const certs = certData ? buildCertInventory(certData, { now: now(), windowAt: approvedBase?.change?.plannedStart || null }) : null;
  rec.backupDetected = detectEtcdBackup(data);
  if (approvedBase?.backup) rec.backup = approvedBase.backup;
  let its = buildItems(rec, { data, preflight: pf, certs });
  if (approvedBase?.items) its = carryDecisions(its, approvedBase.items);
  rec = applyItems(rec, its);
  if (certs) rec.certs = { checked: certs.checked, platform: certs.platform, blockers: certs.blockers.length, warnings: certs.warnings.length, list: certs.certs.slice(0, 80) };
  if (approvedBase) {
    rec.changes = diffAssessments(approvedBase, rec);
    // Window changes and their state carry over to the re-check.
    if (approvedBase.windowChanges?.length) rec.windowChanges = approvedBase.windowChanges;
  }
  return store.saveAssessment({ ...rec, conversationId: conversationId || approvedBase?.conversationId || null, auto, by });
}

/** ServiceNow change state → what the card shows. */
export function changeStatusOf(record = {}) {
  const state = String(record.state ?? ""), approval = String(record.approval ?? "");
  const labels = { "-5": "New", "-4": "Assess", "-3": "Authorize", "-2": "Scheduled", "-1": "Implement", "0": "Review", "3": "Closed", "4": "Cancelled" };
  let status = "pending";
  if (approval === "rejected" || state === "4") status = "rejected";
  else if (state === "3") status = "closed";
  else if (approval === "approved" || state === "-1" || state === "-2") status = "approved";
  return { status, state: labels[state] || state || "New", approval: approval || null, plannedStart: record.start_date || null, plannedEnd: record.end_date || null };
}

export const RISK_REASON_MIN = 15;

/**
 * Raise the ServiceNow change with the impact written in and the report attached.
 * A blocked assessment can still go to the change board when someone accepts the
 * risk: `acceptRisk = { reason, acknowledged: true }`. Who, when, why and the
 * blockers they accepted are recorded on the assessment, in the change and in
 * the audit trail; the change goes in as high risk, marked RISK ACCEPTED.
 */
export async function raiseChange(id, { snow = null, who = "operator", startDate = "", endDate = "", acceptRisk = null, store = STORE, now = Date.now } = {}) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Assessment not found"), { status: 404 });
  // A change saved locally is sent to ServiceNow as soon as ServiceNow is reachable.
  if (rec.change?.number && rec.change.status !== "rejected" && !(rec.change.status === "local" && snow?.configured)) return rec;
  const at = new Date(now()).toISOString();
  let riskAccepted = null;
  const openBlockers = (rec.items || []).filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open").map((i) => i.title);
  if (rec.verdict === "blocked") {
    const reason = String(acceptRisk?.reason || "").trim();
    if (!acceptRisk || acceptRisk.acknowledged !== true || reason.length < RISK_REASON_MIN) {
      const list = openBlockers.length ? openBlockers : rec.blockers || [];
      throw Object.assign(new Error(`The pre-check found ${list.length} blocker${list.length === 1 ? "" : "s"}. To raise the change anyway, accept the risk and give a reason (at least ${RISK_REASON_MIN} characters).`), { status: 409, code: "risk_acceptance_required", blockers: list });
    }
    riskAccepted = { by: who, at, reason: reason.slice(0, 1000), blockers: (openBlockers.length ? openBlockers : rec.blockers || []).slice(0, 20) };
  }
  const text = impactText(rec) + (riskAccepted ? [
    "", "RISK ACCEPTED — the pre-check did not pass",
    `Accepted by ${riskAccepted.by} at ${riskAccepted.at}`,
    `Reason: ${riskAccepted.reason}`,
    "Blockers accepted:", ...riskAccepted.blockers.map((b) => `- ${b}`),
    "Note: for a minor upgrade, OpenShift itself refuses to start while an operator reports Upgradeable=False; that needs the vendor fix or an explicit force at execution, which is a separate decision.",
  ].join("\n") : "");
  if (!snow?.configured) {
    // Not locked: a local change is not an open change.
    return store.updateAssessment(id, { change: { number: `LOCAL-${rec.id}`, sysId: null, status: "local", state: "Saved locally (ServiceNow not connected)", raisedBy: who, raisedAt: at, updatedAt: at, riskAccepted } });
  }
  const risk = riskAccepted || rec.verdict === "fix_first" ? "high" : (rec.vm.restart.length || rec.apps.outages.length) ? "moderate" : "low";
  const created = await snow.create({
    shortDescription: `${riskAccepted ? "[RISK ACCEPTED] " : ""}Upgrade ${rec.cluster} OpenShift ${rec.fromVersion} → ${rec.targetVersion} (${rec.id})`,
    description: text,
    justification: `Keep the cluster on a supported, patched release. Impact assessed by TCS Agentic AI (${rec.id}, score ${rec.score}).${riskAccepted ? ` The pre-check did not pass; risk accepted by ${riskAccepted.by}: ${riskAccepted.reason}` : ""}`,
    implementationPlan: [...rec.doFirst.map((d, i) => `${i + 1}. ${d}`), `${rec.doFirst.length + 1}. Upgrade ${rec.fromVersion} → ${rec.targetVersion} (control plane, then workers one at a time)`, `${rec.doFirst.length + 2}. Verify version, operators and nodes; re-run the assessment`].join("\n"),
    backoutPlan: "OpenShift does not support version downgrade. If the upgrade fails: stop and investigate with Red Hat support; restore etcd from the pre-upgrade backup only for a failed control plane. Restarted VMs and applications return on their own when their node is back.",
    testPlan: "Cluster version shows the target; all cluster operators Available and not Degraded; all nodes Ready; the VMs listed above running; the applications listed above serving.",
    risk, impact: rec.apps.outages.length || rec.vm.restart.length ? "2" : "3",
    startDate, endDate,
  });
  const r = created?.result || created || {};
  const change = { number: r.number || null, sysId: r.sys_id || null, ...changeStatusOf(r), raisedBy: who, raisedAt: at, updatedAt: at, attached: [], riskAccepted };
  if (change.sysId && snow.attach) {
    for (const [name, type, body] of [[`${rec.id}-assessment.html`, "text/html", reportHtml({ ...rec, change })], [`${rec.id}-vm-impact.csv`, "text/csv", vmCsv(rec)], [`${rec.id}-app-impact.csv`, "text/csv", appCsv(rec)]]) {
      try { await snow.attach("change_request", change.sysId, name, type, Buffer.from(body)); change.attached.push(name); } catch { /* the change exists; attachments are a bonus */ }
    }
  }
  return store.updateAssessment(id, { change, locked: rec.locked || { by: "system", at, reason: `Change ${change.number || ""} raised` } });
}

/** Star / unstar for one user (each user has their own stars). */
export async function setStar(id, who, on = true, { store = STORE } = {}) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Assessment not found"), { status: 404 });
  const set = new Set(rec.starredBy || []);
  if (on) set.add(who); else set.delete(who);
  return store.updateAssessment(id, { starredBy: [...set] });
}

/**
 * Lock protects an assessment from removal. Anyone with write access can lock;
 * the person who locked it or an administrator can unlock. An assessment whose
 * change is still open is locked by the system and only an administrator can unlock it.
 */
export async function setLock(id, who, on = true, { isAdmin = false, reason = "", store = STORE, now = Date.now } = {}) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Assessment not found"), { status: 404 });
  if (on) {
    if (rec.locked) return rec;
    return store.updateAssessment(id, { locked: { by: who, at: new Date(now()).toISOString(), reason: String(reason || "").slice(0, 300) || null } });
  }
  if (!rec.locked) return rec;
  if (!effectiveLock(rec)) return store.updateAssessment(id, { locked: null, unlocked: { by: who, at: new Date(now()).toISOString() } });
  const changeOpen = rec.change && ["pending", "approved"].includes(rec.change.status);
  if (!isAdmin && (rec.locked.by !== who || changeOpen)) {
    throw Object.assign(new Error(changeOpen ? `Locked while change ${rec.change.number} is open; only an administrator can unlock it` : `Locked by ${rec.locked.by}; only they or an administrator can unlock it`), { status: 403 });
  }
  return store.updateAssessment(id, { locked: null, unlocked: { by: who, at: new Date(now()).toISOString() } });
}

/**
 * The lock that really holds. A change saved only locally (ServiceNow not
 * reachable from where it was raised) is not an open change, so its automatic
 * lock does not hold; a person's lock and a running upgrade always do.
 */
export function effectiveLock(rec = {}) {
  const l = rec.locked;
  if (!l) return null;
  if (l.by === "system" && rec.change?.status === "local" && !rec.execution?.startedAt) return null;
  return l;
}

/** Remove an assessment. A locked one cannot be removed until it is unlocked. */
export async function removeAssessment(id, who, { store = STORE } = {}) {
  const rec = await store.getAssessment(id);
  if (!rec) throw Object.assign(new Error("Assessment not found"), { status: 404 });
  if (rec.execution?.startedAt && !rec.validation?.done) throw Object.assign(new Error(`${rec.id}: the upgrade is running; it can be removed after the post-upgrade check`), { status: 409, code: "running" });
  if (effectiveLock(rec)) throw Object.assign(new Error(`${rec.id} is locked${rec.locked.by === "system" ? ` (change ${rec.change?.number || ""} raised)` : ` by ${rec.locked.by}`}; unlock it first`), { status: 409, code: "locked" });
  await store.deleteAssessment(id);
  return rec;
}

/** Re-read the change from ServiceNow and persist its status. */
export async function refreshChange(id, { getRecord, store = STORE, now = Date.now } = {}) {
  const rec = await store.getAssessment(id);
  if (!rec?.change?.sysId || !getRecord) return rec;
  const got = await getRecord("change_request", rec.change.sysId).catch(() => null);
  const r = got?.result || got;
  if (!r) return rec;
  const next = { ...rec.change, ...changeStatusOf(r), updatedAt: new Date(now()).toISOString() };
  if (next.status === rec.change.status && next.state === rec.change.state && next.plannedStart === rec.change.plannedStart) return rec;
  return store.updateAssessment(id, { change: next });
}

/**
 * Which current assessments should be re-run now:
 *   before-window — the change is approved (or pending) and its window opens within `beforeHours`;
 *                   runs once per assessment.
 *   new-version   — a newer patch of the same minor appeared in the channel.
 */
export function dueReruns(list, { now = Date.now(), beforeHours = 24, updates = {} } = {}) {
  const due = [];
  for (const a of list) {
    if (a.status !== "current") continue;
    if (a.execution?.startedAt) continue; // the upgrade is running or done: no re-check
    const ch = a.change;
    if (ch && ["approved", "pending"].includes(ch.status) && ch.plannedStart && a.auto !== "before-window") {
      const start = Date.parse(String(ch.plannedStart).replace(" ", "T") + (/[zZ+]/.test(ch.plannedStart) ? "" : "Z"));
      if (Number.isFinite(start) && start > now && start - now <= beforeHours * 3600_000) due.push({ id: a.id, cluster: a.cluster, targetVersion: a.targetVersion, reason: "before-window" });
    }
    const avail = updates[a.cluster] || [];
    const [maj, min, pat] = String(a.targetVersion).split(".").map(Number);
    const newer = avail.map((v) => String(v)).filter((v) => { const [x, y, z] = v.split(".").map(Number); return x === maj && y === min && z > pat; })
      .sort((p, q) => Number(q.split(".")[2]) - Number(p.split(".")[2]))[0];
    if (newer && !(ch && ["approved", "pending"].includes(ch.status)) && !list.some((b) => b.cluster === a.cluster && b.targetVersion === newer)) due.push({ id: a.id, cluster: a.cluster, targetVersion: newer, reason: "new-version" });
  }
  return due;
}

/**
 * Answer a follow-up question from the open assessment, or null to let the chat carry on.
 * Only names and topics that are in the report are answered, so nothing is invented.
 */
export function answerFromAssessment(rec, message = "") {
  const q = String(message).toLowerCase();
  const src = `\n\n_From ${rec.id} (${rec.cluster} → ${rec.targetVersion})._`;
  const vm = (rec.vm?.all || []).find((v) => v.name && new RegExp(`\\b${v.name.toLowerCase().replace(/[-.]/g, "[-.]")}\\b`).test(q));
  if (vm) {
    if (vm.outcome === "migrate") return `**${vm.name}** live-migrates to another node when ${vm.node || "its node"} drains, with no downtime (eviction strategy ${vm.strategy}).${src}`;
    return `**${vm.name}** (${vm.namespace}, on ${vm.node || "?"}) ${vm.outcome === "blocks" ? "**blocks the node drain**" : "**will restart**"} during the upgrade: ${vm.why || vm.label}.${vm.outcome === "blocks" ? " Its eviction strategy is LiveMigrate, so the eviction is refused and the upgrade waits until someone acts." : " It is shut down and started again on another node."}\n\n**Option:** ${vm.option || "Review before the window."}${src}`;
  }
  const app = (rec.apps?.affected || []).find((a) => a.name && new RegExp(`\\b${a.name.toLowerCase().replace(/[-.]/g, "[-.]")}\\b`).test(q));
  if (app) return `**${app.name}** (${app.namespace}${app.node ? `, on ${app.node}` : ""}): **${app.label}**. ${app.effect}.${app.callers?.length ? ` Called by: ${app.callers.slice(0, 5).join(", ")}.` : ""}\n\n**Suggested fix:** ${app.fix}${src}`;
  const op = (rec.operators?.rows || []).find((o) => o.name && q.includes(String(o.name).toLowerCase()));
  if (op) return `**${op.name}** ${op.version ? `(${op.version}) ` : ""}— ${op.status === "update-first" ? "update it **before** the platform upgrade" : op.status}: ${op.action}.\n\nOrder: ${rec.operators.order.join(" → ")}${src}`;
  if (/\b(window|how long|duration|downtime)\b/.test(q) && rec.window) return `Window needed (estimate): **${Math.floor(rec.window.totalMin / 60)} h ${rec.window.totalMin % 60} min** — control plane ~${rec.window.controlPlaneMin} min (no application outage), worker roll ~${rec.window.workerRollMin} min (${rec.window.workers} nodes, one at a time), plus ${rec.window.contingencyMin} min contingency.${src}`;
  if (/\b(do first|before|prerequisite|pre-?req)\b/.test(q) && rec.doFirst?.length) return `Before the upgrade:\n${rec.doFirst.map((d, i) => `${i + 1}. ${d}`).join("\n")}${src}`;
  return null;
}

/** The chat message posted for an automatic re-run. */
export function rerunMessage(rec, reason) {
  const ch = rec.changes || [];
  const fresh = ch.filter((c) => c.kind === "new").length, fixed = ch.filter((c) => c.kind === "fixed").length;
  const why = reason === "before-window" ? `Re-assessed before the change window${rec.change?.number ? ` (${rec.change.number})` : ""}` : `New version ${rec.targetVersion} is available`;
  return `**${why}.** ${rec.supersedes ? `Compared with ${rec.supersedes}: ` : ""}${fresh} new risk${fresh === 1 ? "" : "s"}, ${fixed} item${fixed === 1 ? "" : "s"} fixed.\n\n${assessmentToken(rec)}`;
}
