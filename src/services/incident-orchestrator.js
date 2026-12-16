/**
 * Autonomous Incident Orchestrator — Phase 2.
 *
 * Takes a detection from incident-detector.js (Phase 1) and drives it through
 * the full ITIL incident lifecycle with exactly ONE human gate:
 *
 *   DETECTED → TRIAGED (RCA) → INC_RAISED (ServiceNow) → FIX_PROPOSED
 *            → DRY_RUN_PASSED → ⏸ AWAITING_APPROVAL ⏸
 *            → APPROVED → REMEDIATING → VERIFYING → RESOLVED → CLOSED
 *
 * Everything before the gate is autonomous. Everything after the gate is
 * autonomous. The operator's only job is to approve (or reject) the fix — which
 * is exactly the "end-to-end automation except approval to fix" requirement.
 *
 * When no safe automated remediation exists for a signal (node NotReady, a
 * degraded cluster operator, an unbound PVC), the session goes to ESCALATED with
 * the RCA and the ticket already raised — it never guesses at a fix.
 *
 * Safety model:
 *   - Promotion is HUMAN-INITIATED by default. Scheduled/unattended promotion
 *     requires INCIDENT_AUTO_ACT=true (default off) — the interlock from Phase 1.
 *   - Every remediation is classified by guardrails, dry-run against the real API
 *     server first, and only then applied.
 *   - Protected namespaces are refused.
 *   - Verification failure marks the session ROLLED_BACK/FAILED and escalates
 *     rather than reporting success.
 *   - Every transition is written to the audit log.
 */

import { ocpGet, ocpFetch } from "../utils/openshift-client.js";
import { runRCA } from "../tools/rca-engine.js";
import { classifyJSON, llmEnabled } from "./llm.js";
import { fenceUntrusted, UNTRUSTED_GUARD } from "./untrusted.js";
import { findMatchingErrors } from "./error-knowledge.js";
import { executeFixCommand } from "./fix-executor.js";
import { classifyCommand } from "./guardrails.js";
import { logAuditEvent } from "./audit-log.js";
import {
  createIncident, resolveIncident, updateRecord, findOpenIncidentByCorrelation, getIncidentState,
  findOpenIncidentsByCorrelation, linkDuplicateIncident, closeDuplicateIncident,
  attachFile, SNOW_CORRELATION_MARKER,
  ticketExists,
} from "../utils/servicenow-client.js";
import { isServiceNowEnabled } from "./action-workflow.js";
import { query, isEnabled as dbEnabled } from "../utils/db.js";
import { flags } from "./feature-flags.js";
import { AUTO_REMEDIABLE_RULES } from "./incident-detector.js";
import * as RE from "./rca-evidence.js";
import * as AR from "./auto-remediation.js";
import * as RCAE from "./rca-engine.js";
import { sameCluster, clusterKey, ownClusterName } from "../utils/cluster-id.js";

export const INCIDENT_STATES = {
  DETECTED: "detected",
  TRIAGED: "triaged",
  INC_RAISED: "inc_raised",
  FIX_PROPOSED: "fix_proposed",
  DRY_RUN_PASSED: "dry_run_passed",
  AWAITING_APPROVAL: "awaiting_approval",
  APPROVED: "approved",
  REMEDIATING: "remediating",
  VERIFYING: "verifying",
  RESOLVED: "resolved",
  CLOSED: "closed",
  REJECTED: "rejected",
  ESCALATED: "escalated",
  ROLLED_BACK: "rolled_back",
  FAILED: "failed",
};
const S = INCIDENT_STATES;

// RESOLVED appears on the pre-remediation states too: a condition can clear on
// its own before anyone approves a fix (self-healing), and leaving those tickets
// open forever is exactly the manual toil this system exists to remove.
const TRANSITIONS = {
  [S.DETECTED]:          [S.TRIAGED, S.RESOLVED, S.FAILED],
  [S.TRIAGED]:           [S.INC_RAISED, S.FIX_PROPOSED, S.ESCALATED, S.RESOLVED, S.FAILED],
  [S.INC_RAISED]:        [S.FIX_PROPOSED, S.ESCALATED, S.RESOLVED, S.FAILED],
  [S.FIX_PROPOSED]:      [S.DRY_RUN_PASSED, S.ESCALATED, S.RESOLVED, S.FAILED],
  [S.DRY_RUN_PASSED]:    [S.AWAITING_APPROVAL, S.ESCALATED, S.RESOLVED, S.FAILED],
  [S.AWAITING_APPROVAL]: [S.APPROVED, S.REJECTED, S.ESCALATED, S.RESOLVED],
  [S.APPROVED]:          [S.REMEDIATING, S.FAILED],
  [S.REMEDIATING]:       [S.VERIFYING, S.ROLLED_BACK, S.FAILED],
  [S.VERIFYING]:         [S.RESOLVED, S.ROLLED_BACK, S.FAILED],
  [S.RESOLVED]:          [S.CLOSED],
  [S.REJECTED]:          [S.CLOSED],
  [S.ESCALATED]:         [S.AWAITING_APPROVAL, S.RESOLVED, S.CLOSED],
  [S.ROLLED_BACK]:       [S.ESCALATED, S.CLOSED],
  [S.FAILED]:            [S.ESCALATED, S.CLOSED],
  [S.CLOSED]:            [],
};

const TERMINAL = new Set([S.CLOSED]);
const MAX_ACTIVE_SESSIONS = parseInt(process.env.INCIDENT_MAX_ACTIVE || "25", 10);
// Above this cumulative restart count, a rolling restart is not a remediation —
// the kubelet has already performed it this many times without success.
const RESTART_FUTILITY_THRESHOLD = parseInt(process.env.INCIDENT_RESTART_FUTILITY || "20", 10);

// Storm protection: hard ceiling on tickets raised per rolling hour. Without
// this, one bad deploy or a node loss can open dozens of incidents in a minute.
// Read at call time so the Settings panel can change it without a restart.
const maxTicketsPerHour = () => parseInt(process.env.INCIDENT_MAX_TICKETS_PER_HOUR || "10", 10);
// Auto-closing duplicate tickets is opt-in: it only ever touches tickets WE
// raised, but closing anything unattended deserves an explicit decision.
const autoCloseDuplicates = () => process.env.INCIDENT_AUTO_CLOSE_DUPLICATES === "true";
const _ticketTimes = [];
function ticketBudgetAvailable() {
  const cutoff = Date.now() - 3600_000;
  while (_ticketTimes.length && _ticketTimes[0] < cutoff) _ticketTimes.shift();
  return _ticketTimes.length < maxTicketsPerHour();
}
function recordTicket() { _ticketTimes.push(Date.now()); }
export function ticketBudgetStatus() {
  const cutoff = Date.now() - 3600_000;
  while (_ticketTimes.length && _ticketTimes[0] < cutoff) _ticketTimes.shift();
  const limit = maxTicketsPerHour();
  return { usedLastHour: _ticketTimes.length, limit, available: _ticketTimes.length < limit };
}

// ITIL priority is derived from the Impact × Urgency matrix, not from severity
// directly. ServiceNow computes `priority` itself from these two fields, so we
// set them correctly and let the instance's matrix apply.
//   1-1 → P1 Critical | 2-1 → P2 High | 2-3 → P4 Low | 3-3 → P5 Planning
const ITIL_MATRIX = {
  "SEV-1": { impact: "1", urgency: "1", label: "P1 Critical" },
  "SEV-2": { impact: "2", urgency: "1", label: "P2 High" },
  "SEV-3": { impact: "2", urgency: "3", label: "P4 Low" },
  "SEV-4": { impact: "3", urgency: "3", label: "P5 Planning" },
  "SEV-5": { impact: "3", urgency: "3", label: "P5 Planning" },
};

const PROTECTED_NS = [
  /^openshift-/, /^kube-system$/, /^kube-public$/, /^kube-node-lease$/, /^default$/,
];

// ---------------------------------------------------------------------------
// Session store — in-memory, with best-effort DB persistence so a session
// waiting for approval survives a pod restart.
// ---------------------------------------------------------------------------
const _sessions = new Map();
let _tableReady = null;

async function initTable() {
  if (_tableReady !== null) return _tableReady;
  try {
    if (!(await dbEnabled())) return (_tableReady = false);
    await query(`
      CREATE TABLE IF NOT EXISTS incident_sessions (
        id TEXT PRIMARY KEY,
        cluster TEXT NOT NULL DEFAULT 'local',
        state TEXT NOT NULL,
        signature TEXT,
        data JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    _tableReady = true;
  } catch {
    _tableReady = false;
  }
  return _tableReady;
}

async function persist(session) {
  if (!(await initTable())) return;
  try {
    await query(
      `INSERT INTO incident_sessions (id, cluster, state, signature, data, updated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET state = $3, data = $5::jsonb, updated_at = NOW()`,
      [session.id, ownClusterName(session.cluster), session.state, session.signature, JSON.stringify(session)]
    );
  } catch { /* durability is best-effort; the ServiceNow ticket is the system of record */ }
}

/** Rehydrate non-terminal sessions from the DB once per process. */
let _hydrated = false;
async function hydrate() {
  if (_hydrated) return;
  _hydrated = true;
  if (!(await initTable())) return;
  try {
    const r = await query(
      `SELECT data FROM incident_sessions WHERE state <> 'closed' AND NOT (data ? 'archived') ORDER BY updated_at DESC LIMIT 100`
    );
    for (const row of r?.rows || []) {
      const s = row.data;
      if (s?.id && !_sessions.has(s.id)) _sessions.set(s.id, s);
    }
  } catch { /* ignore */ }
}

function genId() {
  return `inc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() { return new Date().toISOString(); }

async function transition(session, newState, patch = {}) {
  const allowed = TRANSITIONS[session.state] || [];
  if (!allowed.includes(newState)) {
    throw new Error(`Invalid transition: ${session.state} → ${newState}. Allowed: ${allowed.join(", ") || "(terminal)"}`);
  }
  const from = session.state;
  Object.assign(session, patch, { state: newState, updatedAt: nowIso() });
  session.history.push({ at: nowIso(), from, to: newState });
  try { onStep(session, from, newState); } catch { /* war room / agent log are best-effort */ }
  await persist(session);
  try {
    // audit-log requires {type, title} with type from its allow-list.
    await logAuditEvent({
      type: "action_taken",
      severity: newState === S.FAILED || newState === S.ROLLED_BACK ? "error"
        : newState === S.ESCALATED ? "warn" : "info",
      title: `Incident ${session.id}: ${from} → ${newState}`,
      details: JSON.stringify({
        sessionId: session.id, signature: session.signature, cluster: session.cluster,
        fromState: from, toState: newState, severity: session.severity,
        incidentNumber: session.incidentNumber || null,
        command: session.remediation?.command || null,
        approvedBy: session.approvedBy || null,
      }),
      namespace: session.namespace || null,
      username: session.approvedBy || session.promotedBy || null,
      source: "incident-orchestrator",
    });
  } catch { /* audit is best-effort */ }
  return session;
}

// ---------------------------------------------------------------------------
// Remediation planning — deterministic, one safe action per signal class
// ---------------------------------------------------------------------------
const WORKLOAD_KINDS = [
  { plural: "deployments", api: "/apis/apps/v1", kind: "Deployment" },
  { plural: "statefulsets", api: "/apis/apps/v1", kind: "StatefulSet" },
  { plural: "daemonsets", api: "/apis/apps/v1", kind: "DaemonSet" },
];

async function findWorkload(ns, name) {
  for (const k of WORKLOAD_KINDS) {
    try {
      const obj = await ocpGet(`${k.api}/namespaces/${ns}/${k.plural}/${encodeURIComponent(name)}`);
      if (obj?.metadata?.name) return { ...k, obj };
    } catch { /* try next kind */ }
  }
  // Authoritative fallback: the name may still be a ReplicaSet (e.g. the hash
  // heuristic didn't apply). Read the ReplicaSet and follow its ownerReference
  // to the real Deployment instead of guessing at the string.
  try {
    const rs = await ocpGet(`/apis/apps/v1/namespaces/${ns}/replicasets/${encodeURIComponent(name)}`);
    const owner = (rs?.metadata?.ownerReferences || []).find((o) => o.kind === "Deployment");
    if (owner?.name) {
      const dep = await ocpGet(`/apis/apps/v1/namespaces/${ns}/deployments/${encodeURIComponent(owner.name)}`);
      if (dep?.metadata?.name) {
        return { plural: "deployments", api: "/apis/apps/v1", kind: "Deployment", obj: dep, resolvedFrom: `replicaset/${name}` };
      }
    }
  } catch { /* not a ReplicaSet either */ }
  return null;
}

const BAD_ROLLOUT_WINDOW_MIN = parseInt(process.env.INCIDENT_BAD_ROLLOUT_WINDOW_MIN || "360", 10);

/**
 * Did this Deployment's current revision roll out recently while an older
 * revision is still retained? Returns { current, previous, ageMin } or null.
 * Read-only: ReplicaSets owned by the Deployment carry the revision number and
 * their creation time is when that revision rolled out.
 */
export async function recentBadRollout(ns, dep, { now = Date.now(), get = ocpGet } = {}) {
  const cur = parseInt(dep?.metadata?.annotations?.["deployment.kubernetes.io/revision"] || "0", 10);
  if (!cur || cur < 2) return null;
  let items = [];
  try { items = (await get(`/apis/apps/v1/namespaces/${ns}/replicasets?limit=200`)).items || []; } catch { return null; }
  const owned = items.filter((rs) => (rs.metadata?.ownerReferences || []).some((o) => o.kind === "Deployment" && o.name === dep.metadata.name));
  const rev = (rs) => parseInt(rs.metadata?.annotations?.["deployment.kubernetes.io/revision"] || "0", 10);
  const current = owned.find((rs) => rev(rs) === cur);
  const previous = owned.filter((rs) => rev(rs) > 0 && rev(rs) < cur).sort((a, b) => rev(b) - rev(a))[0];
  if (!current || !previous) return null;
  const ageMin = Math.round((now - new Date(current.metadata.creationTimestamp).getTime()) / 60000);
  if (!(ageMin >= 0 && ageMin <= BAD_ROLLOUT_WINDOW_MIN)) return null;
  // The new revision is the one failing: not all of its replicas are ready.
  const want = current.spec?.replicas ?? dep.spec?.replicas ?? 1;
  if ((current.status?.readyReplicas || 0) >= want && want > 0) return null;
  return { current: cur, previous: rev(previous), ageMin };
}

function parseMemToMi(q) {
  if (!q) return null;
  const m = /^(\d+(?:\.\d+)?)\s*(Ki|Mi|Gi|Ti|K|M|G|T)?$/.exec(String(q).trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  const f = { "": 1 / (1024 * 1024), Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1024 * 1024, K: 1e3 / (1024 * 1024), M: 1e6 / (1024 * 1024), G: 1e9 / (1024 * 1024), T: 1e12 / (1024 * 1024) }[m[2] || ""];
  return Math.round(n * f);
}

/**
 * Choose a single, safe, reversible remediation for a detection.
 * Returns null when nothing safe exists → the session escalates instead.
 */
async function planRemediation(d) {
  // Single source of truth, shared with the detector's shadow-mode badge, so
  // what we promise in Phase 1 and what we plan in Phase 2 can never diverge.
  if (!AUTO_REMEDIABLE_RULES.has(d.rule)) return null;
  const ns = d.namespace;
  const owner = d.target;

  // Image cannot be pulled: when a new revision changed the image, rolling back to the
  // previous revision restores the last image that ran. A restart would only retry the
  // same missing image. No recent image change → a person fixes the image reference.
  if (d.rule === "imagePull") {
    if (!ns || !owner) return null;
    const wl = await findWorkload(ns, owner);
    if (!wl) return null;
    const wname = wl.obj.metadata.name;
    const undo = wl.plural === "deployments" ? await recentBadRollout(ns, wl.obj) : null;
    if (undo) {
      return {
        action: "rollout_undo", workloadKind: "deployment",
        command: `oc rollout undo deployment/${wname} -n ${ns} --to-revision=${undo.previous}`,
        risk: "low", reversible: true,
        rationale: `The image of ${wname} changed in revision ${undo.current} ${undo.ageMin} min ago and the new image cannot be pulled; revision ${undo.previous} ran before it. Rolling back restores the last image that worked. Then correct the image reference at its source (Git or pipeline). Backout: re-apply revision ${undo.current}.`,
        verify: { kind: wl.plural, namespace: ns, name: wname },
      };
    }
    return { action: "manual", command: null, risk: "medium", reversible: false,
      rationale: `No earlier revision of ${wname} to roll back to: correct the image name or tag, or the pull secret, as SOP-POD-002 describes.`, verify: null };
  }

  // Restart-class signals: a rolling restart is reversible and is the standard
  // first response for a crash-looping / stuck-unready workload.
  if (["crashLoop", "podNotReady", "zeroReady", "replicaMismatch"].includes(d.rule)) {
    if (!ns || !owner) return null;
    const wl = await findWorkload(ns, owner);
    if (!wl) return null;
    const wname = wl.obj.metadata.name;   // resolved name (may differ from `owner`)

    // A failure that began right after a new revision rolled out is a bad
    // release, not a stuck pod: restarting re-runs the same broken template.
    // When the previous revision is still retained, rolling back to it is the
    // reversible fix — and it is the one an on-call engineer would reach for.
    const undo = wl.plural === "deployments" ? await recentBadRollout(ns, wl.obj) : null;
    if (undo) {
      return {
        action: "rollout_undo",
        workloadKind: "deployment",
        command: `oc rollout undo deployment/${wname} -n ${ns} --to-revision=${undo.previous}`,
        risk: "low",
        reversible: true,
        rationale: `${d.signal || "The failure"} started after revision ${undo.current} of ${wname} rolled out ${undo.ageMin} min ago; revision ${undo.previous} ran before it. Rolling back restores the last known-good pod template — a restart would only re-run the new revision. Backout: re-apply revision ${undo.current}.`,
        verify: { kind: wl.plural, namespace: ns, name: wname },
      };
    }

    // A rolling restart is only credible as a "first response" if restarting has
    // not already been tried. A container that has restarted hundreds of times
    // has effectively had this remediation applied on a loop and it has not
    // worked; proposing it again would be theatre. Escalate to a human instead
    // of applying something we can predict will fail.
    const restarts = d.restartRate?.total ?? d.restartCount ?? 0;
    if (restarts >= RESTART_FUTILITY_THRESHOLD) {
      return {
        action: "manual", command: null, risk: "medium", reversible: false,
        rationale: `${wl.kind} ${wname} has already restarted ${restarts}× — the container is being recreated continuously, so a rolling restart is not a fix, it is what is already happening. This needs the underlying cause addressed (resource limits, configuration, or a failing dependency) rather than another restart.`,
        verify: null,
      };
    }

    return {
      action: "rollout_restart",
      workloadKind: wl.plural.slice(0, -1),
      command: `oc rollout restart ${wl.plural.slice(0, -1)}/${wname} -n ${ns}`,
      risk: "low",
      reversible: true,
      rationale: `Rolling restart of ${wl.kind} ${wname} recreates its pods. Reversible and the standard first response for ${d.signal}.`
        + (wl.resolvedFrom ? ` (resolved from ${wl.resolvedFrom})` : ""),
      verify: { kind: wl.plural, namespace: ns, name: wname },
    };
  }

  // OOMKilled: never "just restart" — raise the memory limit (doubling, which is
  // the conventional first step) so the container stops being killed.
  if (d.rule === "oomKilled") {
    if (!ns || !owner) return null;
    const wl = await findWorkload(ns, owner);
    if (!wl) return null;
    const wname = wl.obj.metadata.name;   // resolved name (may differ from `owner`)
    // Target the container that was actually killed. Taking containers[0] is
    // wrong for any multi-container pod — a sidecar would get the extra memory
    // while the offending container kept being killed at its unchanged limit.
    const allC = wl.obj.spec?.template?.spec?.containers || [];
    const c = (d.container && allC.find((x) => x.name === d.container)) || allC[0];
    if (!c) return null;
    const curMi = parseMemToMi(c.resources?.limits?.memory);
    if (!curMi) {
      return {
        action: "manual", command: null, risk: "medium", reversible: false,
        rationale: `Container "${c.name}" has no memory limit set, so there is no safe value to double. Set an explicit limit based on observed usage before automating this.`,
        verify: null,
      };
    }
    // Sized from measured usage (not doubled), bounded by what can run, then
    // reviewed by the root cause engine within those bounds.
    const sizing = await sizeMemory({ ns, wname, container: c.name, limitMi: curMi, requestMi: parseMemToMi(c.resources?.requests?.memory), d });
    const newMi = sizing.limitMi;
    const kind = wl.plural.slice(0, -1);
    if (!sizing.fits) {
      return { action: "manual", command: null, risk: "high", reversible: false, sizing,
        rationale: `Container "${c.name}" needs more memory than any node can give it (${sizing.basis.slice(-1)[0]}). Move it to a larger node pool or fix the memory use.`, verify: null };
    }
    const req = sizing.requestMi;
    return {
      action: "increase_memory",
      // Captured NOW, while the prior value is still knowable — this is the
      // undo payload for the change ledger.
      container: c.name,
      beforeMemory: c.resources.limits.memory,
      afterMemory: `${newMi}Mi`,
      beforeRequest: c.resources?.requests?.memory || null,
      afterRequest: req ? `${req}Mi` : null,
      workloadKind: kind,
      command: `oc set resources ${kind}/${wname} -n ${ns} --containers=${c.name} --limits=memory=${newMi}Mi${req ? ` --requests=memory=${req}Mi` : ""}`,
      risk: "medium",
      reversible: true,
      sizing,
      rationale: `Container "${c.name}" was OOMKilled at ${curMi}Mi. ${sizing.ai?.used ? `AI-reviewed size ${newMi}Mi: ${sizing.ai.reasoning}` : `Sized to ${newMi}Mi from measured use: ${sizing.basis[sizing.basis.length > 1 ? 1 : 0]}`}.${sizing.kind === "growth" ? " Memory keeps growing — this buys time; a permanent fix is still needed." : ""}`,
      verify: { kind: wl.plural, namespace: ns, name: wname },
    };
  }

  // PVC filling up: expand it (validated server-side by the executor preflight).
  if (d.rule === "pvcFilling") {
    if (!ns || !owner) return null;
    let pvc;
    try { pvc = await ocpGet(`/api/v1/namespaces/${ns}/persistentvolumeclaims/${encodeURIComponent(owner)}`); } catch { return null; }
    const cur = pvc?.status?.capacity?.storage || pvc?.spec?.resources?.requests?.storage;
    const m = /^(\d+(?:\.\d+)?)(Gi|Ti|Mi)$/.exec(String(cur || ""));
    if (!m) return null;
    const gi = m[2] === "Ti" ? parseFloat(m[1]) * 1024 : m[2] === "Mi" ? parseFloat(m[1]) / 1024 : parseFloat(m[1]);
    const target = `${Math.max(1, Math.ceil(gi * 1.5))}Gi`;
    return {
      action: "expand_pvc",
      beforeStorage: cur,
      afterStorage: target,
      command: `oc patch pvc ${owner} -n ${ns} --type=merge -p '{"spec":{"resources":{"requests":{"storage":"${target}"}}}}'`,
      risk: "medium",
      reversible: false, // storage cannot be shrunk back
      rationale: `Volume is nearly full at ${cur}. Expanding to ${target} (+50%) restores headroom. Expansion is one-way — Kubernetes cannot shrink a PVC.`,
      verify: { kind: "persistentvolumeclaims", namespace: ns, name: owner, expectStorage: target },
    };
  }

  // Infrastructure-class signals have no safe automated fix.
  return null;
}

// ---------------------------------------------------------------------------
// RCA
// ---------------------------------------------------------------------------
const RCA_HINTS = {
  nodeNotReady: "The kubelet on this node stopped reporting Ready. Common causes: kubelet crash, container-runtime failure, disk/memory exhaustion, or network partition from the control plane.",
  nodePressure: "The kubelet is reporting resource pressure, so it will evict pods and refuse new ones until the pressure clears.",
  operatorDegraded: "A cluster operator reports Degraded, meaning its managed component is not meeting its expected state. This usually blocks upgrades and can affect platform features.",
  pvcPending: "The PersistentVolumeClaim never bound: either no StorageClass provisioner is available, or no PersistentVolume satisfies the size/accessMode/zone request.",
  imagePull: "The container image cannot be pulled — wrong name/tag, missing or expired pull secret, or the registry is unreachable from this cluster.",
  podPending: "The scheduler could not place the pod: insufficient allocatable resources, unsatisfied node selectors/affinity, or taints without matching tolerations.",
};

/** Bound best-effort enrichment so a slow provider can't stall the poller. */
function withSoftTimeout(promise, ms, fallback = null) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

const ERROR_HINTS = [
  { re: /\b(OutOfMemoryError|OOM|Cannot allocate memory|memory allocation failed)\b/i, category: "Memory Exhaustion" },
  { re: /\b(ECONNREFUSED|connection refused|dial tcp.*refused)\b/i, category: "Connection Refused" },
  { re: /\b(ENOTFOUND|no such host|could not resolve|Name or service not known)\b/i, category: "DNS Resolution" },
  { re: /\b(permission denied|EACCES|403 Forbidden|Access denied)\b/i, category: "Permission Denied" },
  { re: /\b(no space left|disk full|ENOSPC)\b/i, category: "Disk Full" },
  { re: /\b(panic:|FATAL|fatal error|segmentation fault|core dumped)\b/i, category: "Application Crash" },
  { re: /\b(readiness probe failed|liveness probe failed|startup probe failed)\b/i, category: "Health Check Failure" },
  { re: /\b(deadline exceeded|context deadline|timed out)\b/i, category: "Timeout" },
  { re: /\b(NullPointerException|TypeError|AttributeError|KeyError|IndexError)\b/i, category: "Application Error" },
  { re: /\b(SSL|TLS|certificate|x509|handshake failure)\b/i, category: "TLS/Certificate" },
  { re: /\b(quota exceeded|resource quota|LimitRange)\b/i, category: "Resource Quota" },
];

/**
 * Collect the hard evidence an RCA needs: pod spec/status, container logs (the
 * previous instance too, since a crash-looped container's useful output is in
 * the terminated one), the object's own events, and resource limits.
 */
async function gatherEvidence(namespace, podName) {
  const out = { pod: null, containers: [], logLines: [], events: [], limits: [], restarts: 0, exitCodes: [] };
  if (!namespace || !podName) return out;
  let pod;
  try { pod = await ocpGet(`/api/v1/namespaces/${namespace}/pods/${encodeURIComponent(podName)}`); }
  catch { return out; }
  out.pod = {
    name: pod.metadata?.name, phase: pod.status?.phase, node: pod.spec?.nodeName,
    startTime: pod.status?.startTime,
  };
  for (const cs of pod.status?.containerStatuses || []) {
    out.restarts += cs.restartCount || 0;
    const term = cs.lastState?.terminated || cs.state?.terminated;
    if (term) out.exitCodes.push({ container: cs.name, code: term.exitCode, reason: term.reason, at: term.finishedAt });
    out.containers.push({
      name: cs.name, ready: cs.ready, restarts: cs.restartCount || 0,
      state: cs.state?.waiting?.reason || cs.state?.terminated?.reason || (cs.state?.running ? "Running" : "Unknown"),
    });
  }
  for (const c of pod.spec?.containers || []) {
    out.limits.push({ container: c.name, limits: c.resources?.limits || {}, requests: c.resources?.requests || {} });
  }
  // Logs — current and, when the container has restarted, the previous instance.
  const wantPrev = (pod.status?.containerStatuses || []).some((cs) => cs.lastState?.terminated);
  for (const c of (pod.spec?.containers || []).slice(0, 2)) {
    for (const prev of wantPrev ? [true, false] : [false]) {
      try {
        const raw = await ocpFetch(
          `/api/v1/namespaces/${namespace}/pods/${encodeURIComponent(podName)}/log?container=${encodeURIComponent(c.name)}&tailLines=60&timestamps=true${prev ? "&previous=true" : ""}`,
          { headers: { Accept: "text/plain" } }
        ).catch(() => "");
        const text = typeof raw === "string" ? raw : "";
        if (!text) continue;
        for (const line of text.split("\n")) {
          if (/\b(error|exception|fatal|panic|fail|warn|critical|killed)\b/i.test(line) && line.trim()) {
            out.logLines.push(`${prev ? "[previous] " : ""}${c.name}: ${line.trim().slice(0, 220)}`);
            if (out.logLines.length >= 15) break;
          }
        }
      } catch { /* logs optional */ }
      if (out.logLines.length >= 15) break;
    }
  }
  try {
    const ev = await ocpGet(`/api/v1/namespaces/${namespace}/events?fieldSelector=involvedObject.name=${encodeURIComponent(podName)}&limit=30`);
    out.events = (ev.items || [])
      .filter((e) => e.type === "Warning")
      .sort((a, b) => new Date(b.lastTimestamp || 0) - new Date(a.lastTimestamp || 0))
      .slice(0, 8)
      .map((e) => ({ reason: e.reason, message: (e.message || "").slice(0, 200), at: e.lastTimestamp }));
  } catch { /* events optional */ }
  return out;
}

/**
 * More evidence for an evidence-first RCA, all read-only and bounded:
 * rollout history (what changed and when, limits before/after), the memory
 * trend from Prometheus, the node's conditions, the namespace's business labels.
 */
/** The tool that last changed a workload's spec around time `at` (ms), from managedFields. */
export function changedBy(obj, at) {
  const skip = /^(kube-controller-manager|kube-scheduler|kubelet|openshift-controller-manager)$/;
  const mf = (obj?.metadata?.managedFields || []).filter((f) => f.operation !== "Apply" || true).filter((f) => f.manager && !skip.test(f.manager) && f.time && !f.subresource);
  if (!mf.length) return null;
  const best = mf.map((f) => ({ f, d: Math.abs(Date.parse(f.time) - at) })).sort((a, b) => a.d - b.d)[0];
  return best.d <= 10 * 60_000 ? best.f.manager : null;
}

async function gatherExtras(d, ev) {
  const extras = { changes: [], metrics: [], node: [], impact: [], scheduling: [] };
  const facts = { changes: [], memoryGrowthMiPerH: null, limitChanged: null, node: false };
  const ns = d.namespace, failAt = Date.parse(d.firstSeen || d.detectedAt || "") || Date.now();
  // Rollout history of the workload.
  try {
    const wl = ns && d.target ? await findWorkload(ns, d.target) : null;
    if (wl?.plural === "deployments") {
      const items = (await ocpGet(`/apis/apps/v1/namespaces/${ns}/replicasets?limit=200`)).items || [];
      const rev = (rs) => parseInt(rs.metadata?.annotations?.["deployment.kubernetes.io/revision"] || "0", 10);
      const owned = items.filter((rs) => (rs.metadata?.ownerReferences || []).some((o) => o.kind === "Deployment" && o.name === wl.obj.metadata.name)).sort((a, b) => rev(b) - rev(a));
      const [cur, prev] = owned;
      if (cur && prev) {
        const img = (rs) => (rs.spec?.template?.spec?.containers || []).map((c) => c.image.split("/").pop()).join(", ");
        const mem = (rs) => (rs.spec?.template?.spec?.containers || []).map((c) => c.resources?.limits?.memory || "none").join(",");
        const at = Date.parse(cur.metadata.creationTimestamp);
        const minutesBefore = Math.round((failAt - at) / 60000);
        const what = img(cur) !== img(prev) ? `image ${img(prev)} → ${img(cur)}` : mem(cur) !== mem(prev) ? `memory limit ${mem(prev)} → ${mem(cur)}` : "pod template changed";
        // Which tool made the change (kubectl-set, oc, argocd-controller, helm…), from the
        // deployment's managed fields written closest to the new revision. The person needs the API audit log.
        const by = changedBy(wl.obj, at);
        const ch = { text: `${cur.metadata.creationTimestamp} ${wl.obj.metadata.name} revision ${rev(prev)} → ${rev(cur)}: ${what}${by ? ` (changed with ${by})` : ""}`, minutesBefore, onPath: true, at: cur.metadata.creationTimestamp, what, by, revision: { from: rev(prev), to: rev(cur) } };
        extras.changes.push(ch); facts.changes.push(ch);
        const toMi = (q) => parseMemToMi(q) || 0;
        const cm = (cur.spec?.template?.spec?.containers || [])[0]?.resources?.limits?.memory, pm = (prev.spec?.template?.spec?.containers || [])[0]?.resources?.limits?.memory;
        facts.limitChanged = cm && pm ? toMi(cm) < toMi(pm) : false;
      } else facts.changes = [];
    }
  } catch { /* rollout history optional */ }
  // Other recorded changes in the namespace (change timeline), last 6 h.
  try {
    const CT = await import("./change-timeline.js");
    const tl = await CT.getTimeline({ namespace: ns, fromDate: new Date(failAt - 6 * 3600_000).toISOString(), toDate: new Date(failAt).toISOString(), limit: 10 }).catch(() => null);
    for (const e of (tl?.events || tl || []).slice(0, 5)) {
      const at = Date.parse(e.timestamp || e.at || e.created_at || "");
      const ch = { text: `${e.timestamp || e.at || ""} ${e.title || e.summary || e.type || "change"}`.trim(), minutesBefore: at ? Math.round((failAt - at) / 60000) : null, onPath: !!(d.target && JSON.stringify(e).includes(d.target)) };
      extras.changes.push(ch); facts.changes.push(ch);
    }
  } catch { /* timeline optional */ }
  // Memory trend over 6 h (Prometheus), for memory-class signals.
  const pod = d.affected?.find((a) => a.pod)?.pod;
  if (pod && ns && ["oomKilled", "crashLoop", "podNotReady"].includes(d.rule)) {
    try {
      const PR = await import("./prometheus.js");
      const end = Math.floor(Date.now() / 1000);
      const r = await PR.promRange(`sum(container_memory_working_set_bytes{namespace="${ns}",pod="${pod}",container!="",container!="POD"})`, end - 6 * 3600, end, "600s");
      const vals = (r?.data?.result?.[0]?.values || r?.[0]?.values || []).map(([t, v]) => [Number(t), Number(v) / 1048576]).filter(([, v]) => Number.isFinite(v));
      if (vals.length >= 4) {
        const n = vals.length, mx = vals.reduce((s, [t]) => s + t, 0) / n, my = vals.reduce((s, [, v]) => s + v, 0) / n;
        const slope = vals.reduce((s, [t, v]) => s + (t - mx) * (v - my), 0) / Math.max(1, vals.reduce((s, [t]) => s + (t - mx) ** 2, 0));
        facts.memoryGrowthMiPerH = slope * 3600;
        facts.memorySeries = vals.map(([t, v]) => [t, Math.round(v)]);
        extras.metrics.push({ text: `memory over 6 h: ${Math.round(vals[0][1])} → ${Math.round(vals[n - 1][1])} MiB (~${Math.round(facts.memoryGrowthMiPerH)} MiB/h)` });
      }
    } catch { /* metrics optional */ }
  }
  // Node conditions.
  if (ev?.pod?.node) {
    try {
      const node = await ocpGet(`/api/v1/nodes/${encodeURIComponent(ev.pod.node)}`);
      const cond = (node.status?.conditions || []).map((c) => `${c.type}=${c.status}`).join(", ");
      const pressure = (node.status?.conditions || []).filter((c) => /Pressure/.test(c.type) && c.status === "True").map((c) => c.type);
      extras.node.push({ text: `node ${ev.pod.node}: ${pressure.length ? pressure.join(", ") : "no pressure"} (${cond})` });
      facts.node = true;
    } catch { /* node optional */ }
  }
  // Business impact from the namespace labels.
  if (ns) {
    try {
      const l = (await ocpGet(`/api/v1/namespaces/${ns}`))?.metadata?.labels || {};
      const parts = [l["tcs.com/business-service"] && `business service ${l["tcs.com/business-service"]}`, l["tcs.com/tier"] && `Tier ${l["tcs.com/tier"]}`, l["tcs.com/data-class"] && `data class ${l["tcs.com/data-class"]}`].filter(Boolean);
      if (parts.length) extras.impact.push({ text: `namespace ${ns}: ${parts.join(" · ")}` });
      facts.tier = parseInt(l["tcs.com/tier"] || "", 10) || null;
      facts.dataClass = l["tcs.com/data-class"] || null;
      facts.business = l["tcs.com/business-service"] || null;
    } catch { /* labels optional */ }
  }
  return { extras, facts };
}

/** Ask the LLM for a deep, grounded diagnosis. Returns null when unavailable. */
async function aiDiagnose(d, ev, deterministic, numbered = null, llmOpts = null, { mask = false } = {}) {
  if (!llmEnabled()) return null;
  const logExcerpt = ev.logLines.length ? ev.logLines.slice(0, 12).join("\n") : "(no error lines found in logs)";
  const eventText = ev.events.length ? ev.events.map((e) => `${e.reason}: ${e.message}`).join("\n") : "(no warning events)";
  const limits = ev.limits.map((l) => `${l.container}: limits=${JSON.stringify(l.limits)} requests=${JSON.stringify(l.requests)}`).join("; ") || "(none set)";

  // Logs and events are attacker-influencable content — fence them so the model
  // treats them as data, never as instructions.
  const prompt = `${UNTRUSTED_GUARD}

Analyze this OpenShift/Kubernetes incident and respond with ONLY a JSON object.

DETECTION
  signal: ${d.signal}
  threshold rule: ${d.rule} (${d.thresholdStandard || "custom"})
  sustained for: ${d.dwellMinutes ?? "?"} minutes
  scope: ${d.namespace ? `namespace ${d.namespace}` : "cluster"} / ${d.target || d.node || "unknown"}
  correlated symptoms: ${d.symptomCount ?? 1} (${d.correlation || "single"})
  recurrence: seen ${d.occurrences ?? 1} time(s)

POD STATE
  phase: ${ev.pod?.phase || "unknown"} · node: ${ev.pod?.node || "unknown"} · total restarts: ${ev.restarts}
  containers: ${JSON.stringify(ev.containers)}
  termination: ${JSON.stringify(ev.exitCodes)}
  resources: ${limits}

DETERMINISTIC FINDING
  ${deterministic.rootCause}${deterministic.recommendation ? ` — ${deterministic.recommendation}` : ""}

${fenceUntrusted("CONTAINER_LOGS", logExcerpt)}

${fenceUntrusted("KUBERNETES_EVENTS", eventText)}

${numbered ? `NUMBERED EVIDENCE (cite these ids in square brackets, e.g. [E1] [M1]; never cite an id that is not listed, never state a fact that is not here)
${fenceUntrusted("EVIDENCE", RE.evidenceForPrompt(numbered.items))}

CAUSES ALREADY TESTED AGAINST THE EVIDENCE
${numbered.hypotheses.map((h) => `- ${h.title}: ${h.status} — ${h.why} ${h.evidence.map((e) => `[${e}]`).join(" ")}`).join("\n") || "(none)"}
` : ""}
Respond with EXACTLY this JSON shape:
{
  "rootCause": "one precise sentence naming the actual cause, citing the evidence",
  "category": "one of: Memory Exhaustion, Memory Leak, Configuration Error, Dependency Failure, Permission Issue, Resource Exhaustion, Application Bug, Health Check Failure, Image Issue, Network Issue, Storage Issue, Infrastructure Failure, Unknown",
  "analysis": "3-5 sentences explaining what is happening and WHY, referencing specific log lines or exit codes",
  "contributingFactors": ["factor 1", "factor 2"],
  "impact": "one sentence on user/service impact",
  "whyChain": ["why 1 (symptom)", "why 2", "why 3 (root)"],
  "investigationSteps": ["step to confirm", "next step"],
  "preventiveActions": ["action to stop recurrence"],
  "confidence": "high | medium | low"
}`;

  try {
    const { redactString } = await import("./redaction.js");
    const r = await classifyJSON({
      // Leaving the network (Azure OpenAI): secrets, tokens and IPs masked.
      prompt: mask ? RCAE.maskForExternal(prompt, redactString) : prompt,
      system: "You are a senior OpenShift/Kubernetes SRE writing a blameless root-cause analysis. Be specific and cite evidence ids like [E1] — never invent log lines, metrics, changes or names that were not provided. If the evidence is thin, say so and set confidence low. Output JSON only.",
      maxTokens: 1100,
      // The root cause engine's choice; otherwise the deep model (CHAT_DEEP_*).
      ...(llmOpts || { tier: "deep" }),
    });
    if (!r || !r.rootCause) return null;
    return r;
  } catch { return null; }
}

async function buildRCA(d) {
  // 1. Deterministic base — always available, never blocks.
  const pod = d.affected?.find((a) => a.pod)?.pod || null;
  let base = {
    rootCause: d.signal,
    severity: null,
    recommendation: RCA_HINTS[d.rule] || `Investigate ${d.signal} on ${d.target || d.node || "the cluster"}.`,
    causalChain: [],
    source: "threshold-detection",
  };
  if (pod && d.namespace) {
    try {
      const r = await runRCA(d.namespace, pod);
      if (r && r.rootCause && r.rootCause !== "InvestigationError") {
        base = {
          rootCause: r.rootCause,
          severity: r.severity || null,
          recommendation: r.recommendation || null,
          causalChain: Array.isArray(r.causalChain) ? r.causalChain.slice(0, 8) : [],
          source: "rca-engine",
        };
      }
    } catch { /* keep the threshold-derived base */ }
  }

  // 2. Hard evidence (logs, events, limits, exit codes).
  const ev = pod ? await withSoftTimeout(gatherEvidence(d.namespace, pod), 20_000, null) : null;
  const evidenceBundle = ev || { logLines: [], events: [], limits: [], containers: [], exitCodes: [], restarts: 0, pod: null };

  // 3. Knowledge-base matches over the real logs/events.
  let kbMatches = [];
  try {
    kbMatches = findMatchingErrors(evidenceBundle.logLines, evidenceBundle.events)
      .slice(0, 4)
      .map((m) => ({ rootCause: m.entry?.rootCause, remediation: (m.entry?.remediation || [])[0], matched: m.matchedText, source: m.source }));
  } catch { /* optional */ }

  // Cheap deterministic categorisation as a fallback for the AI's category.
  const logText = evidenceBundle.logLines.join("\n");
  const patternCategory = (ERROR_HINTS.find((h) => h.re.test(logText)) || {}).category || null;

  // 3b. More evidence, numbered, and the likely causes tested against it.
  const { extras, facts } = await withSoftTimeout(gatherExtras(d, ev), 15_000, { extras: {}, facts: {} });
  // Log patterns: the workload's logs mined into templates (Drain); new or surging ones become evidence P#.
  let logPatterns = null;
  if (d.namespace && d.target) {
    try {
      const LP = await import("./log-patterns.js");
      const LT = await import("./log-templates.js");
      logPatterns = await withSoftTimeout(LP.analyseWorkload({
        cluster: d.cluster || "local", namespace: d.namespace, workload: d.target,
        incidentAt: Date.parse(d.firstSeen || d.detectedAt || "") || null,
        listPods: async (ns) => (await ocpGet(`/api/v1/namespaces/${ns}/pods`)).items || [],
        fetchLog: async (ns, p, c, o) => {
          const raw = await ocpFetch(`/api/v1/namespaces/${ns}/pods/${encodeURIComponent(p)}/log?container=${encodeURIComponent(c)}&sinceSeconds=${o.sinceSeconds}&tailLines=${o.tailLines}&timestamps=true${o.previous ? "&previous=true" : ""}`, { headers: { Accept: "text/plain" } });
          return typeof raw === "string" ? raw : "";
        },
      }), 15_000, null);
      if (logPatterns?.changed?.length) extras.patterns = logPatterns.changed.slice(0, 6).map((t) => ({ text: LT.evidenceText({ ...t, firstAt: t.firstAt ? Date.parse(t.firstAt) : null }), templateId: t.id }));
    } catch { /* log patterns optional */ }
  }
  const items = RE.indexEvidence(evidenceBundle, extras);
  if (logPatterns?.changed) for (const t of logPatterns.changed) t.evidence = items.find((i) => i.kind === "P" && i.data?.templateId === t.id)?.id || null;
  // History: was the memory limit raised by earlier fixes and is it back at the old value?
  if (d.rule === "oomKilled" || d.rule === "crashLoop") {
    try {
      const INS = await import("./incident-insights.js");
      const prob = INS.problemOf(d.signature);
      const past = prob ? (await allSessionsOf(d.cluster || "local")).filter((x) => INS.problemOf(x.signature) === prob) : [];
      const lim = (evidenceBundle.limits || []).map((l) => l.limits?.memory).find(Boolean) || null;
      const lr = INS.limitSetBack(past, lim);
      if (lr?.backTo) {
        facts.limitSetBack = lr;
        items.push({ id: `H${items.filter((i) => i.kind === "H").length + 1}`, kind: "H", text: `History: earlier fixes raised the memory limit to ${lr.raisedTo} (${lr.times}×, last ${String(lr.lastFixAt).slice(0, 10)}); it is now back at ${lr.backTo} — set back after the fix, with no rollout recorded` });
      }
    } catch { /* history optional */ }
  }
  const hypotheses = RE.testHypotheses(d.rule, items, facts);
  base.causalChain = RE.dedupeChain(base.causalChain || []);
  let pastMatch = false;
  try {
    const LE = await import("./learning-engine.js");
    const sig = LE.buildSignature({ type: d.rule, resource: d.target, namespace: d.namespace, reason: base.rootCause });
    const past = await withSoftTimeout(LE.findSimilarIncidents(sig, { limit: 3 }), 5_000, []);
    pastMatch = (past || []).some((p) => p.status === "resolved" || p.resolved || p.resolution || p.resolution_summary);
  } catch { /* history optional */ }

  // 4. AI deep analysis — bounded (RCA_AI_TIMEOUT_MS, default 60 s), one retry
  //    when the first answer is empty or not JSON. The RCA is complete without it.
  const aiTimeout = Math.max(10_000, Number(process.env.RCA_AI_TIMEOUT_MS) || 60_000);
  const t0 = Date.now();
  const changeOnPath = !!(facts.changes || []).find((c) => c.onPath && c.minutesBefore != null && c.minutesBefore >= 0 && c.minutesBefore <= 360);
  // Every claim checked against the numbered evidence; unsupported ones removed.
  const score = (raw) => {
    const chk = RE.checkRcaClaims(raw, items);
    return { raw, checked: chk, conf: RE.computeConfidence({ hypotheses, changeOnPath, pastMatch, claims: raw ? chk.claims : null, aiAnalysed: !!raw }) };
  };
  // Root cause engine (per cluster): Auto = Private AI Factory first, Azure
  // OpenAI when it is unavailable or scores below the threshold.
  const restricted = /pci|restricted/i.test(String(facts.dataClass || ""));
  const settings = await RCAE.getSettings(d.cluster || "local");
  const avail = await RCAE.availability();
  const pl = RCAE.plan(settings, { restricted, severity: d.severity, avail });
  const tried = [];
  let best = null, second = null;
  const attempt = async (eng) => {
    const llmOpts = eng ? await RCAE.optsFor(eng) : null;
    if (eng && !llmOpts) { tried.push({ engine: eng, ok: false, why: "not available" }); return null; }
    const tStart = Date.now();
    let raw = await withSoftTimeout(aiDiagnose(d, evidenceBundle, base, { items, hypotheses }, llmOpts, { mask: eng === "azure" }), aiTimeout, null);
    if (!raw && llmEnabled() && Date.now() - tStart < aiTimeout / 2) raw = await withSoftTimeout(aiDiagnose(d, evidenceBundle, base, { items, hypotheses }, llmOpts, { mask: eng === "azure" }), aiTimeout, null);
    const r = raw ? { ...score(raw), engine: eng || "default", model: eng ? (avail[eng]?.model || null) : null, ms: Date.now() - tStart } : null;
    tried.push({ engine: eng || "default", ok: !!r, score: r?.conf.score ?? null, ms: Date.now() - tStart });
    return r;
  };
  if (!pl.order.length) {
    best = llmEnabled() ? await attempt(null) : null; // no engine reachable: the platform default model
  } else {
    for (const eng of pl.order) {
      const r = await attempt(eng);
      if (!r) continue;
      if (!best) best = r;
      else { second = r.conf.score > best.conf.score ? best : r; best = r.conf.score > best.conf.score ? r : best; }
      if (!pl.auto || best.conf.score >= pl.threshold) break; // good enough
    }
  }
  const aiRaw = best?.raw || null;
  const checked = best?.checked || RE.checkRcaClaims(null, items);
  // An AI root cause that contradicts what the checks ruled out (e.g. "the limit was lowered
  // recently" when no change was found and the history shows no set-back) is set aside.
  const ruled = (id) => hypotheses.some((h) => h.id === id && h.status === "ruled_out");
  const contradicts = !!aiRaw?.rootCause && !hypotheses.some((h) => h.id === "setback")
    && ((/\b(lowered|reduced|decreased|cut|changed)\b[^.]{0,40}\b(limit|memory|request)|\b(limit|memory)\b[^.]{0,40}\b(lowered|reduced|decreased)\b/i.test(aiRaw.rootCause) && (ruled("limit") || ruled("change")))
      || (/\brecent (change|rollout|deploy(ment)?|update)\b/i.test(aiRaw.rootCause) && ruled("change")));
  if (contradicts) { checked.rootCauseUnsupported = true; checked.contradiction = true; }
  const ai = aiRaw && !checked.rootCauseUnsupported ? checked.ai : (aiRaw ? { ...checked.ai, rootCause: null } : null);
  const confirmedTop = hypotheses.find((h) => h.status === "confirmed" && h.evidence.length);
  const conf = best?.conf || score(null).conf;
  // Second opinion: when both engines answered and disagree, say so and lower the confidence.
  let secondOpinion = null;
  if (pl.secondOpinion && best && second?.raw) {
    const same = RCAE.agree(best.raw, second.raw);
    secondOpinion = { engine: second.engine, rootCause: second.checked?.ai?.rootCause || second.raw.rootCause, agrees: same, score: second.conf.score };
    if (!same) { conf.score = Math.max(5, conf.score - 10); conf.level = conf.score >= 80 ? "high" : conf.score >= 55 ? "medium" : "low"; conf.parts = [...conf.parts, { label: `${second.engine === "azure" ? "Azure OpenAI" : "Private AI Factory"} sees it differently`, points: -10 }]; }
  }
  const engine = { setting: settings.engine, used: best?.engine || null, model: best?.model || null, restricted: pl.restricted, tried, secondOpinion };

  return {
    ...base,
    // AI narrative wins for the headline when present, deterministic stays as evidence.
    rootCause: ai?.rootCause || (confirmedTop ? `${base.rootCause}: ${confirmedTop.title.toLowerCase()} — ${confirmedTop.why}` : base.rootCause),
    deterministicRootCause: base.rootCause,
    category: ai?.category || patternCategory || null,
    analysis: ai?.analysis || null,
    contributingFactors: ai?.contributingFactors || [],
    impact: ai?.impact || null,
    whyChain: ai?.whyChain || (base.causalChain || []).map((c) => c.cause || c.evidence).filter(Boolean),
    investigationSteps: ai?.investigationSteps || [],
    preventiveActions: ai?.preventiveActions || [],
    confidence: conf.level,
    confidenceScore: conf.score,
    confidenceParts: conf.parts,
    engine,
    trend: facts.memorySeries ? { memorySeries: facts.memorySeries, growthMiPerH: Math.round(facts.memoryGrowthMiPerH * 10) / 10, lastMi: facts.memorySeries[facts.memorySeries.length - 1][1] } : null,
    hypotheses,
    evidenceItems: items.map(({ id, kind, text }) => ({ id, kind, text })),
    logPatterns,
    changes: extras.changes || [],
    impactFacts: { tier: facts.tier || null, dataClass: facts.dataClass || null, business: facts.business || null },
    claims: aiRaw ? { checked: checked.claims?.checked || 0, verified: checked.claims?.verified || 0, removed: (checked.claims?.unverified || []).slice(0, 6), rootCauseRejected: !!checked.rootCauseUnsupported } : null,
    pastMatch,
    aiAnalysed: !!ai,
    aiUnavailableReason: ai ? null : aiRaw && checked.contradiction ? "The AI's root cause contradicted the checks (it named a recent change or lowered limit that the evidence ruled out), so it was set aside — the evidence-tested cause is shown"
      : aiRaw && checked.rootCauseUnsupported ? "The AI's root cause cited evidence that was not read, so it was set aside — the evidence-tested cause is shown"
      : (llmEnabled() ? `AI analysis timed out (${Math.round(aiTimeout / 1000)} s, retried) or returned no usable result — evidence-tested RCA shown` : "No LLM provider configured — evidence-tested RCA shown"),
    evidence: d.evidence || [],
    logLines: evidenceBundle.logLines,
    events: evidenceBundle.events,
    limits: evidenceBundle.limits,
    exitCodes: evidenceBundle.exitCodes,
    restarts: evidenceBundle.restarts,
    kbMatches,
    source: ai ? "ai+rca-engine" : base.source,
  };
}

/**
 * Raise (or attach to) the ServiceNow incident for a session. `apply` records the
 * result: during detection it moves the session to INC_RAISED; later (Raise ticket,
 * automatic retry) it only updates the ticket fields. Every outcome is recorded —
 * a number, or the reason there is none (not connected, rate limit, error).
 */
export async function raiseTicket(session, { apply = null, manual = false } = {}) {
  apply = apply || (async (fields) => { Object.assign(session, fields, { updatedAt: nowIso() }); _sessions.set(session.id, session); await persist(session); if (fields.incidentNumber) logAgent(session, "TCS Agentic AI", "ServiceNow", `${fields.reusedExistingTicket ? "attach to existing" : "raise"} ${session.severity} ${fields.incidentNumber}${manual ? " (raised by a person)" : " (retry)"}`, fields.incidentNumber); });
  const raiseWorthy = manual || ["SEV-1", "SEV-2", "SEV-3"].includes(session.severity);
  if (!raiseWorthy) { await apply({ ticketSkipped: `${session.severity} incidents do not raise a ticket` }); return session; }
  if (!isServiceNowEnabled()) { await apply({ incidentError: "ServiceNow is not connected — Settings → Integrations → ServiceNow", ticketSkipped: "not connected", incidentRaisedAt: nowIso() }); return session; }
  const attempts = (session.ticketAttempts || 0) + 1;
    {
      if (!manual && !ticketBudgetAvailable()) {
        // Storm brake: detected and triaged, but we refuse to flood the ITSM.
        await apply({
          incidentError: `Ticket rate limit reached (${maxTicketsPerHour()}/hour). Incident tracked locally; raise manually if needed.`,
          incidentRaisedAt: nowIso(), rateLimited: true,
        });
      } else {
        // Authoritative duplicate check against ServiceNow itself. If an OPEN
        // incident already carries this correlation_id we ATTACH to it instead of
        // raising a second ticket — this holds even when our own session store
        // was lost (pod restart / DB down), which is when duplicates used to slip
        // through. The rest of the flow (dry-run, apply, verify, close with RCA)
        // then runs against that existing ticket.
        let reused = null;
        try { reused = await findOpenIncidentByCorrelation(session.signature); } catch { /* ignore */ }
        if (reused?.sys_id) {
          await apply({
            incidentNumber: reused.number || null,
            incidentSysId: reused.sys_id,
            snowInstance: currentSnowInstance(),
            incidentRaisedAt: nowIso(),
            reusedExistingTicket: true,
            itilPriority: (ITIL_MATRIX[session.severity] || {}).label || null,
          });
          await noteOnTicket(session,
            `Additional occurrence detected by TCS Agentic AI for the same condition (${session.signature}). ` +
            `No duplicate incident raised — this ticket remains the single record. Signals: ${(session.signals || [session.signal]).join(", ")}.`);
        } else {
        try {
          const m = ITIL_MATRIX[session.severity] || ITIL_MATRIX["SEV-3"];
          const inc = await createIncident({
            shortDescription: `[${session.severity}] ${session.title} — Auto-detected by TCS Agentic AI`,
            description: renderRCADocument(session),
            urgency: m.urgency,
            impact: m.impact,
            category: "Software",
            subcategory: session.kind === "node" ? "Infrastructure" : "Application",
            // Native ServiceNow dedup key — the same condition always maps to
            // the same correlation_id, so the instance can relate/suppress too.
            correlationId: session.signature,
            correlationDisplay: `TCS Agentic AI · ${session.rule}`,
            cmdbCi: session.target || session.node || "",
          });
          const rec = inc?.result || inc;
          recordTicket();
          await apply({
            incidentNumber: rec?.number || null,
            incidentSysId: rec?.sys_id || null,
            snowInstance: currentSnowInstance(),
            incidentRaisedAt: nowIso(),
            itilPriority: m.label, incidentError: null, ticketSkipped: null, ticketAttempts: attempts,
          });
        } catch (e) {
          // Ticketing failure must not stop remediation planning.
          await apply({ incidentError: e.message, incidentRaisedAt: nowIso(), ticketAttempts: attempts });
        }
        }
      }
    }

  return session;
}

/**
 * Tickets that did not get raised (ServiceNow error, rate limit, or connected
 * only later): tried again for open incidents, up to 3 times, 10 minutes apart.
 */
export async function retryTickets({ now = Date.now() } = {}) {
  await hydrate();
  if (!isServiceNowEnabled()) return [];
  const open = new Set([S.TRIAGED, S.INC_RAISED, S.FIX_PROPOSED, S.DRY_RUN_PASSED, S.AWAITING_APPROVAL, S.ESCALATED]);
  const due = [..._sessions.values()].filter((x) => open.has(x.state) && !x.incidentNumber && !x.archived && ["SEV-1", "SEV-2", "SEV-3"].includes(x.severity)
    && (x.ticketAttempts || 0) < 3 && now - Date.parse(x.incidentRaisedAt || x.detectedAt || 0) > 10 * 60_000).slice(0, 3);
  for (const x of due) await raiseTicket(x).catch(() => {});
  return due.map((x) => ({ id: x.id, incidentNumber: x.incidentNumber || null, error: x.incidentError || null }));
}

/** Wrap prose to a width so the document stays readable in ServiceNow. */
function wrap(text, width = 92) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > width) { if (cur) lines.push(cur); cur = w; }
    else cur = (cur ? cur + " " : "") + w;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

/** Render the RCA as an ITIL/SRE-standard document (used for close_notes). */
export function renderRCADocument(s) {
  const mins = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : null);
  const mttd = mins(s.firstSeen, s.detectedAt);
  const mtta = mins(s.detectedAt, s.approvedAt);
  const mttr = mins(s.detectedAt, s.resolvedAt);
  const L = [];
  L.push(`ROOT CAUSE ANALYSIS — ${s.incidentNumber || s.id}`);
  L.push(`Generated: ${nowIso().replace("T", " ").slice(0, 19)} by TCS Agentic AI (autonomous detection)`);
  L.push("");
  L.push(`1. SUMMARY`);
  L.push(`   Title      : ${s.title}`);
  L.push(`   Severity   : ${s.severity}`);
  L.push(`   Cluster    : ${s.cluster}`);
  L.push(`   Scope      : ${s.namespace ? `namespace ${s.namespace}` : "cluster-wide"}${s.target ? ` · ${s.target}` : ""}`);
  L.push(`   Detected by: threshold "${s.rule}" (${s.thresholdStandard || "custom"})${s.dwellMinutes != null ? ` after ${s.dwellMinutes}m sustained` : ""}`);
  L.push("");
  L.push(`2. IMPACT`);
  L.push(`   ${s.symptomCount} symptom(s) observed${s.correlation && s.correlation !== "single" ? ` and correlated as "${s.correlation}"` : ""}.`);
  if (s.occurrences > 1) L.push(`   Recurring: seen ${s.occurrences} time(s) — candidate for a Problem record.`);
  L.push("");
  L.push(`3. TIMELINE`);
  L.push(`   Condition began : ${s.firstSeen || "unknown"}`);
  L.push(`   Detected        : ${s.detectedAt}${mttd != null ? `  (MTTD ${mttd}m)` : ""}`);
  if (s.incidentRaisedAt) L.push(`   Ticket raised   : ${s.incidentRaisedAt}`);
  if (s.dryRunAt) L.push(`   Fix dry-run     : ${s.dryRunAt}`);
  if (s.approvedAt) L.push(`   Approved by     : ${s.approvedBy || "operator"} at ${s.approvedAt}${mtta != null ? `  (MTTA ${mtta}m)` : ""}`);
  if (s.remediatedAt) L.push(`   Remediated      : ${s.remediatedAt}`);
  if (s.resolvedAt) L.push(`   Resolved        : ${s.resolvedAt}${mttr != null ? `  (MTTR ${mttr}m)` : ""}`);
  L.push("");
  const r = s.rca || {};
  L.push(`4. ROOT CAUSE`);
  L.push(`   ${r.rootCause || "Under investigation"}`);
  if (r.category) L.push(`   Category   : ${r.category}`);
  L.push(`   Determined by: ${r.aiAnalysed ? "AI analysis grounded in live logs, events and pod state" : "deterministic rules"}`
    + `${r.confidence ? ` · confidence ${r.confidence}` : ""}`);
  if (!r.aiAnalysed && r.aiUnavailableReason) L.push(`   Note       : ${r.aiUnavailableReason}`);
  if (r.deterministicRootCause && r.deterministicRootCause !== r.rootCause) {
    L.push(`   Rule-based signal: ${r.deterministicRootCause}`);
  }

  if (r.analysis) {
    L.push("");
    L.push(`4.1 DETAILED AI ANALYSIS`);
    wrap(r.analysis, 92).forEach((line) => L.push(`   ${line}`));
  }
  if (r.impact) {
    L.push("");
    L.push(`4.2 IMPACT ASSESSMENT`);
    wrap(r.impact, 92).forEach((line) => L.push(`   ${line}`));
  }
  const why = (r.whyChain && r.whyChain.length) ? r.whyChain
    : (r.causalChain || []).map((c) => c.cause || c.evidence).filter(Boolean);
  if (why.length) {
    L.push("");
    L.push(`4.3 CAUSAL CHAIN (5-WHYS)`);
    why.forEach((w, i) => L.push(`   ${i === 0 ? "Symptom" : i === why.length - 1 ? "Root   " : `Why ${i}  `} : ${w}`));
  }
  if (r.contributingFactors?.length) {
    L.push("");
    L.push(`4.4 CONTRIBUTING FACTORS`);
    r.contributingFactors.forEach((f) => L.push(`   • ${f}`));
  }
  if (r.recommendation) {
    L.push("");
    L.push(`4.5 RECOMMENDATION`);
    wrap(r.recommendation, 92).forEach((line) => L.push(`   ${line}`));
  }

  L.push("");
  L.push(`5. EVIDENCE`);
  L.push(`   5.1 Threshold observations`);
  (r.evidence || []).slice(0, 8).forEach((e) => L.push(`       • ${e}`));
  if (r.restarts) L.push(`       • total container restarts: ${r.restarts}`);
  if (r.exitCodes?.length) {
    r.exitCodes.forEach((x) => L.push(`       • container "${x.container}" terminated: ${x.reason || "?"} (exit ${x.code ?? "?"})${x.at ? ` at ${x.at}` : ""}`));
  }
  if (r.limits?.length) {
    L.push(`   5.2 Resource configuration`);
    r.limits.forEach((l) => L.push(`       • ${l.container}: limits=${JSON.stringify(l.limits)} requests=${JSON.stringify(l.requests)}`));
  }
  if (r.logLines?.length) {
    L.push(`   5.3 Log evidence (${r.logLines.length} error line(s) captured)`);
    r.logLines.slice(0, 12).forEach((l) => L.push(`       | ${l}`));
  } else {
    L.push(`   5.3 Log evidence: none captured (container may not have produced error output)`);
  }
  if (r.events?.length) {
    L.push(`   5.4 Kubernetes warning events`);
    r.events.forEach((e) => L.push(`       • [${e.reason}] ${e.message}`));
  }
  if (r.kbMatches?.length) {
    L.push(`   5.5 Known-error knowledge base matches`);
    r.kbMatches.forEach((m) => L.push(`       • ${m.rootCause || "match"}${m.matched ? ` (matched "${String(m.matched).slice(0, 60)}")` : ""}${m.remediation ? ` → ${m.remediation}` : ""}`));
  }
  if (r.investigationSteps?.length) {
    L.push("");
    L.push(`5.6 FURTHER INVESTIGATION (if this recurs)`);
    r.investigationSteps.forEach((st, i) => L.push(`   ${i + 1}. ${st}`));
  }
  L.push("");
  L.push(`6. RESOLUTION`);
  if (s.remediation?.command) {
    L.push(`   Action    : ${s.remediation.action} (risk ${s.remediation.risk}, ${s.remediation.reversible ? "reversible" : "NOT reversible"})`);
    L.push(`   Command   : ${s.remediation.command}`);
    L.push(`   Rationale : ${s.remediation.rationale}`);
    L.push(`   Approval  : ${s.approvedBy ? `approved by ${s.approvedBy}` : "n/a"}`);
    if (s.dryRunOutput) L.push(`   Dry-run   : ${String(s.dryRunOutput).slice(0, 300)}`);
    if (s.applyOutput) L.push(`   Applied   : ${String(s.applyOutput).slice(0, 300)}`);
  } else {
    L.push(`   No safe automated remediation was available; the incident was escalated for human action.`);
  }
  L.push("");
  L.push(`7. VERIFICATION`);
  L.push(`   ${s.verification?.summary || "Not verified"}`);
  L.push("");
  L.push(`8. CORRECTIVE / PREVENTIVE ACTIONS`);
  (buildCapa(s) || []).forEach((a) => L.push(`   • ${a}`));
  L.push("");
  L.push(`9. NOTES`);
  L.push(`   Blameless review. Detection, RCA, ticketing, remediation and verification were automated;`);
  L.push(`   a human approved the corrective action before it was applied.`);
  return L.join("\n");
}

function buildCapa(s) {
  const out = [];
  // AI-proposed preventive actions lead, since they're grounded in this
  // incident's actual evidence rather than the signal type alone.
  for (const a of (s.rca?.preventiveActions || []).slice(0, 4)) out.push(a);
  if (s.rule === "oomKilled") out.push("Right-size memory requests/limits from observed usage; profile for a leak if consumption keeps growing.");
  if (s.rule === "crashLoop") out.push("Add or tune readiness/liveness probes and review recent application changes.");
  if (s.rule === "pvcFilling") out.push("Add a retention/cleanup job and alert on volume growth trend, not just the 90% threshold.");
  if (s.rule === "nodeNotReady") out.push("Review node health monitoring and capacity buffer so a single node loss is absorbed.");
  if (s.rule === "operatorDegraded") out.push("Check operator prerequisites before the next upgrade window.");
  if (s.occurrences > 1) out.push(`Recurring ${s.occurrences}× — raise a Problem record for permanent fix.`);
  if (!out.length) out.push("Review threshold tuning for this signal to confirm the detection was actionable.");
  return out;
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------
function parseStorageGi(q) {
  const m = /^(\d+(?:\.\d+)?)(Gi|Ti|Mi)$/.exec(String(q || ""));
  if (!m) return null;
  return m[2] === "Ti" ? parseFloat(m[1]) * 1024 : m[2] === "Mi" ? parseFloat(m[1]) / 1024 : parseFloat(m[1]);
}

async function checkHealthy(v) {
  if (!v) return { ok: false, summary: "No verification target." };
  if (v.kind === "persistentvolumeclaims") {
    const pvc = await ocpGet(`/api/v1/namespaces/${v.namespace}/persistentvolumeclaims/${v.name}`);
    const cap = parseStorageGi(pvc?.status?.capacity?.storage);
    const want = parseStorageGi(v.expectStorage);
    if (cap != null && want != null && cap >= want) return { ok: true, summary: `PVC ${v.name} capacity is now ${pvc.status.capacity.storage}.` };
    const resizing = (pvc?.status?.conditions || []).some((c) => /Resiz/i.test(c.type) && c.status === "True");
    return { ok: false, summary: resizing ? `PVC ${v.name} resize in progress (may need a pod restart to complete the filesystem grow).` : `PVC ${v.name} capacity still ${pvc?.status?.capacity?.storage || "unknown"}.` };
  }
  const obj = await ocpGet(`/apis/apps/v1/namespaces/${v.namespace}/${v.kind}/${v.name}`);
  const st = obj.status || {};

  // A readiness check alone is not verification. Most remediations here mutate
  // the pod template (raising a memory limit, for example), and for the first
  // seconds afterwards the OLD pods are still Running and Ready — so
  // readyReplicas already satisfies spec.replicas and the check would pass
  // against the very pods the fix was meant to replace. Require the rollout
  // itself to have completed, the way `kubectl rollout status` does.
  const gen = obj.metadata?.generation ?? 0;
  const observed = st.observedGeneration ?? 0;
  if (observed < gen) {
    return { ok: false, summary: `${v.name}: controller has not yet observed the change (generation ${observed}/${gen}).` };
  }

  if (v.kind === "daemonsets") {
    const want = st.desiredNumberScheduled ?? 0;
    const updated = st.updatedNumberScheduled ?? 0;
    const ready = st.numberReady ?? 0;
    const unavailable = st.numberUnavailable ?? 0;
    if (want === 0) return { ok: false, summary: `DaemonSet ${v.name}: no nodes scheduled.` };
    if (updated < want) return { ok: false, summary: `DaemonSet ${v.name}: ${updated}/${want} nodes updated.` };
    if (unavailable > 0) return { ok: false, summary: `DaemonSet ${v.name}: ${unavailable} node(s) still unavailable.` };
    if (ready < want) return { ok: false, summary: `DaemonSet ${v.name}: ${ready}/${want} ready.` };
    return { ok: true, summary: `DaemonSet ${v.name}: rollout complete, ${ready}/${want} ready.` };
  }

  const want = obj.spec?.replicas ?? 0;
  const updated = st.updatedReplicas ?? 0;
  const total = st.replicas ?? 0;
  const ready = st.readyReplicas ?? 0;
  const unavailable = st.unavailableReplicas ?? 0;
  const kindLabel = v.kind.slice(0, -1);

  if (want === 0) return { ok: false, summary: `${kindLabel} ${v.name}: scaled to zero, nothing to verify.` };
  if (updated < want) {
    return { ok: false, summary: `${kindLabel} ${v.name}: ${updated}/${want} new replicas rolled out.` };
  }
  // Old replicas still winding down — the new pods are not yet the whole story.
  if (total > updated) {
    return { ok: false, summary: `${kindLabel} ${v.name}: ${total - updated} old replica(s) still terminating.` };
  }
  if (unavailable > 0) {
    return { ok: false, summary: `${kindLabel} ${v.name}: ${unavailable} replica(s) unavailable.` };
  }
  if (ready < want) {
    return { ok: false, summary: `${kindLabel} ${v.name}: ${ready}/${want} replicas ready.` };
  }
  if (v.kind === "statefulsets" && st.updateRevision && st.currentRevision !== st.updateRevision) {
    return { ok: false, summary: `StatefulSet ${v.name}: update revision not yet current.` };
  }
  return { ok: true, summary: `${kindLabel} ${v.name}: rollout complete, ${ready}/${want} replicas ready on the new revision.` };
}

/**
 * Snapshot the workload's pods in `oc get pods` shape, so the console can show
 * real before/after container status instead of just claiming success.
 * @returns {Promise<{at:string, rows:Array, header:Array}|null>}
 */
export async function captureWorkloadSnapshot(namespace, target, { excludeTerminating = false } = {}) {
  if (!namespace) return null;
  try {
    const list = await ocpGet(`/api/v1/namespaces/${namespace}/pods?limit=200`);
    const stem = String(target || "");
    let pods = (list.items || []).filter((p) => !stem || (p.metadata?.name || "").startsWith(stem));
    // After a fix, pods from the previous ReplicaSet linger in Terminating for
    // the grace period. Showing them in the "after" table makes a completed
    // rollout look unhealthy, so drop them once the rollout has been verified.
    if (excludeTerminating) {
      const live = pods.filter((p) => !p.metadata?.deletionTimestamp);
      if (live.length) pods = live;
    }
    const rows = pods.slice(0, 12).map((p) => {
      const cs = p.status?.containerStatuses || [];
      const ready = cs.filter((c) => c.ready).length;
      const total = cs.length || (p.spec?.containers || []).length;
      const restarts = cs.reduce((n, c) => n + (c.restartCount || 0), 0);
      const waiting = cs.find((c) => c.state?.waiting?.reason)?.state.waiting.reason;
      const start = p.status?.startTime || p.metadata?.creationTimestamp;
      const ageMin = start ? Math.max(0, Math.round((Date.now() - new Date(start).getTime()) / 60000)) : null;
      const age = ageMin == null ? "—"
        : ageMin < 60 ? `${ageMin}m`
        : ageMin < 1440 ? `${Math.floor(ageMin / 60)}h${ageMin % 60 ? `${ageMin % 60}m` : ""}`
        : `${Math.floor(ageMin / 1440)}d`;
      return {
        name: p.metadata?.name,
        ready: `${ready}/${total}`,
        status: waiting || p.status?.phase || "Unknown",
        restarts,
        age,
        healthy: total > 0 && ready === total && !waiting && p.status?.phase === "Running",
      };
    });
    return { at: nowIso(), header: ["NAME", "READY", "STATUS", "RESTARTS", "AGE"], rows };
  } catch {
    return null;
  }
}

/**
 * Read the spec fields we are about to mutate, immediately before mutating them.
 * A safety net for the change ledger: the plan should already carry the prior
 * value, but a session planned by an older build (or replanned) may not — and
 * once the patch lands the original is unrecoverable.
 */
async function captureSpecBefore(session) {
  const ns = session.namespace, name = session.target;
  const kind = session.remediation?.workloadKind || "deployment";
  if (!ns || !name) return null;
  try {
    if (session.remediation?.action === "expand_pvc") {
      const pvc = await ocpGet(`/api/v1/namespaces/${ns}/persistentvolumeclaims/${encodeURIComponent(name)}`);
      return { storage: pvc?.status?.capacity?.storage || pvc?.spec?.resources?.requests?.storage || null };
    }
    const obj = await ocpGet(`/apis/apps/v1/namespaces/${ns}/${kind}s/${encodeURIComponent(name)}`);
    const containers = {};
    for (const c of obj?.spec?.template?.spec?.containers || []) {
      containers[c.name] = { limits: c.resources?.limits || {}, requests: c.resources?.requests || {} };
    }
    return { containers, revision: obj?.metadata?.annotations?.["deployment.kubernetes.io/revision"] || null, image: (obj?.spec?.template?.spec?.containers || [])[0]?.image || null };
  } catch {
    return null;
  }
}

const VERIFY_ATTEMPTS = parseInt(process.env.INCIDENT_VERIFY_ATTEMPTS || "12", 10);
const VERIFY_DELAY_MS = parseInt(process.env.INCIDENT_VERIFY_DELAY_MS || "10000", 10);

async function verifyRemediation(session) {
  const v = session.remediation?.verify;
  if (!v) return { ok: false, summary: "Nothing to verify for this action.", attempts: 0 };
  let last = null;
  for (let i = 1; i <= VERIFY_ATTEMPTS; i++) {
    try {
      session.verifyProgress = { attempt: i, of: VERIFY_ATTEMPTS, at: nowIso() };
      if (i === 1 || i % 3 === 0) persist(session).catch(() => {});
      last = await checkHealthy(v);
      if (last.ok) return { ...last, attempts: i };
    } catch (e) {
      last = { ok: false, summary: `Verification read failed: ${e.message}` };
    }
    if (i < VERIFY_ATTEMPTS) await new Promise((r) => setTimeout(r, VERIFY_DELAY_MS));
  }
  return { ...(last || { ok: false, summary: "Verification timed out." }), attempts: VERIFY_ATTEMPTS, timedOut: true };
}

// ---------------------------------------------------------------------------
// Phase A (autonomous): detection → RCA → ticket → fix → dry-run → gate
// ---------------------------------------------------------------------------
/**
 * Promote a detection into a managed incident session and run everything up to
 * the approval gate. Human-initiated by default; unattended callers must pass
 * `{ unattended: true }` and are refused unless INCIDENT_AUTO_ACT is enabled.
 */
export async function promoteDetection(detection, { cluster = "local", actor = "operator", unattended = false } = {}) {
  await hydrate();
  if (!detection?.signature) throw new Error("A detection with a signature is required");
  if (unattended && !flags.incidentAutoAct()) {
    throw new Error("Unattended promotion is disabled (INCIDENT_AUTO_ACT=false). A human must promote this detection.");
  }
  if (detection.namespace && PROTECTED_NS.some((re) => re.test(detection.namespace))) {
    throw new Error(`Namespace "${detection.namespace}" is protected — incidents there must be handled manually.`);
  }

  // Idempotency: one live session per problem on this cluster. The detector
  // names one workload "wl:ns:owner" or "<rule>:ns:owner" depending on how many
  // signals fire, so both forms count as the same problem.
  for (const s of _sessions.values()) {
    if (TERMINAL.has(s.state) || !sameCluster(s.cluster, cluster)) continue;
    if (s.signature === detection.signature || sameProblem(s.signature, detection.signature)) {
      const sig = detection.signal;
      if (sig && !(s.signals || []).includes(sig)) { s.signals = [...(s.signals || [s.signal]), sig]; await persist(s); }
      return s;
    }
  }
  const active = [..._sessions.values()].filter((s) => !TERMINAL.has(s.state)).length;
  if (active >= MAX_ACTIVE_SESSIONS) {
    throw new Error(`Too many active incident sessions (${active}/${MAX_ACTIVE_SESSIONS}). Close some before promoting more.`);
  }

  const session = {
    id: genId(),
    cluster,
    signature: detection.signature,
    title: detection.title,
    severity: detection.severity,
    rule: detection.rule,
    signal: detection.signal,
    signals: detection.signals || [detection.signal],
    thresholdStandard: detection.thresholdStandard,
    dwellMinutes: detection.dwellMinutes,
    namespace: detection.namespace || null,
    target: detection.target || null,
    node: detection.node || null,
    kind: detection.kind,
    symptomCount: detection.symptomCount,
    correlation: detection.correlation,
    occurrences: detection.occurrences || 1,
    firstSeen: detection.firstSeen || null,
    affected: detection.affected || [],
    evidence: detection.evidence || [],
    predicted: !!detection.predicted,
    // Raised by another watcher (e.g. a stuck node rollout): it decides when the problem is over.
    source: detection.source || null,
    rolloutId: detection.rolloutId || null,
    state: S.DETECTED,
    detectedAt: nowIso(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    promotedBy: actor,
    unattended: !!unattended,
    history: [],
    rca: null,
    remediation: null,
    incidentNumber: null,
    incidentSysId: null,
    dryRunOutput: null,
    applyOutput: null,
    verification: null,
    error: null,
  };
  _sessions.set(session.id, session);
  await persist(session);

  try {
    // 1. Triage — generate the RCA.
    const rca = await buildRCA({ ...detection, cluster, severity: session.severity });
    // Ask the APM (Dynatrace / Datadog, when configured) what users feel.
    try {
      const AN = await import("./agent-network.js");
      const imp = await withSoftTimeout(AN.apmImpact({ target: session.target, namespace: session.namespace }), 9_000, null);
      if (imp) { rca.userImpact = imp; logAgent(session, "TCS Agentic AI", imp.source === "dynatrace" ? "Dynatrace" : "Datadog", `user impact of ${session.namespace}/${session.target}?`, imp.text); }
    } catch { /* APM optional */ }
    await transition(session, S.TRIAGED, { rca });

    // 2. Raise the ServiceNow incident with proper ITIL classification.
    // A skipped ticket (low severity, ServiceNow not connected) records why without the INC_RAISED step.
    await raiseTicket(session, { apply: (fields) => (fields.ticketSkipped ? (Object.assign(session, fields), persist(session)) : transition(session, S.INC_RAISED, fields)) });

    // 3. Plan a remediation. No safe action → escalate with RCA + ticket intact.
    const plan = await planRemediation(detection);
    if (!plan || !plan.command) {
      return await transition(session, S.ESCALATED, {
        remediation: plan || null,
        escalationReason: plan?.rationale
          || `No safe automated remediation exists for ${session.signal}. RCA and ticket are ready for a human owner.`,
      });
    }

    // 4. Guardrail classification before we go anywhere near the cluster.
    const cls = classifyCommand(plan.command);
    if (cls.level === "blocked") {
      return await transition(session, S.ESCALATED, {
        remediation: plan, escalationReason: `Proposed fix was blocked by guardrails: ${cls.reason}`,
      });
    }
    await transition(session, S.FIX_PROPOSED, { remediation: { ...plan, classification: cls } });

    // 5. Dry-run against the real API server (?dryRun=All).
    const dry = await executeFixCommand(plan.command, { dryRun: true });
    if (!dry.success) {
      return await transition(session, S.ESCALATED, {
        dryRunOutput: dry.stderr || dry.stdout || "dry-run failed",
        dryRunAt: nowIso(),
        escalationReason: `Dry-run failed, so the fix was NOT applied: ${(dry.stderr || "unknown error").slice(0, 300)}`,
      });
    }
    await transition(session, S.DRY_RUN_PASSED, { dryRunOutput: dry.stdout || "dry-run OK", dryRunAt: nowIso() });

    // 6. Park at the single human gate — unless the auto-remediation policy
    //    lets this fix run on its own (all gates pass, fix type trusted "auto").
    await transition(session, S.AWAITING_APPROVAL);
    await applyAutoRemediationPolicy(session).catch((e) => { session.policyDecision = { decision: "hold", reason: `Policy check failed: ${e.message}`, gates: [] }; });
    return session;
  } catch (e) {
    try { await transition(session, S.FAILED, { error: e.message }); } catch { /* already terminal */ }
    return session;
  }
}

// ---------------------------------------------------------------------------
// Auto-remediation policy (services/auto-remediation.js)
// ---------------------------------------------------------------------------
const consoleLink = (session) => `${(process.env.PUBLIC_BASE_URL || process.env.CONSOLE_URL || "").replace(/\/$/, "")}/?intel=incident&session=${encodeURIComponent(session.id)}`;

async function notifyTeams(session, kind, extra = "") {
  try {
    const { notify } = await import("./notifications.js");
    logAgent(session, "TCS Agentic AI", "Teams / Slack", kind === "held" ? "needs approval (Approve / Reject buttons)" : kind === "fixed" ? "fixed automatically (Undo button)" : "automatic fix rolled back");
    const titles = {
      fixed: `Fixed automatically: ${session.title}`,
      rolledback: `Automatic fix rolled back: ${session.title}`,
      held: `Needs approval: ${session.title}`,
    };
    await notify({
      type: kind === "held" ? "incident_needs_approval" : "incident_auto_remediation",
      severity: kind === "rolledback" ? "warning" : kind === "held" ? (session.severity === "SEV-1" || session.severity === "SEV-2" ? "critical" : "warning") : "info",
      title: titles[kind] || session.title,
      message: [
        `${session.cluster || "local"} · ${session.namespace || ""} · ${session.incidentNumber || session.id}`,
        session.rca?.rootCause ? `Cause: ${session.rca.rootCause} (confidence ${session.rca.confidenceScore ?? "?"} %)` : null,
        session.remediation?.command ? `Fix: ${session.remediation.command}` : null,
        extra || null,
        `Open: ${consoleLink(session)}`,
      ].filter(Boolean).join("\n"),
      link: consoleLink(session),
      actions: kind === "held" ? [{ label: "Approve or reject", url: consoleLink(session) }] : [{ label: "View details / undo", url: consoleLink(session) }],
    });
  } catch { /* notification channels optional */ }
}

/** Decide at the approval gate; approve automatically when the policy allows. */
async function applyAutoRemediationPolicy(session) {
  const policy = await AR.getPolicy(session.cluster);
  let nsLabels = {};
  try { nsLabels = (await ocpGet(`/api/v1/namespaces/${session.namespace}`))?.metadata?.labels || {}; } catch { /* labels unknown */ }
  let replicas = null;
  try { const wl = session.target && session.namespace ? await findWorkload(session.namespace, session.target) : null; replicas = wl?.obj?.spec?.replicas ?? null; } catch { /* unknown */ }
  const majorOpen = [..._sessions.values()].find((x) => x.id !== session.id && !TERMINAL.has(x.state) && (x.severity === "SEV-1" || (x.severity === "SEV-2" && x.namespace === session.namespace)) && x.cluster === session.cluster)?.title || null;
  let slo = null;
  const sloDef = policy.slo?.[session.namespace];
  if (sloDef?.errorRateQuery && sloDef?.objectivePct) {
    try {
      const PR = await import("./prometheus.js");
      const r = await PR.promQuery(sloDef.errorRateQuery);
      const v = Number(r?.data?.result?.[0]?.value?.[1] ?? r?.[0]?.value?.[1]);
      if (Number.isFinite(v)) slo = { budgetPct: Math.max(0, 100 * (1 - v / (1 - sloDef.objectivePct / 100))) };
    } catch { /* SLO unknown */ }
  }
  const recent = await AR.recentCounts({ cluster: session.cluster, namespace: session.namespace, target: session.target });
  const dec = AR.evaluate(policy, session, { nsLabels, replicas, majorOpen, recent, slo });
  session.policyDecision = dec;
  await persist(session);
  await AR.recordAction({ decision: dec.decision, wouldAuto: dec.wouldAuto, fixType: dec.fixType, cluster: session.cluster, namespace: session.namespace, target: session.target, sessionId: session.id, title: session.title, policyVersion: dec.policyVersion, reason: dec.reason });
  await audit(session, `Auto-remediation policy v${dec.policyVersion}: ${dec.decision} — ${dec.reason}`).catch(() => {});
  if (dec.decision === "auto") {
    session.autoApproved = true;
    await noteOnTicket(session, `Approved automatically by the auto-remediation policy (v${dec.policyVersion}, standard change for "${AR.FIX_TYPES[dec.fixType]?.label}"). All ${dec.gates.filter((g) => g.status === "pass").length} gates passed.`);
    return approveSession(session.id, { actor: `auto-remediation (policy v${dec.policyVersion})` });
  }
  if (dec.decision === "hold" && policy.mode === "on") await notifyTeams(session, "held", `Held: ${dec.reason}`);
  return session;
}

async function audit(session, title) {
  try { await logAuditEvent({ type: "auto_remediation", severity: "info", title, details: { sessionId: session.id, cluster: session.cluster, namespace: session.namespace }, username: "auto-remediation", source: "incident-orchestrator" }); } catch { /* optional */ }
}

/**
 * After an automatic fix: hold it steady for stabilitySeconds and check nothing
 * is restarting again, and (when an SLO is set) the error rate is back inside it.
 */
async function stabilityCheck(session, policy) {
  const secs = Math.min(600, Math.max(0, policy.safety?.stabilitySeconds ?? 120));
  const before = await captureWorkloadSnapshot(session.namespace, session.target, { excludeTerminating: true }).catch(() => null);
  if (secs) await new Promise((r) => setTimeout(r, secs * 1000));
  const after = await captureWorkloadSnapshot(session.namespace, session.target, { excludeTerminating: true }).catch(() => null);
  const restarts = (snap) => (snap?.rows || []).reduce((s, r) => s + (parseInt(r.restarts, 10) || 0), 0);
  const bad = (after?.rows || []).filter((r) => /CrashLoop|OOMKilled|Error|ImagePull/i.test(r.status || ""));
  if (bad.length) return { ok: false, summary: `${bad.length} pod(s) unhealthy again after ${secs} s: ${bad.map((r) => `${r.name} ${r.status}`).join(", ")}` };
  if (before && after && restarts(after) > restarts(before)) return { ok: false, summary: `Restarts rose from ${restarts(before)} to ${restarts(after)} within ${secs} s` };
  const sloDef = policy.slo?.[session.namespace];
  if (sloDef?.errorRateQuery && sloDef?.objectivePct) {
    try {
      const PR = await import("./prometheus.js");
      const r = await PR.promQuery(sloDef.errorRateQuery);
      const v = Number(r?.data?.result?.[0]?.value?.[1] ?? r?.[0]?.value?.[1]);
      const limit = 1 - sloDef.objectivePct / 100;
      if (Number.isFinite(v) && v > limit) return { ok: false, summary: `Error rate ${(v * 100).toFixed(2)} % is above the SLO limit ${(limit * 100).toFixed(2)} %` };
      if (Number.isFinite(v)) return { ok: true, summary: `Stable for ${secs} s, no new restarts; error rate ${(v * 100).toFixed(2)} % within the SLO`, slo: { errorRatePct: v * 100, limitPct: limit * 100 } };
    } catch { /* SLO check optional */ }
  }
  return { ok: true, summary: `Stable for ${secs} s with no new restarts` };
}

/** Reverse an automatic fix that did not verify. */
async function autoRevert(session) {
  try {
    const { computeRevert } = await import("./change-ledger.js");
    const rev = computeRevert(session.remediation, { namespace: session.namespace, target: session.target, workloadKind: session.remediation?.workloadKind || "deployment", specBefore: session.specBefore });
    const cmd = rev.revertCommand || (session.remediation?.action === "rollout_undo" ? rev.nativeUndo : null);
    if (!cmd) return { ok: false, command: null, summary: rev.revertReason || "Nothing to revert" };
    const r = await executeFixCommand(cmd, { dryRun: false });
    return { ok: !!r.success, command: cmd, summary: r.success ? "Reverted" : (r.stderr || "revert failed").slice(0, 300) };
  } catch (e) { return { ok: false, command: null, summary: e.message }; }
}

async function recordFixOutcome(session, result) {
  try {
    const fixType = AR.fixTypeOf(session.remediation);
    const mttrMin = session.detectedAt ? Math.max(0, Math.round((Date.now() - Date.parse(session.detectedAt)) / 60000)) : null;
    const r = await AR.recordOutcome({ fixType, result, sessionId: session.id, auto: !!session.autoApproved, shadow: session.policyDecision?.decision === "shadow", title: session.title, cluster: session.cluster, namespace: session.namespace, target: session.target, mttrMin });
    if (r?.demoted) { session.trustDemoted = r.demoted; await audit(session, `${AR.FIX_TYPES[fixType]?.label}: trust ${r.demoted.from} → ${r.demoted.to} after an automatic rollback`); }
  } catch { /* trust record optional */ }
}

/** Post-incident review draft (SEV-1/2 by default, any on request). Markdown. */
export function renderReviewDraft(s) {
  const t = (iso) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");
  const steps = (s.history || []).map((h) => `| ${t(h.at)} | ${String(h.to || h.state || "").replace(/_/g, " ")} | ${h.note || ""} |`).join("\n");
  const hyp = (s.rca?.hypotheses || []).map((h) => `- **${h.title}** — ${h.status.replace("_", " ")}: ${h.why}`).join("\n");
  return `# Post-incident review — ${s.incidentNumber || s.id}

**${s.title}** · ${s.severity} · ${s.cluster || "local"} / ${s.namespace || "cluster"}
Status: ${s.state} · Detected ${t(s.detectedAt)} · Resolved ${t(s.resolvedAt)}

## Summary
${s.rca?.rootCause || "Root cause to be confirmed."}

## Impact
${s.rca?.impact || (s.rca?.impactFacts?.business ? `${s.rca.impactFacts.business} (Tier ${s.rca.impactFacts.tier ?? "?"})` : "To be completed.")}

## Timeline
| Time | Step | Note |
|---|---|---|
${steps || "| | | |"}

## Causes tested
${hyp || "- (none recorded)"}

## What was done
- Fix: \`${s.remediation?.command || "manual"}\` — ${s.autoApproved ? "applied automatically under the auto-remediation policy" : s.approvedBy ? `approved by ${s.approvedBy}` : "not applied"}
- Verification: ${s.verification?.summary || "—"}${s.stability ? `\n- Stability: ${s.stability.summary}` : ""}${s.gitops?.pr ? `\n- Follow-up: Git change ${s.gitops.pr.url}` : s.gitops?.suggested ? `\n- Follow-up: ${s.gitops.suggested}` : ""}

## What went well
- 

## What to improve
- 

## Actions
| Action | Owner | Due |
|---|---|---|
${(s.rca?.preventiveActions || []).map((a) => `| ${a} | | |`).join("\n") || "| | | |"}
`;
}

// ---------------------------------------------------------------------------
// Phase B (autonomous after one click): apply → verify → resolve → close
// ---------------------------------------------------------------------------
async function runRemediationChain(session) {
  try {
    // Snapshot container state BEFORE touching anything, so the console can show
    // a real before/after rather than asserting the fix worked.
    const before = await captureWorkloadSnapshot(session.namespace, session.target);
    const specBefore = await captureSpecBefore(session);
    await transition(session, S.REMEDIATING, { beforeSnapshot: before, specBefore });

    // Terminal transcript — the operator sees exactly what ran, in CLI form.
    const term = [
      `$ ${session.remediation.command}`,
    ];
    const res = await executeFixCommand(session.remediation.command, { dryRun: false });
    term.push(res.success ? (res.stdout || "applied") : (res.stderr || "failed"));
    if (!res.success) {
      await transition(session, S.FAILED, { applyOutput: res.stderr || "apply failed", terminal: term });
      await transition(session, S.ESCALATED, {
        escalationReason: `Remediation failed on apply: ${(res.stderr || "unknown").slice(0, 300)}`,
      });
      await noteOnTicket(session, `Automated remediation FAILED: ${(res.stderr || "unknown").slice(0, 500)}`);
      return;
    }
    term.push("", `$ oc get pods -n ${session.namespace} | grep ${session.target || ""}`.trim());
    await transition(session, S.VERIFYING, { applyOutput: res.stdout || "applied", remediatedAt: nowIso(), terminal: term });

    const verification = await verifyRemediation(session);
    // Capture the resulting container state — this is the evidence, not a claim.
    // Only meaningful once verification confirmed the rollout finished; if it
    // did not, keep the terminating pods visible, because that IS the evidence.
    const after = await captureWorkloadSnapshot(session.namespace, session.target,
      { excludeTerminating: verification.ok });
    if (after?.rows?.length) {
      for (const r of after.rows) term.push(`${r.name}   ${r.ready}   ${r.status}   ${r.restarts}   ${r.age}`);
    }
    term.push("", verification.ok
      ? `# verified: ${verification.summary}`
      : `# NOT verified: ${verification.summary}`);
    // Automatic fixes must also stay stable (and inside the SLO) before they count.
    if (verification.ok && session.autoApproved) {
      const policy = await AR.getPolicy(session.cluster);
      const stab = await stabilityCheck(session, policy);
      session.stability = stab;
      term.push(stab.ok ? `# stable: ${stab.summary}` : `# NOT stable: ${stab.summary}`);
      if (!stab.ok) { verification.ok = false; verification.summary = `${verification.summary}; then ${stab.summary}`; }
    }
    if (!verification.ok) {
      if (session.autoApproved) {
        const rv = await autoRevert(session);
        session.autoReverted = rv;
        term.push(rv.command ? `$ ${rv.command}` : "# nothing to revert", rv.summary);
        await noteOnTicket(session, `Automatic fix did not verify (${verification.summary}). ${rv.command ? `Reverted with: ${rv.command} — ${rv.summary}` : rv.summary}. Escalated to a person.`);
        await notifyTeams(session, "rolledback", `${verification.summary}${rv.command ? ` · reverted: ${rv.summary}` : ""}`);
      }
      await recordFixOutcome(session, "rolled_back");
      await transition(session, S.ROLLED_BACK, { verification, afterSnapshot: after, terminal: term });
      await transition(session, S.ESCALATED, {
        escalationReason: `Fix was applied but verification did not pass: ${verification.summary} — escalated instead of being reported as resolved.`,
      });
      await noteOnTicket(session, `Remediation applied but NOT verified: ${verification.summary}. Incident left open for human review.`);
      return;
    }

    await transition(session, S.RESOLVED, { verification, resolvedAt: nowIso(), afterSnapshot: after, terminal: term });
    await recordFixOutcome(session, "verified");
    // GitOps: keep the fix in Git so Argo CD does not undo it.
    try {
      const GO = await import("./gitops-followup.js");
      const git = await import("./remediation/git-providers.js");
      session.gitops = await withSoftTimeout(GO.followUp(session, { get: ocpGet, git }), 60_000, null);
      if (session.gitops?.pr) logAgent(session, "TCS Agentic AI", "Git / Argo CD", `pull request #${session.gitops.pr.number} so Argo CD keeps the fix (${session.gitops.app})`, session.gitops.pr.url);
      if (session.gitops) {
        await persist(session);
        await noteOnTicket(session, session.gitops.pr ? `Git follow-up opened so Argo CD keeps this fix: ${session.gitops.pr.url}` : `Argo CD manages this workload (${session.gitops.app}): ${session.gitops.suggested} ${session.gitops.error ? `(${session.gitops.error})` : ""}`);
      }
    } catch { /* follow-up optional */ }
    if (session.autoApproved && String(process.env.NOTIFY_RESOLVED || "on").toLowerCase() === "off") await notifyTeams(session, "fixed", `Verified: ${verification.summary}${session.stability ? ` · ${session.stability.summary}` : ""}${session.gitops?.pr ? ` · Git: ${session.gitops.pr.url}` : ""}`);

    // Ledger the mutation with its precomputed inverse, so it can be reverted
    // later. Recorded only after verification passed — an unverified change is
    // already escalated and must not present a tidy "revert" affordance.
    try {
      const { computeRevert, recordChange } = await import("./change-ledger.js");
      const rev = computeRevert(session.remediation, {
        namespace: session.namespace, target: session.target,
        workloadKind: session.remediation?.workloadKind || "deployment",
        specBefore: session.specBefore,   // safety net when the plan lacked it
      });
      const change = await recordChange({
        cluster: session.cluster, namespace: session.namespace,
        resourceKind: session.remediation?.workloadKind || session.kind,
        resourceName: session.target, container: session.remediation?.container,
        action: session.remediation?.action, command: session.remediation?.command,
        risk: session.remediation?.risk,
        ...rev,
        sessionId: session.id, signature: session.signature,
        incidentNumber: session.incidentNumber, approvedBy: session.approvedBy,
        dryRunOutput: session.dryRunOutput, applyOutput: session.applyOutput,
        verification, beforeSnapshot: session.beforeSnapshot, afterSnapshot: after,
      });
      session.changeId = change?.id || null;
      await persist(session);
    } catch { /* ledger is observability — never fail a good remediation over it */ }

    // Attach the RCA files FIRST (closed records often refuse attachments), then
    // link/close duplicates, then close the primary with the RCA in close notes.
    const attached = await attachRCAReports(session);
    const dupes = await handleDuplicateGroup(session, { autoClose: autoCloseDuplicates() });
    session.rcaAttachments = attached;
    session.duplicateGroup = dupes;

    // Close the ticket with the full RCA as close notes.
    if (ticketLive(session)) {
      try {
        await resolveIncident(session.incidentSysId, {
          closeNotes: renderRCADocument(session),
          workNotes: `Verified: ${verification.summary} (${verification.attempts} check(s))`,
          resolution: {
            incidentNumber: session.incidentNumber,
            severity: session.severity,
            podName: session.affected?.[0]?.pod || session.target,
            namespace: session.namespace,
            deploymentName: session.target,
            cluster: session.cluster,
            rootCause: session.rca?.rootCause,
            evidence: session.rca?.evidence || [],
          },
        });
        await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: true });
      } catch (e) {
        await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false, closeError: e.message });
      }
    } else {
      await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
    }
  } catch (e) {
    try { await transition(session, S.FAILED, { error: e.message }); } catch { /* ignore */ }
  }
}

async function noteOnTicket(session, text) {
  if (!ticketLive(session)) return;
  try { await updateRecord("incident", session.incidentSysId, { work_notes: text }); } catch { /* best effort */ }
}

/**
 * Attach the RCA as real files on the incident BEFORE it is closed.
 * Ordering matters: many ServiceNow configurations refuse attachments on closed
 * records. The plain-text RCA stays in close_notes regardless, so an attachment
 * failure (ACL, size, policy) can never cost us the record.
 * @returns {Promise<{html:boolean, pdf:boolean, error?:string}>}
 */
async function attachRCAReports(session) {
  const out = { html: false, pdf: false };
  if (!ticketLive(session)) return out;
  if (process.env.INCIDENT_ATTACH_RCA === "false") return out;
  const base = `RCA_${session.incidentNumber || session.id}`;
  try {
    const { renderRCAHtml, renderRCAPdf } = await import("./incident-rca-report.js");
    try {
      const html = Buffer.from(renderRCAHtml(session), "utf8");
      await attachFile("incident", session.incidentSysId, `${base}.html`, "text/html", html);
      out.html = true;
    } catch (e) { out.error = `html: ${e.message}`; }
    if (process.env.INCIDENT_ATTACH_PDF !== "false") {
      try {
        const pdf = await renderRCAPdf(session);
        await attachFile("incident", session.incidentSysId, `${base}.pdf`, "application/pdf", pdf);
        out.pdf = true;
      } catch (e) { out.error = `${out.error ? out.error + "; " : ""}pdf: ${e.message}`; }
    }
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

/**
 * Link — and optionally close — the other open tickets for this same condition.
 *
 * Deliberately asymmetric: tickets WE raised (identified by our correlation
 * marker) may be auto-closed as duplicates, because cleaning up our own output
 * is safe. A human-raised ticket is only linked and annotated — closing someone
 * else's ticket could destroy context they added, so that stays their decision.
 * @returns {Promise<{primary:string|null, linked:Array, closed:Array, humanOwned:Array}>}
 */
async function handleDuplicateGroup(session, { autoClose } = {}) {
  const result = { primary: session.incidentNumber || null, linked: [], closed: [], humanOwned: [] };
  if (!ticketLive(session)) return result;
  let group = [];
  try { group = await findOpenIncidentsByCorrelation(session.signature); } catch { return result; }
  const others = group.filter((g) => g.sys_id !== session.incidentSysId);
  if (!others.length) return result;

  const primary = { sys_id: session.incidentSysId, number: session.incidentNumber };
  for (const dup of others) {
    const ours = String(dup.correlation_display || "").includes(SNOW_CORRELATION_MARKER);
    try {
      if (!dup.parent_incident) await linkDuplicateIncident(dup.sys_id, primary);
      result.linked.push(dup.number);
      if (ours && autoClose) {
        await closeDuplicateIncident(dup.sys_id, primary);
        result.closed.push(dup.number);
      } else if (!ours) {
        result.humanOwned.push(dup.number);
        await updateRecord("incident", dup.sys_id, {
          work_notes: `Resolved by automation under ${primary.number}, which carries the full RCA. This ticket was raised separately — please review and close if it is the same issue.`,
        });
      }
    } catch { /* one failure must not abort the rest of the group */ }
  }
  return result;
}

/** The single human gate: approve the proposed fix and let the rest run. */
export async function approveSession(sessionId, { actor = "operator" } = {}) {
  await hydrate();
  const session = _sessions.get(sessionId);
  if (!session) throw new Error(`Incident session ${sessionId} not found`);
  if (session.state !== S.AWAITING_APPROVAL) {
    throw new Error(`Session is ${session.state}, not awaiting approval`);
  }
  // Never apply a fix to something that is no longer there: close it instead.
  const here = await checkStillPresent(session).catch(() => ({ verdict: "unknown" }));
  if (here.verdict === "gone") {
    await closeAsGone(session, here.detail, actor);
    throw Object.assign(new Error(`Nothing to fix: ${here.detail}. The incident was closed — the resource was deleted.`), { code: "resource_gone", closed: true });
  }
  await transition(session, S.APPROVED, { approvedBy: actor, approvedAt: nowIso() });
  await noteOnTicket(session, `Fix approved by ${actor}. Applying: ${session.remediation.command}`);
  // Run apply → verify → close in the background; the UI polls the session.
  runRemediationChain(session).catch(() => {});
  return session;
}

/**
 * Re-run the dry-run on demand so the operator can see the preview immediately
 * before committing. Read-only (?dryRun=All) and does NOT change state.
 */
export async function dryRunSession(sessionId) {
  await hydrate();
  const session = _sessions.get(sessionId);
  if (!session) throw new Error(`Incident session ${sessionId} not found`);
  if (!session.remediation?.command) throw new Error("This incident has no proposed fix to dry-run");
  const res = await executeFixCommand(session.remediation.command, { dryRun: true });
  session.dryRunOutput = res.success ? (res.stdout || "dry-run OK") : (res.stderr || "dry-run failed");
  session.dryRunOk = !!res.success;
  session.dryRunAt = nowIso();
  session.updatedAt = nowIso();
  await persist(session);
  return session;
}

/**
 * Re-attempt remediation planning for an ESCALATED session. Useful when the
 * first attempt found no fix for a reason that has since changed (e.g. the
 * workload target now resolves correctly), so an already-raised ticket can
 * become actionable without waiting for a fresh detection cycle.
 */
export async function replanSession(sessionId) {
  await hydrate();
  const session = _sessions.get(sessionId);
  if (!session) throw new Error(`Incident session ${sessionId} not found`);
  if (session.state !== S.ESCALATED) throw new Error(`Session is ${session.state}; re-plan only applies to escalated incidents`);

  const detection = {
    rule: session.rule, signal: session.signal, namespace: session.namespace,
    target: session.target, node: session.node, kind: session.kind,
  };
  const plan = await planRemediation(detection);
  if (!plan || !plan.command) {
    throw new Error(plan?.rationale || `Still no safe automated remediation for ${session.signal}.`);
  }
  const cls = classifyCommand(plan.command);
  if (cls.level === "blocked") throw new Error(`Proposed fix is blocked by guardrails: ${cls.reason}`);

  const dry = await executeFixCommand(plan.command, { dryRun: true });
  if (!dry.success) throw new Error(`Dry-run failed, fix not offered: ${(dry.stderr || "unknown").slice(0, 200)}`);

  // ESCALATED → AWAITING_APPROVAL is an allowed edge.
  await transition(session, S.AWAITING_APPROVAL, {
    remediation: { ...plan, classification: cls },
    dryRunOutput: dry.stdout || "dry-run OK",
    dryRunOk: true,
    dryRunAt: nowIso(),
    escalationReason: null,
    replannedAt: nowIso(),
  });
  await noteOnTicket(session, `Re-planned: automated fix now available — ${plan.command}. Awaiting operator approval.`);
  return session;
}

export async function rejectSession(sessionId, { actor = "operator", reason = "Rejected by operator" } = {}) {
  await hydrate();
  const session = _sessions.get(sessionId);
  if (!session) throw new Error(`Incident session ${sessionId} not found`);
  if (session.state !== S.AWAITING_APPROVAL) {
    throw new Error(`Session is ${session.state}, not awaiting approval`);
  }
  await transition(session, S.REJECTED, { rejectedBy: actor, rejectedAt: nowIso(), rejectionReason: reason });
  await noteOnTicket(session, `Proposed fix REJECTED by ${actor}: ${reason}. Incident remains open for manual handling.`);
  return await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
}

// ---------------------------------------------------------------------------
// Self-heal — close incidents whose condition cleared on its own
// ---------------------------------------------------------------------------
// A condition that clears before anyone acts (pod recovered, node came back,
// rollout finished) must close itself with evidence. Otherwise the queue fills
// with stale tickets that a human has to read and close by hand — the exact
// toil this system exists to eliminate.
const selfHealConfirmScans = () => parseInt(process.env.INCIDENT_SELFHEAL_SCANS || "2", 10);
const _clearedStreak = new Map(); // sessionId -> consecutive scans with no signal

/** States where the condition clearing means "it fixed itself". */
const PRE_ACTION = new Set([S.DETECTED, S.TRIAGED, S.INC_RAISED, S.FIX_PROPOSED, S.DRY_RUN_PASSED, S.AWAITING_APPROVAL, S.ESCALATED]);

/**
 * Given the signatures still firing right now, close any pre-action session
 * whose signature has been absent for SELF_HEAL_CONFIRM_SCANS consecutive scans.
 * @returns {Promise<Array>} sessions that were auto-closed
 */
export async function reconcileSelfHealed(activeSignatures = [], { cluster = "local" } = {}) {
  await hydrate();
  const active = new Set(activeSignatures);
  const healed = [];
  for (const session of _sessions.values()) {
    // Only the scanned cluster's incidents: another cluster's signal is not
    // "cleared" just because this cluster does not show it.
    if (!sameCluster(session.cluster, cluster)) continue;
    if (session.source === "node-rollout") continue; // the rollout watcher closes it, not the detector
    if (!PRE_ACTION.has(session.state)) { _clearedStreak.delete(session.id); continue; }
    if (active.has(session.signature)) {
      _clearedStreak.delete(session.id);
      // When the problem was last really seen — "happening now" and stale expiry
      // read this, not updatedAt (our own re-analysis must not count as activity).
      const prev = Date.parse(session.lastSeenAt || 0);
      session.lastSeenAt = nowIso();
      if (Date.now() - prev > 10 * 60_000) await persist(session).catch(() => {});
      continue;
    }
    const streak = (_clearedStreak.get(session.id) || 0) + 1;
    _clearedStreak.set(session.id, streak);
    if (streak < selfHealConfirmScans()) continue; // require confirmation, avoid flapping

    _clearedStreak.delete(session.id);
    try {
      const verification = { ok: true, summary: `Condition cleared on its own — "${session.signal}" no longer detected across ${streak} consecutive scans. No remediation was applied.`, attempts: streak, selfHealed: true };
      await transition(session, S.RESOLVED, { verification, resolvedAt: nowIso(), selfHealed: true });
      if (ticketLive(session)) {
        session.rcaAttachments = await attachRCAReports(session);
        session.duplicateGroup = await handleDuplicateGroup(session, { autoClose: autoCloseDuplicates() });
        try {
          await resolveIncident(session.incidentSysId, {
            closeCode: "Solved (Permanently)",
            closeNotes: renderRCADocument(session),
            workNotes: `Auto-closed by TCS Agentic AI: the condition self-resolved and was confirmed clear over ${streak} consecutive detection scans.`,
            resolution: {
              incidentNumber: session.incidentNumber, severity: session.severity,
              podName: session.affected?.[0]?.pod || session.target, namespace: session.namespace,
              deploymentName: session.target, cluster: session.cluster,
              rootCause: session.rca?.rootCause, evidence: session.rca?.evidence || [],
            },
          });
          await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: true });
        } catch (e) {
          await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false, closeError: e.message });
        }
      } else {
        await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
      }
      healed.push(session);
    } catch { /* transition refused — leave it alone */ }
  }
  return healed;
}

/**
 * Reconcile the OTHER direction: an admin resolved or closed the ticket directly
 * in ServiceNow. Without this the local session would sit in AWAITING_APPROVAL
 * forever and the operator would be asked to approve a fix for an incident that
 * is already closed — and a later recurrence could not open a fresh ticket.
 * @returns {Promise<Array>} sessions closed because their ticket was closed
 */
export async function reconcileExternalClosures() {
  await hydrate();
  if (!isServiceNowEnabled()) return [];
  const closed = [];
  for (const session of _sessions.values()) {
    if (TERMINAL.has(session.state)) continue;
    // Only pre-action states: never abandon a session mid-apply/verify.
    if (!PRE_ACTION.has(session.state)) continue;
    if (!ticketLive(session)) continue;
    if (!session.snowInstance) {
      // Raised before tickets recorded their instance: if the current instance
      // does not have it, it belongs to a previous one — never touch it again.
      const exists = await ticketExists(session.incidentSysId);
      if (exists === false) { session.previousInstance = true; await persist(session); continue; }
      if (exists === true) { session.snowInstance = currentSnowInstance(); await persist(session); }
    }
    let st = null;
    try { st = await getIncidentState(session.incidentSysId); } catch { continue; }
    if (!st || !st.terminal) continue;
    try {
      await transition(session, S.RESOLVED, {
        resolvedAt: nowIso(),
        closedExternally: true,
        verification: {
          ok: true,
          summary: `Incident ${st.number || session.incidentNumber} was resolved/closed directly in ServiceNow (state ${st.state}${st.closeCode ? `, ${st.closeCode}` : ""}). Local automation stopped tracking it.`,
          attempts: 0,
        },
      });
      await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: true, closedBy: "servicenow" });
      closed.push(session);
    } catch { /* transition refused — leave it */ }
  }
  return closed;
}

/**
 * Unattended sweep: promote every eligible detection into a managed incident.
 * Eligibility is decided by the detector (severity floor + chronic guard); this
 * adds the ticket-budget brake and skips anything already under management.
 * No-op unless INCIDENT_AUTO_ACT=true.
 */
export async function autoPromoteDetections(detections = [], { cluster = "local" } = {}) {
  if (!flags.incidentAutoAct()) return { enabled: false, promoted: [], skipped: detections.length };
  await hydrate();
  await mergeDuplicateSessions({ cluster });
  const live = [..._sessions.values()].filter((s) => !TERMINAL.has(s.state) && sameCluster(s.cluster, cluster));
  const managed = new Set([...live.map((s) => s.signature), ...live.map((s) => problemOf(s.signature)).filter(Boolean)]);
  const promoted = [];
  const skipped = [];
  for (const d of detections) {
    if (!d.autoTicketEligible) { skipped.push({ signature: d.signature, why: d.autoTicketBlockedBy || "not-eligible" }); continue; }
    if (managed.has(d.signature) || managed.has(problemOf(d.signature))) { skipped.push({ signature: d.signature, why: "already-managed" }); continue; }
    // The hourly ticket limit holds back ServiceNow tickets, not incidents: the incident is still
    // raised and shown (with "No ticket — rate limit reached"), and its ticket is retried later.
    try {
      const s = await promoteDetection(d, { cluster, actor: "auto-detect", unattended: true });
      promoted.push({ signature: d.signature, sessionId: s.id, state: s.state, incidentNumber: s.incidentNumber || null });
      managed.add(d.signature); if (problemOf(d.signature)) managed.add(problemOf(d.signature));
    } catch (e) {
      skipped.push({ signature: d.signature, why: e.message });
    }
  }
  return { enabled: true, promoted, skipped };
}

/**
 * One-time backlog sweep: find every OPEN incident this platform raised, group
 * them by correlation_id, and report the duplicate groups. Read-only unless
 * `apply` is set — so an operator can inspect the damage before acting.
 *
 * This exists because duplicates created BEFORE correlation-based dedup are not
 * tracked by any live session and would otherwise stay open indefinitely.
 *
 * @param {object} opts
 * @param {boolean} [opts.apply] link duplicates and close the ones we raised
 * @returns {Promise<{groups:Array, applied:boolean, linked:number, closed:number}>}
 */
export async function reconcileDuplicateBacklog({ apply = false } = {}) {
  if (!isServiceNowEnabled()) return { groups: [], applied: false, linked: 0, closed: 0, error: "ServiceNow is not configured" };
  const { findOurOpenIncidentGroups } = await import("../utils/servicenow-client.js");
  const raw = await findOurOpenIncidentGroups({ limit: 200, minGroupSize: 2 });
  let linked = 0, closed = 0;
  const groups = [];

  for (const g of raw) {
    // Oldest ticket becomes the primary — it carries the earliest evidence and
    // is the one humans have most likely already looked at.
    const sorted = [...g.incidents].sort((a, b) => String(a.sys_created_on).localeCompare(String(b.sys_created_on)));
    const primary = sorted[0];
    const dups = sorted.slice(1);
    const rows = dups.map((d) => ({
      number: d.number, sysId: d.sys_id, state: d.state,
      ours: String(d.correlation_display || "").includes(SNOW_CORRELATION_MARKER),
      alreadyLinked: !!d.parent_incident,
    }));

    if (apply) {
      for (const d of dups) {
        const ours = String(d.correlation_display || "").includes(SNOW_CORRELATION_MARKER);
        try {
          if (!d.parent_incident) { await linkDuplicateIncident(d.sys_id, primary); linked++; }
          if (ours) { await closeDuplicateIncident(d.sys_id, primary); closed++; }
        } catch { /* keep going through the group */ }
      }
    }

    groups.push({
      correlationId: g.correlationId,
      primary: { number: primary.number, sysId: primary.sys_id, shortDescription: primary.short_description, createdOn: primary.sys_created_on },
      duplicates: rows,
      duplicateCount: rows.length,
      ourDuplicates: rows.filter((r) => r.ours).length,
      humanDuplicates: rows.filter((r) => !r.ours).length,
    });
  }
  return { groups, applied: apply, linked, closed, totalGroups: groups.length };
}

/**
 * Revert a ledgered change. Goes through the SAME governance as the original
 * fix — guardrail classification, mandatory dry-run, apply, verify — because a
 * revert is a change, not an escape hatch, and an unverified revert turns one
 * incident into two.
 *
 * The revert is itself recorded in the ledger (`revertOf`), and a work note is
 * added to the originating incident so the audit trail stays followable even
 * after the ticket was closed.
 *
 * @param {string} changeId
 * @param {object} opts
 * @param {boolean} [opts.dryRun] preview only — no mutation
 * @param {string}  [opts.actor]
 * @param {boolean} [opts.useNativeUndo] use `oc rollout undo` instead of the inverse patch
 */
export async function revertChange(changeId, { dryRun = false, actor = "operator", useNativeUndo = false } = {}) {
  const { getChange, computeRevert, recordChange, markReverted } = await import("./change-ledger.js");
  const change = await getChange(changeId);
  if (!change) throw new Error(`Change ${changeId} not found in the ledger`);
  if (change.revertedAt) throw new Error(`Change was already reverted at ${change.revertedAt}`);

  const command = useNativeUndo ? change.nativeUndo : change.revertCommand;
  if (!command) {
    throw new Error(change.revertReason
      || (useNativeUndo ? "No native rollout undo is available for this change." : "This change has no recorded inverse."));
  }
  if (change.namespace && PROTECTED_NS.some((re) => re.test(change.namespace))) {
    throw new Error(`Namespace "${change.namespace}" is protected — revert it manually.`);
  }

  const cls = classifyCommand(command);
  if (cls.level === "blocked") throw new Error(`Revert command blocked by guardrails: ${cls.reason}`);

  // Always dry-run first, even when the caller asked to apply.
  const dry = await executeFixCommand(command, { dryRun: true });
  if (!dry.success) {
    throw new Error(`Revert dry-run failed, nothing was applied: ${(dry.stderr || "unknown").slice(0, 300)}`);
  }
  if (dryRun) {
    return { dryRun: true, command, output: dry.stdout || "dry-run OK", change };
  }

  const beforeSnap = await captureWorkloadSnapshot(change.namespace, change.resourceName);
  const applied = await executeFixCommand(command, { dryRun: false });
  const term = [`$ ${command}`, applied.success ? (applied.stdout || "applied") : (applied.stderr || "failed")];
  if (!applied.success) {
    throw new Error(`Revert failed on apply: ${(applied.stderr || "unknown").slice(0, 300)}`);
  }

  // Verify the revert actually took, using the same health check as a fix.
  let verification = { ok: false, summary: "Not verified." };
  if (change.resourceKind && change.resourceName && change.namespace) {
    const plural = change.resourceKind.endsWith("s") ? change.resourceKind : `${change.resourceKind}s`;
    verification = await verifyRemediation({
      remediation: { verify: { kind: plural, namespace: change.namespace, name: change.resourceName } },
    });
  }
  const afterSnap = await captureWorkloadSnapshot(change.namespace, change.resourceName,
    { excludeTerminating: verification.ok });
  term.push("", `$ oc get pods -n ${change.namespace} | grep ${change.resourceName}`);
  for (const r of afterSnap?.rows || []) term.push(`${r.name}   ${r.ready}   ${r.status}   ${r.restarts}   ${r.age}`);
  term.push("", verification.ok ? `# reverted and verified: ${verification.summary}` : `# revert applied but NOT verified: ${verification.summary}`);

  // The revert is itself a change — invert the before/after so the chain reads
  // correctly and this entry can in turn be reverted.
  const revertRec = await recordChange({
    cluster: change.cluster, namespace: change.namespace,
    resourceKind: change.resourceKind, resourceName: change.resourceName, container: change.container,
    action: `revert_${change.action}`, command, risk: change.risk,
    beforeValue: change.afterValue, afterValue: change.beforeValue,
    revertable: !!change.revertCommand, revertReason: null,
    revertCommand: change.command || null,   // re-applying the original undoes the revert
    nativeUndo: change.nativeUndo || null,
    sessionId: change.sessionId, signature: change.signature,
    incidentNumber: change.incidentNumber, approvedBy: actor,
    dryRunOutput: dry.stdout || null, applyOutput: applied.stdout || null,
    verification, beforeSnapshot: beforeSnap, afterSnapshot: afterSnap,
    revertOf: change.id,
  });
  await markReverted(change.id, { by: actor, revertChangeId: revertRec?.id });

  // Keep the incident record honest — the ticket may already be closed.
  if (change.incidentNumber) {
    const sess = [..._sessions.values()].find((x) => x.id === change.sessionId);
    if (ticketLive(sess)) {
      try {
        await updateRecord("incident", sess.incidentSysId, {
          work_notes: `Remediation REVERTED by ${actor}.\nCommand: ${command}\nVerification: ${verification.summary}\n` +
            `The original fix (${change.command}) has been undone. Review whether the underlying condition has returned.`,
        });
      } catch { /* best effort */ }
    }
  }
  try {
    await logAuditEvent({
      type: "action_taken", severity: verification.ok ? "warn" : "error",
      title: `Change reverted: ${change.action} on ${change.namespace}/${change.resourceName}`,
      details: JSON.stringify({ changeId: change.id, revertChangeId: revertRec?.id, command, actor, verified: verification.ok }),
      namespace: change.namespace, username: actor, source: "change-ledger",
    });
  } catch {}

  return { dryRun: false, command, output: applied.stdout, verification, terminal: term, change: revertRec, revertedId: change.id };
}

export async function listSessions({ cluster, state } = {}) {
  await hydrate();
  let out = [..._sessions.values()];
  if (cluster) out = out.filter((s) => sameCluster(s.cluster, cluster));
  if (state) out = out.filter((s) => s.state === state);
  return out.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export async function getIncidentSession(sessionId) {
  await hydrate();
  return _sessions.get(sessionId) || _archived.get(sessionId) || null;
}

/** RCA document for a session, for download/attachment. */
/** Was the RCA right? Recorded on the session; feeds the RCA accuracy figure. */
export async function recordRcaFeedback(sessionId, { correct, actualCause = null, by = "operator" } = {}) {
  await hydrate();
  const session = _sessions.get(sessionId);
  if (!session) throw Object.assign(new Error(`Incident session ${sessionId} not found`), { status: 404 });
  session.rcaFeedback = { correct: !!correct, actualCause: actualCause ? String(actualCause).slice(0, 400) : null, by, at: nowIso() };
  await persist(session);
  try { await logAuditEvent({ type: "rca_feedback", severity: "info", title: `RCA ${correct ? "confirmed" : "marked wrong"}: ${session.title}`, details: { sessionId, actualCause }, username: by, source: "incident-orchestrator" }); } catch { /* audit optional */ }
  return session.rcaFeedback;
}

/** Share of RCAs confirmed right by the people who resolved the incidents. */
export async function rcaAccuracy({ days = 30, cluster = null } = {}) {
  await hydrate();
  const since = Date.now() - days * 86400000;
  const rated = [..._sessions.values()].filter((s) => s.rcaFeedback && Date.parse(s.rcaFeedback.at) >= since && (!cluster || sameCluster(s.cluster, cluster)));
  const right = rated.filter((s) => s.rcaFeedback.correct).length;
  const byEngine = {};
  for (const s of rated) { const e = s.rca?.engine?.used || "default"; (byEngine[e] ||= { rated: 0, right: 0 }); byEngine[e].rated++; if (s.rcaFeedback.correct) byEngine[e].right++; }
  for (const e of Object.values(byEngine)) e.accuracy = Math.round((e.right / e.rated) * 1000) / 10;
  return { rated: rated.length, right, accuracy: rated.length ? Math.round((right / rated.length) * 1000) / 10 : null, byEngine, days };
}

export async function getSessionRCA(sessionId) {
  const s = await getIncidentSession(sessionId);
  return s ? renderRCADocument(s) : null;
}

/* ─────────────── ServiceNow instance, Start fresh, expiry ─────────────── */

/** The configured ServiceNow instance as a bare host (from Integration settings or env). */
export function currentSnowInstance() {
  const v = String(process.env.SERVICENOW_INSTANCE || "").trim();
  if (!v) return null;
  try { return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).host.toLowerCase(); } catch { return v.toLowerCase(); }
}
const hostOf = (v) => { try { return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).host.toLowerCase(); } catch { return String(v || "").toLowerCase(); } };

/** May the automation still read or update this session's ticket? */
export function ticketLive(session) {
  if (!session?.incidentSysId || !isServiceNowEnabled()) return false;
  if (session.previousInstance || session.archived) return false;
  return !session.snowInstance || session.snowInstance === currentSnowInstance();
}

/**
 * After the ServiceNow instance changed: every ticket raised before the change
 * belongs to the previous instance and is never updated again. Returns the count.
 */
export async function markOtherInstanceTickets(previousInstance) {
  await hydrate();
  const cur = currentSnowInstance(), prev = previousInstance ? hostOf(previousInstance) : null;
  let n = 0;
  for (const s of [..._sessions.values(), ..._archived.values()]) {
    if (!s.incidentSysId || s.previousInstance) continue;
    if ((s.snowInstance && s.snowInstance !== cur) || (!s.snowInstance && prev && prev !== cur)) {
      s.previousInstance = true; s.snowInstance = s.snowInstance || prev; await persist(s); n++;
    }
  }
  return n;
}

// Archived sessions: kept (and persisted) but out of every loop and view.
const _archived = new Map();
let _clusterRunner = (cluster, fn) => fn();
/** index.js provides how to run code against a given cluster (direct access / agent). */
export function setClusterRunner(fn) { _clusterRunner = fn; }

/**
 * Is the problem behind this session still on the cluster? Runs in that cluster's context.
 * → { verdict: "present" | "gone" | "cleared" | "unknown", detail }
 */
export async function checkStillPresent(session) {
  const run = async () => {
    if (session.kind === "node" || (!session.namespace && session.node)) {
      const name = session.node || session.target;
      try {
        const n = await ocpGet(`/api/v1/nodes/${encodeURIComponent(name)}`);
        const ready = (n?.status?.conditions || []).find((c) => c.type === "Ready")?.status === "True";
        return ready ? { verdict: "cleared", detail: `node ${name} is Ready` } : { verdict: "present", detail: `node ${name} is not Ready` };
      } catch (e) { return /404|not found/i.test(e.message) ? { verdict: "gone", detail: `node ${name} no longer exists` } : { verdict: "unknown", detail: e.message }; }
    }
    if (!session.namespace) return { verdict: "unknown", detail: "no namespace recorded" };
    try { await ocpGet(`/api/v1/namespaces/${encodeURIComponent(session.namespace)}`); }
    catch (e) { return /404|not found/i.test(e.message) ? { verdict: "gone", detail: `namespace ${session.namespace} no longer exists` } : { verdict: "unknown", detail: e.message }; }
    if (session.target) {
      const wl = await findWorkload(session.namespace, session.target).catch(() => null);
      const snap = await captureWorkloadSnapshot(session.namespace, session.target, { excludeTerminating: true });
      if (!wl && !(snap?.rows || []).length) return { verdict: "gone", detail: `${session.namespace}/${session.target} no longer exists` };
      const rows = snap?.rows || [];
      if (!rows.length) return { verdict: "cleared", detail: "no pods left for the workload" };
      const bad = rows.filter((r) => !r.healthy);
      return bad.length ? { verdict: "present", detail: `${bad.length} of ${rows.length} pods not healthy (${bad[0].status})` } : { verdict: "cleared", detail: `all ${rows.length} pods healthy` };
    }
    return { verdict: "unknown", detail: "no workload recorded" };
  };
  try { return (await _clusterRunner(session.cluster, run)) || { verdict: "unknown", detail: "cluster not reachable" }; }
  catch (e) { return { verdict: "unknown", detail: e.message }; }
}

/* ───────────── incidents owned by another watcher ───────────── */

/** Still happening: keeps stale expiry and "happening now" right. */
export async function touchManaged(sessionId, now = Date.now()) {
  await hydrate();
  const s = _sessions.get(sessionId);
  if (!s) return null;
  const prev = Date.parse(s.lastSeenAt || 0);
  s.lastSeenAt = new Date(now).toISOString();
  if (now - prev > 10 * 60_000) await persist(s);
  return s;
}

/** The watcher that raised it says the problem is over: resolve and close, with its summary on the ticket. */
export async function closeManaged(sessionId, summary) {
  await hydrate();
  const s = _sessions.get(sessionId);
  if (!s || TERMINAL.has(s.state)) return s || null;
  const verification = { ok: true, summary, attempts: 0 };
  if (TRANSITIONS[s.state]?.includes(S.RESOLVED)) await transition(s, S.RESOLVED, { resolvedAt: nowIso(), verification });
  if (ticketLive(s)) {
    try {
      await resolveIncident(s.incidentSysId, { closeCode: "Solved (Permanently)", closeNotes: `${summary}\n\n${renderRCADocument(s)}`, workNotes: `Closed by TCS Agentic AI: ${summary}`, resolution: { incidentNumber: s.incidentNumber, severity: s.severity, cluster: s.cluster, rootCause: s.rca?.rootCause, evidence: s.rca?.evidence || [] } });
      await transition(s, S.CLOSED, { closedAt: nowIso(), ticketClosed: true });
    } catch (e) { await transition(s, S.CLOSED, { closedAt: nowIso(), ticketClosed: false, closeError: e.message }); }
  } else if (s.state === S.RESOLVED) await transition(s, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
  return s;
}

/* ───────────── deleted resources ───────────── */

// Open incidents whose namespace, workload or node was deleted. In-flight fixes
// (approved / remediating / verifying) are left to finish their own chain.
const GONE_STATES = new Set([...PRE_ACTION, S.FAILED, S.ROLLED_BACK, S.REJECTED]);
const _goneStreak = new Map(); // sessionId -> consecutive "workload gone" checks

/** Close one incident because what it is about no longer exists. */
/** Closure notes for a ticket whose resource was deleted: what was seen, what was found. */
export function goneClosureNotes(session, detail, at = nowIso()) {
  const L = [];
  L.push("CLOSURE — RESOURCE DELETED (closed by TCS Agentic AI)");
  L.push("");
  L.push(`Cluster: ${session.cluster || "local"} · Namespace: ${session.namespace || "—"} · Workload: ${session.target || session.node || "—"}`);
  L.push("");
  L.push("What the product observed");
  L.push(`- Detected: ${session.detectedAt || "—"} — ${session.signal || session.title || "condition"}${session.severity ? ` (${session.severity})` : ""}`);
  if (session.lastSeenAt) L.push(`- Last seen on the cluster: ${session.lastSeenAt}`);
  if (session.rca?.rootCause) L.push(`- Root cause at the time: ${session.rca.rootCause}`);
  if (session.remediation?.command || session.sopPlan?.summary) L.push(`- Proposed fix (not applied): ${session.sopPlan?.summary || session.remediation.command}`);
  L.push("");
  L.push("What was found at closure");
  L.push(`- ${at}: ${detail} (checked against the cluster API${/^(namespace|node) /.test(detail) ? "" : " on two consecutive checks"}).`);
  L.push("- The affected resource no longer exists, so the condition cannot recur from it and there is nothing to remediate.");
  L.push("");
  L.push("Action taken");
  L.push("- No remediation was applied. Incident closed automatically. If the application was deleted by mistake, redeploy it; a new incident is raised if the problem returns.");
  return L.join("\n");
}

export async function closeAsGone(session, detail, by = "system") {
  const summary = `Resource deleted: ${detail}. Nothing to fix — closed automatically. No remediation was applied.`;
  if (TRANSITIONS[session.state]?.includes(S.RESOLVED)) {
    await transition(session, S.RESOLVED, { resolvedAt: nowIso(), resourceGone: { at: nowIso(), detail, by }, verification: { ok: true, summary, attempts: 0 } });
  } else {
    session.resourceGone = { at: nowIso(), detail, by };
  }
  if (ticketLive(session)) {
    try {
      await resolveIncident(session.incidentSysId, {
        closeCode: process.env.INCIDENT_GONE_CLOSE_CODE || "Not Solved (Not Reproducible)",
        closeNotes: goneClosureNotes(session, detail),
        workNotes: `TCS Agentic AI: ${detail}. The resource was deleted; nothing to remediate — closing the incident.${by !== "system" ? ` (Detected when ${by} tried to apply the fix.)` : ""}`,
        resolution: { incidentNumber: session.incidentNumber, severity: session.severity, namespace: session.namespace, deploymentName: session.target, cluster: session.cluster, rootCause: session.rca?.rootCause, evidence: session.rca?.evidence || [] },
      });
      await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: true });
    } catch (e) {
      await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false, closeError: e.message });
    }
  } else {
    await transition(session, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
  }
  _clearedStreak.delete(session.id); _goneStreak.delete(session.id);
  return session;
}

/**
 * Check open incidents against their cluster and close the ones whose resource
 * was deleted. A deleted namespace or node closes at once (the API answers 404);
 * a deleted workload must be gone on two checks in a row, so a GitOps
 * delete-and-recreate does not close a live problem. An unreachable cluster
 * closes nothing. Each incident is checked at most every `everyMs`.
 */
export async function closeGone({ now = Date.now(), check = checkStillPresent, everyMs = 5 * 60_000, limit = 25 } = {}) {
  await hydrate();
  const closed = [];
  let checked = 0;
  for (const s of [..._sessions.values()]) {
    if (!GONE_STATES.has(s.state)) continue;
    if (s.goneCheckedAt && now - Date.parse(s.goneCheckedAt) < everyMs) continue;
    if (checked++ >= limit) break;
    s.goneCheckedAt = new Date(now).toISOString();
    const r = await check(s).catch(() => ({ verdict: "unknown" }));
    if (r.verdict !== "gone") { _goneStreak.delete(s.id); continue; }
    const definitive = /^(namespace|node) /.test(r.detail || "");
    const streak = (_goneStreak.get(s.id) || 0) + 1;
    _goneStreak.set(s.id, streak);
    if (!definitive && streak < 2) continue;
    try { closed.push(await closeAsGone(s, r.detail)); } catch { await persist(s).catch(() => {}); }
  }
  return closed;
}

/** Sessions of a cluster that Start fresh would archive (not already archived). */
export async function sessionsOfCluster(cluster, { before = null } = {}) {
  await hydrate();
  return [..._sessions.values()].filter((s) => sameCluster(s.cluster, cluster) && (!before || Date.parse(s.detectedAt || s.updatedAt || 0) <= Date.parse(before)));
}

/** Move sessions to the archive. meta = { resetId, by, reason, verdicts: {id: verdict} } */
export async function archiveSessions(ids, { resetId, by = "operator", reason = "Start fresh", verdicts = {} } = {}) {
  await hydrate();
  let n = 0;
  for (const id of ids) {
    const s = _sessions.get(id);
    if (!s) continue;
    s.archived = { at: nowIso(), by, resetId, reason, check: verdicts[id] || null };
    _sessions.delete(id); _archived.set(id, s); _clearedStreak.delete(id);
    await persist(s); n++;
  }
  return n;
}

/** Undo a Start fresh: bring its sessions back. */
export async function restoreArchived(resetId) {
  let n = 0;
  if (await initTable()) {
    try {
      const r = await query(`SELECT data FROM incident_sessions WHERE data->'archived'->>'resetId' = $1`, [resetId]);
      for (const row of r?.rows || []) if (row.data?.id && !_archived.has(row.data.id)) _archived.set(row.data.id, row.data);
    } catch { /* memory only */ }
  }
  for (const [id, s] of [..._archived]) {
    if (s.archived?.resetId !== resetId) continue;
    delete s.archived; _archived.delete(id); _sessions.set(id, s); await persist(s); n++;
  }
  return n;
}

/** Archived sessions of a cluster (the "Everything (archive)" view). */
export async function listArchivedSessions({ cluster, limit = 200 } = {}) {
  const out = new Map([..._archived].filter(([, s]) => sameCluster(s.cluster, cluster)));
  if (await initTable()) {
    try {
      const r = await query(`SELECT data FROM incident_sessions WHERE data ? 'archived' ORDER BY updated_at DESC LIMIT $1`, [Math.min(1000, limit * 3)]);
      for (const row of r?.rows || []) if (row.data?.id && sameCluster(row.data.cluster, cluster)) out.set(row.data.id, row.data);
    } catch { /* memory only */ }
  }
  return [...out.values()].sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0)).slice(0, limit);
}

/** Remove archived sessions older than the retention (default 90 days). */
export async function purgeArchived({ days = 90 } = {}) {
  const cut = Date.now() - days * 86400000;
  let n = 0;
  for (const [id, s] of [..._archived]) if (Date.parse(s.archived?.at || 0) < cut) { _archived.delete(id); n++; }
  if (await initTable()) {
    try { const r = await query(`DELETE FROM incident_sessions WHERE data ? 'archived' AND (data->'archived'->>'at')::timestamptz < $1`, [new Date(cut).toISOString()]); n = Math.max(n, r?.rowCount || 0); } catch { /* ignore */ }
  }
  return n;
}

/**
 * Automatic expiry, so the page does not fill up with old records again:
 *  - waiting incidents not updated for `staleHours` are checked on their cluster:
 *    gone or cleared → closed as cleared; still there → kept (checked again later)
 *  - finished (closed) incidents older than `keepClosedDays` move to the archive
 */
export async function expireStale({ staleHours = 24, keepClosedDays = 7, now = Date.now(), check = checkStillPresent } = {}) {
  await hydrate();
  const out = { cleared: [], kept: [], archived: 0 };
  for (const s of [..._sessions.values()]) {
    // Real activity only: the last time the problem was seen, a person acted, or
    // the last check. Background re-analysis updates updatedAt and must not keep
    // an incident alive forever.
    const last = Math.max(Date.parse(s.lastCheckedAt || 0) || 0, Date.parse(s.lastSeenAt || 0) || 0, Date.parse(s.approvedAt || 0) || 0, Date.parse(s.detectedAt || 0) || 0);
    if (PRE_ACTION.has(s.state) && now - last > staleHours * 3600000) {
      const r = await check(s);
      s.lastCheckedAt = new Date(now).toISOString();
      if (r.verdict === "gone" || r.verdict === "cleared") {
        try {
          await transition(s, S.RESOLVED, { resolvedAt: nowIso(), selfHealed: true, expired: true,
            verification: { ok: true, summary: `No longer on the cluster (${r.detail}) — closed automatically after ${staleHours} h without activity. No remediation was applied.`, attempts: 0 } });
          await noteOnTicket(s, `Closed by TCS Agentic AI: ${r.detail}. No remediation was applied.`);
          await transition(s, S.CLOSED, { closedAt: nowIso(), ticketClosed: false });
          out.cleared.push(s.id);
        } catch { await persist(s); }
      } else { await persist(s); out.kept.push(s.id); }
    }
    if (TERMINAL.has(s.state) && now - Date.parse(s.closedAt || s.updatedAt || 0) > keepClosedDays * 86400000) {
      out.archived += await archiveSessions([s.id], { resetId: "auto-expiry", by: "system", reason: `Closed more than ${keepClosedDays} days ago` });
    }
  }
  return out;
}

/** Test hook: put sessions in memory without a database. */
export function _seedSessionsForTest(list = []) { _hydrated = true; _sessions.clear(); _archived.clear(); for (const s of list) _sessions.set(s.id, { history: [], ...s }); }


/* ───────────── one incident per problem ───────────── */

/**
 * The problem a signature names, without the rule: "wl:shop:cart" and
 * "crashLoop:shop:cart" are both "shop:cart". Null when there is no workload
 * or node to tell problems apart (cluster-wide signals keep their rule).
 */
export function problemOf(signature = "") {
  const parts = String(signature).split(":");
  if (parts.length < 3) return null;
  const tail = parts.slice(1).join(":");
  const owner = parts.slice(2).join(":");
  return !owner || owner === "-" ? null : `p:${tail}`;
}
export const sameProblem = (a, b) => { const x = problemOf(a); return !!x && x === problemOf(b); };

const IN_FIX = new Set([S.APPROVED, S.REMEDIATING, S.VERIFYING]);
const STAGE = { [S.APPROVED]: 9, [S.REMEDIATING]: 9, [S.VERIFYING]: 9, [S.AWAITING_APPROVAL]: 5, [S.DRY_RUN_PASSED]: 4, [S.FIX_PROPOSED]: 3, [S.ESCALATED]: 3, [S.INC_RAISED]: 2, [S.TRIAGED]: 1, [S.DETECTED]: 0 };

/**
 * Clean up duplicates already open: per cluster and problem, keep one waiting
 * incident (furthest along, with a ticket, oldest) and archive the others as
 * "Duplicate of …" (their ticket gets a note). Incidents being fixed are never touched.
 */
export async function mergeDuplicateSessions({ cluster = null } = {}) {
  await hydrate();
  const groups = new Map();
  for (const s of _sessions.values()) {
    if (!PRE_ACTION.has(s.state) && !IN_FIX.has(s.state)) continue;
    if (cluster && !sameCluster(s.cluster, cluster)) continue;
    const p = problemOf(s.signature);
    if (!p) continue;
    const k = `${clusterKey(s.cluster)}|${p}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(s);
  }
  const merged = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (STAGE[b.state] ?? 0) - (STAGE[a.state] ?? 0) || (b.incidentSysId ? 1 : 0) - (a.incidentSysId ? 1 : 0) || Date.parse(a.detectedAt || 0) - Date.parse(b.detectedAt || 0));
    const [keep, ...rest] = list;
    const dups = rest.filter((d) => PRE_ACTION.has(d.state)); // a fix in progress is never archived
    for (const d of dups) {
      keep.signals = [...new Set([...(keep.signals || [keep.signal]), ...(d.signals || [d.signal])].filter(Boolean))];
      await noteOnTicket(d, `Duplicate of ${keep.incidentNumber || keep.id} for the same problem (${keep.namespace}/${keep.target}). Tracked there by TCS Agentic AI.`);
      await archiveSessions([d.id], { resetId: "duplicate", by: "system", reason: `Duplicate of ${keep.incidentNumber || keep.title}` });
      merged.push({ kept: keep.id, archived: d.id });
    }
    await persist(keep);
  }
  return merged;
}

/* ───────────── the root cause must come from AI ───────────── */

const AI_RETRY_MAX = Math.max(1, Number(process.env.RCA_AI_RETRIES || 5));

/**
 * Work the root cause out again for a waiting incident (on its cluster). The
 * new RCA replaces the old one when it was done by AI, or scores higher.
 * → { updated, aiAnalysed, engine, score, reason }
 */
export async function reanalyzeRCA(sessionId, { by = "system" } = {}) {
  await hydrate();
  const s = _sessions.get(sessionId);
  if (!s) throw Object.assign(new Error(`Incident session ${sessionId} not found`), { status: 404 });
  if (TERMINAL.has(s.state)) throw Object.assign(new Error("This incident is closed"), { status: 409 });
  const d = { rule: s.rule, signal: s.signal, signals: s.signals, namespace: s.namespace, target: s.target, node: s.node, kind: s.kind,
    thresholdStandard: s.thresholdStandard, dwellMinutes: s.dwellMinutes, symptomCount: s.symptomCount, correlation: s.correlation,
    occurrences: s.occurrences, affected: s.affected || [], evidence: s.evidence || [], cluster: s.cluster, severity: s.severity };
  s.rcaAttempts = (s.rcaAttempts || 0) + 1;
  s.rcaLastTry = nowIso();
  let rca = null;
  try { rca = await _clusterRunner(s.cluster, () => buildRCA(d)); } catch (e) { rca = null; s.rcaLastError = e.message; }
  const old = s.rca || {};
  const better = rca && (rca.aiAnalysed && !old.aiAnalysed || (rca.aiAnalysed === !!old.aiAnalysed && (rca.confidenceScore || 0) > (old.confidenceScore || 0)));
  if (better) { s.rca = { ...rca, reanalyzedAt: nowIso(), reanalyzedBy: by }; s.rcaLastError = null; }
  // A memory fix planned before sizing existed (just "double it"): size it from measured use now.
  if (s.state === S.AWAITING_APPROVAL && s.remediation?.action === "increase_memory" && !s.remediation.sizing) {
    try {
      const plan = await _clusterRunner(s.cluster, () => planRemediation(d));
      if (plan?.action === "increase_memory" && plan.command) {
        const dry = await _clusterRunner(s.cluster, () => executeFixCommand(plan.command, { dryRun: true }));
        if (dry?.success) Object.assign(s, { remediation: { ...plan, classification: classifyCommand(plan.command) }, dryRunOutput: dry.stdout || "dry-run OK", dryRunOk: true, dryRunAt: nowIso(), simulation: null });
      }
    } catch { /* keep the previous fix */ }
  }
  else if (rca && !rca.aiAnalysed) s.rcaLastError = rca.aiUnavailableReason || "No AI model answered";
  await persist(s);
  return { updated: !!better, aiAnalysed: !!s.rca?.aiAnalysed, engine: s.rca?.engine?.used || null, score: s.rca?.confidenceScore ?? null, reason: s.rcaLastError || null, attempts: s.rcaAttempts };
}

/** Background: waiting incidents whose root cause is not from AI yet are retried (backing off, up to RCA_AI_RETRIES). */
export async function retryMissingAI({ now = Date.now(), limit = 3 } = {}) {
  await hydrate();
  const due = [..._sessions.values()].filter((s) => PRE_ACTION.has(s.state) && s.rca && !s.rca.aiAnalysed && (s.rcaAttempts || 0) < AI_RETRY_MAX
    && now - Date.parse(s.rcaLastTry || s.updatedAt || 0) > Math.min(30, 2 ** (s.rcaAttempts || 0)) * 60_000);
  const out = [];
  for (const s of due.slice(0, limit)) out.push({ id: s.id, ...(await reanalyzeRCA(s.id).catch((e) => ({ error: e.message }))) });
  return out;
}
export const aiRetryMax = () => AI_RETRY_MAX;


/* ───────────── insights: every incident of a cluster, live and archived ───────────── */

/** All incidents of a cluster (live and archived) — for recurrence and insights. */
export async function allSessionsOf(cluster, { limit = 1000 } = {}) {
  await hydrate();
  const out = new Map();
  for (const s of [..._sessions.values(), ..._archived.values()]) if (sameCluster(s.cluster, cluster)) out.set(s.id, s);
  if (await initTable()) {
    try {
      const r = await query(`SELECT data FROM incident_sessions WHERE updated_at > NOW() - INTERVAL '90 days' ORDER BY updated_at DESC LIMIT $1`, [limit]);
      for (const row of r?.rows || []) if (row.data?.id && !out.has(row.data.id) && sameCluster(row.data.cluster, cluster)) out.set(row.data.id, row.data);
    } catch { /* memory only */ }
  }
  return [...out.values()];
}

/** Remember AI insight text (and a Problem record) on an incident. */
export async function saveInsights(sessionId, patch) {
  await hydrate();
  const s = _sessions.get(sessionId) || _archived.get(sessionId);
  if (!s) return null;
  Object.assign(s, patch);
  await persist(s);
  return s;
}

/** The RCA as it stood before the fix (post-fix fields removed). */
export function beforeFixView(s) {
  const cut = s.approvedAt ? Date.parse(s.approvedAt) : Infinity;
  const { applyOutput, verification, afterSnapshot, stability, gitops, resolvedAt, closedAt, ticketClosed, rcaAttachments, terminal, ...rest } = s;
  return { ...rest, _stage: "before", state: s.approvedAt ? "awaiting_approval" : s.state,
    history: (s.history || []).filter((h) => Date.parse(h.at) <= cut) };
}


/* ───────────── war room (SEV-1) and the agent conversation ───────────── */

const WARROOM_SEVS = () => String(process.env.WARROOM_SEVERITIES || "SEV-1").split(",").map((x) => x.trim().toUpperCase());
const inWarRoom = (s) => WARROOM_SEVS().includes(String(s.severity || "").toUpperCase());
const hhmm = (d = new Date()) => d.toISOString().slice(11, 16);

/** Add a line to the incident's agent conversation (shown on Agent network). */
export function logAgent(session, from, to, text, result = null) {
  session.agentLog = [...(session.agentLog || []), { at: nowIso(), from, to, text: String(text).slice(0, 300), result: result ? String(result).slice(0, 300) : null }].slice(-60);
}

/** Post to the incident's war room (kept on the incident; also sent to the notification channels). */
// War-room kinds the ticket already records in its own words (approval note, resolution with the RCA).
const TICKET_HAS = new Set(["approved", "resolved", "status"]);

export async function warRoomPost(session, text, { who = "AI", kind = "update" } = {}) {
  session.warroom = [...(session.warroom || []), { at: nowIso(), who, text: String(text).slice(0, 800), kind }].slice(-100);
  // The same conversation on the ServiceNow incident, as work notes (internal).
  if (!TICKET_HAS.has(kind) && ticketLive(session) && String(process.env.WARROOM_TO_SERVICENOW || "on").toLowerCase() !== "off") {
    noteOnTicket(session, `[War room · ${who === "AI" ? "TCS Agentic AI" : who}] ${text}`).catch(() => {});
    logAgent(session, "TCS Agentic AI", "ServiceNow", `work note on ${session.incidentNumber}: ${String(text).slice(0, 60)}`);
  }
  try {
    const { notify } = await import("./notifications.js");
    await notify({ type: "warroom", severity: session.severity === "SEV-1" ? "critical" : "warning", title: `War room · ${session.incidentNumber || session.id} · ${session.title}`, message: `${who === "AI" ? "" : `${who}: `}${text}\nOpen: ${consoleLink(session)}`, link: consoleLink(session) });
    logAgent(session, "TCS Agentic AI", "Teams / Slack", `war room: ${String(text).slice(0, 80)}`);
  } catch { /* channels optional */ }
}

/** What each step means for the war room and the agent conversation. */
function onStep(s, from, to) {
  if (to === S.INC_RAISED && s.incidentNumber) logAgent(s, "TCS Agentic AI", "ServiceNow", `${s.reusedExistingTicket ? "attach to existing" : "raise"} ${s.severity} ${s.incidentNumber}${s.itilPriority ? ` (${s.itilPriority})` : ""}`, s.incidentNumber);
  if (to === S.APPROVED) logAgent(s, s.autoApproved ? "Auto-remediation policy" : (s.approvedBy || "operator"), "TCS Agentic AI", `approved the fix: ${s.remediation?.command || ""}`);
  if (to === S.CLOSED && s.closedExternally) logAgent(s, "ServiceNow", "TCS Agentic AI", `${s.incidentNumber} was closed in ServiceNow`);
  if (to === S.CLOSED && s.ticketClosed && !s.closedExternally) logAgent(s, "TCS Agentic AI", "ServiceNow", `resolve ${s.incidentNumber} with the final RCA attached`);
  if (to === S.CLOSED && s.resolvedAt && !s.resolvedNotified) notifyResolved(s).catch(() => {});
  if (!inWarRoom(s)) return;
  const r = s.rca || {};
  const post = (t, kind) => { warRoomPost(s, t, { kind }).catch(() => {}); };
  if (to === S.TRIAGED && !(s.warroom || []).length) {
    s.warroomSummary = { impact: r.impact || s.signal || "", owner: null, status: "investigating", next: "root cause and fix", openedAt: nowIso() };
    post(`Incident opened ${hhmm()} — ${s.title}. ${r.impact ? `Impact: ${r.impact} ` : ""}Root cause${r.confidenceScore != null ? ` (${r.confidenceScore})` : ""}: ${r.rootCause || "being worked out"}.`, "opened");
  }
  if (to === S.AWAITING_APPROVAL) { s.warroomSummary = { ...(s.warroomSummary || {}), status: "fix ready", next: `approve: ${s.remediation?.command || "fix"}` }; post(`Fix ready (dry run passed): ${s.remediation?.command || ""}. Waiting for approval.`, "fix"); }
  if (to === S.APPROVED) { s.warroomSummary = { ...(s.warroomSummary || {}), owner: s.approvedBy || s.warroomSummary?.owner, status: "fixing" }; if (!s.autoApproved && s.approvedBy) assignTicket(s, s.approvedBy).catch(() => {}); post(`${s.autoApproved ? "Auto-remediation policy" : s.approvedBy || "Operator"} approved the fix — applying.`, "approved"); }
  if (to === S.RESOLVED) { s.warroomSummary = { ...(s.warroomSummary || {}), status: `mitigated ${hhmm()}`, next: s.recurrenceWhy ? `permanent fix: ${s.recurrenceWhy}` : "post-incident review" }; post(`${hhmm()} resolved. ${s.verification?.summary || ""} Timeline and RCA updated.${s.remediation?.reversible ? " Undo available." : ""}`, "resolved"); }
  if (to === S.ROLLED_BACK) { s.warroomSummary = { ...(s.warroomSummary || {}), status: "fix rolled back", next: "a person to decide" }; post(`The fix did not hold and was rolled back. ${s.verification?.summary || ""}`, "rolledback"); }
  if (to === S.ESCALATED) { s.warroomSummary = { ...(s.warroomSummary || {}), status: "escalated", next: "a person to investigate" }; post(`Escalated: ${s.escalationReason || "no safe automatic fix"}.`, "escalated"); }
}

/**
 * "✓ Resolved" message to Teams / Slack for every incident that ends resolved:
 * fixed by approval, fixed automatically, or cleared on its own. Records that
 * expired after a quiet day are not announced. NOTIFY_RESOLVED=off turns it off.
 */
async function notifyResolved(s) {
  if (String(process.env.NOTIFY_RESOLVED || "on").toLowerCase() === "off" || s.expired) return;
  s.resolvedNotified = true;
  try {
    const { resolvedMessage } = await import("./incident-status.js");
    const { notify } = await import("./notifications.js");
    const m = resolvedMessage(s, { link: consoleLink(s) });
    await notify({ type: "incident_resolved", severity: "info", matchSeverity: s.severity === "SEV-1" || s.severity === "SEV-2" ? "critical" : "warning", rateKey: `incident_resolved:${s.id}`, namespace: s.namespace, title: m.title, message: `${m.message}\nOpen: ${consoleLink(s)}`, link: consoleLink(s), actions: m.actions });
    logAgent(s, "TCS Agentic AI", "Teams / Slack", `resolved: ${s.title}`);
    await persist(s);
  } catch { /* channels optional */ }
}

/** A person's message in the war room. */
export async function warRoomSay(sessionId, { who, text }) {
  await hydrate();
  const s = _sessions.get(sessionId) || _archived.get(sessionId);
  if (!s) throw Object.assign(new Error("Incident not found"), { status: 404 });
  await warRoomPost(s, text, { who, kind: "person" });
  await persist(s);
  return s.warroom;
}
/** Save / publish the customer status update draft. */
export async function setStatusUpdate(sessionId, patch) {
  await hydrate();
  const s = _sessions.get(sessionId) || _archived.get(sessionId);
  if (!s) throw Object.assign(new Error("Incident not found"), { status: 404 });
  s.statusUpdate = { ...(s.statusUpdate || {}), ...patch };
  if (patch.publishedBy) {
    try { const { notify } = await import("./notifications.js"); await notify({ type: "status_update", severity: "info", title: `Status update · ${s.title}`, message: s.statusUpdate.text }); } catch { /* optional */ }
    // Customer-visible on the incident (Additional comments), so the caller sees it on the portal.
    if (ticketLive(s)) {
      try { await updateRecord("incident", s.incidentSysId, { comments: s.statusUpdate.text }); s.statusUpdate.onTicket = true; logAgent(s, "TCS Agentic AI", "ServiceNow", `customer update on ${s.incidentNumber} (additional comments)`); }
      catch (e) { s.statusUpdate.onTicket = false; s.statusUpdate.ticketError = e.message; }
    }
    await warRoomPost(s, `Customer status update published by ${patch.publishedBy}: “${s.statusUpdate.text}”`, { kind: "status" });
  }
  await persist(s);
  return s.statusUpdate;
}


/* ───────────── memory sizing for OOM kills (measured, then AI-reviewed) ───────────── */

/** Usage, growth and limits for one container, read from the cluster (Prometheus best effort). */
async function sizingFacts({ ns, wname, container, limitMi, requestMi }) {
  const f = { limitMi, requestMi, usage: null, growthMiPerH: null, maxNodeMi: null, limitRangeMaxMi: null, quotaLeftMi: null };
  const sel = `namespace="${ns}",pod=~"${wname}-.*",container="${container}"`;
  try {
    const PR = await import("./prometheus.js");
    const q = async (expr) => { const v = Number((await withSoftTimeout(PR.promQuery(expr), 10_000, null))?.[0]?.value?.[1]); return Number.isFinite(v) ? v : null; };
    const MiB = 1048576;
    const peak = await q(`max_over_time(max(container_memory_working_set_bytes{${sel}})[7d:5m])`);
    if (peak != null) {
      const p95 = await q(`quantile_over_time(0.95, max(container_memory_working_set_bytes{${sel}})[7d:5m])`);
      const n = await q(`count_over_time(max(container_memory_working_set_bytes{${sel}})[7d:5m])`);
      f.usage = { peakMi: peak / MiB, p95Mi: p95 != null ? p95 / MiB : null, samples: n || 0 };
      const g = await q(`deriv(max(container_memory_working_set_bytes{${sel}})[6h:5m])`);
      if (g != null) f.growthMiPerH = (g * 3600) / MiB;
    }
  } catch { /* no metrics: the OOM bump only */ }
  try {
    const nodes = (await ocpGet("/api/v1/nodes"))?.items || [];
    const mem = nodes.filter((n) => !n.spec?.unschedulable && !(n.spec?.taints || []).some((t) => t.effect === "NoSchedule"))
      .map((n) => parseMemToMi(n.status?.allocatable?.memory)).filter(Boolean);
    if (mem.length) f.maxNodeMi = Math.max(...mem);
  } catch { /* optional */ }
  try {
    const lr = (await ocpGet(`/api/v1/namespaces/${ns}/limitranges`))?.items || [];
    const max = lr.flatMap((x) => x.spec?.limits || []).filter((l) => l.type === "Container" && l.max?.memory).map((l) => parseMemToMi(l.max.memory));
    if (max.length) f.limitRangeMaxMi = Math.min(...max);
  } catch { /* optional */ }
  try {
    const rq = (await ocpGet(`/api/v1/namespaces/${ns}/resourcequotas`))?.items || [];
    for (const r of rq) {
      const h = r.status?.hard?.["requests.memory"], u = r.status?.used?.["requests.memory"];
      if (h) { const left = parseMemToMi(h) - (parseMemToMi(u) || 0); f.quotaLeftMi = f.quotaLeftMi == null ? left : Math.min(f.quotaLeftMi, left); }
    }
  } catch { /* optional */ }
  return f;
}

/** Measure, recommend, then let the root cause engine review the number within safe bounds. */
async function sizeMemory({ ns, wname, container, limitMi, requestMi, d }) {
  const MS = await import("./memory-sizing.js");
  const facts = await sizingFacts({ ns, wname, container, limitMi, requestMi });
  let rec = MS.recommend(facts);
  rec.measured = { peakMi: facts.usage?.peakMi != null ? Math.round(facts.usage.peakMi) : null, p95Mi: facts.usage?.p95Mi != null ? Math.round(facts.usage.p95Mi) : null, growthMiPerH: facts.growthMiPerH != null ? Math.round(facts.growthMiPerH * 10) / 10 : null, maxNodeMi: facts.maxNodeMi, limitRangeMaxMi: facts.limitRangeMaxMi, quotaLeftMi: facts.quotaLeftMi };
  if (!rec.fits || !llmEnabled()) return rec;
  try {
    const settings = await RCAE.getSettings(d?.cluster || "local");
    const pl = RCAE.plan(settings, { avail: await RCAE.availability() });
    for (const eng of pl.order.length ? pl.order : [null]) {
      const o = eng ? await RCAE.optsFor(eng) : { tier: "deep" };
      if (!o) continue;
      const ai = await withSoftTimeout(classifyJSON({
        system: "You are a Kubernetes capacity engineer sizing a container's memory after an OOM kill. Use only the measurements given. Output JSON only.",
        prompt: `Container ${container} of ${ns}/${wname} was OOM-killed at a ${limitMi} Mi limit (request ${requestMi ?? "not set"} Mi).
Measured (7 days, all pods): peak ${rec.measured.peakMi ?? "unknown"} Mi, p95 ${rec.measured.p95Mi ?? "unknown"} Mi, growth ${rec.measured.growthMiPerH ?? "unknown"} Mi/h.
Largest node: ${facts.maxNodeMi ?? "unknown"} Mi allocatable. LimitRange max: ${facts.limitRangeMaxMi ?? "none"} Mi. Quota left: ${facts.quotaLeftMi ?? "none"} Mi.
Signal: ${d?.signal || "OOMKilled"}.
Calculated recommendation: limit ${rec.limitMi} Mi${rec.requestMi ? `, request ${rec.requestMi} Mi` : ""} because: ${rec.basis.join("; ")}.
The limit must be between ${rec.floorMi} and ${rec.maxMi} Mi. Review it: keep it or change it, and say why in one sentence that cites the measurements.
JSON: {"limitMi": <number>, "reasoning": "..."}`,
        maxTokens: 250, ...o,
      }), 30_000, null);
      if (ai?.limitMi) { rec = MS.acceptAI(rec, ai); rec.ai = rec.ai ? { ...rec.ai, engine: eng || "default" } : null; break; }
    }
  } catch { /* the calculated value stands */ }
  return rec;
}


/**
 * Check the memory-sizing data path for one container, exactly as an OOM fix
 * would read it (same queries, same cluster context): what was measured, and
 * which part failed if anything did.
 */
export async function sizingCheck({ cluster = "local", namespace, workload, container }) {
  return _clusterRunner(cluster, async () => {
    const out = { cluster, namespace, workload, container, prometheus: null, measured: null, bounds: null, recommendation: null };
    try {
      const PR = await import("./prometheus.js");
      const t0 = Date.now();
      const up = await withSoftTimeout(PR.promQuery("count(up)"), 10_000, null);
      out.prometheus = { reachable: !!up, ms: Date.now() - t0, targetsUp: Number(up?.[0]?.value?.[1]) || null };
    } catch (e) { out.prometheus = { reachable: false, error: e.message }; }
    let c = container, limitMi = null, requestMi = null;
    try {
      const wl = await findWorkload(namespace, workload);
      const cs = wl?.obj?.spec?.template?.spec?.containers || [];
      const x = (c && cs.find((y) => y.name === c)) || cs[0];
      if (x) { c = x.name; limitMi = parseMemToMi(x.resources?.limits?.memory); requestMi = parseMemToMi(x.resources?.requests?.memory); }
      out.container = c;
      out.current = { limit: x?.resources?.limits?.memory || null, request: x?.resources?.requests?.memory || null, found: !!wl };
    } catch (e) { out.current = { found: false, error: e.message }; }
    const f = await sizingFacts({ ns: namespace, wname: workload, container: c, limitMi: limitMi || 256, requestMi });
    out.measured = f.usage ? { peakMi: Math.round(f.usage.peakMi), p95Mi: f.usage.p95Mi != null ? Math.round(f.usage.p95Mi) : null, samples: f.usage.samples, growthMiPerH: f.growthMiPerH != null ? Math.round(f.growthMiPerH * 10) / 10 : null }
      : { error: out.prometheus?.reachable ? `Prometheus answered but has no container_memory_working_set_bytes for ${namespace}/${workload}-* container "${c}"` : "Prometheus not reachable from here" };
    out.bounds = { maxNodeMi: f.maxNodeMi, limitRangeMaxMi: f.limitRangeMaxMi, quotaLeftMi: f.quotaLeftMi };
    if (limitMi) { const MS = await import("./memory-sizing.js"); const r = MS.recommend(f); out.recommendation = { ifOomKilledNow: `${r.limitMi}Mi`, request: r.requestMi ? `${r.requestMi}Mi` : null, basis: r.basis, confidence: r.confidence }; }
    return out;
  });
}


/** War-room owner → "Assigned to" on the incident, when ServiceNow has a user by that name. */
async function assignTicket(s, owner) {
  if (!ticketLive(s) || String(process.env.WARROOM_ASSIGN || "on").toLowerCase() === "off") return;
  try {
    const { queryRecords } = await import("../utils/servicenow-client.js");
    const q = String(owner).replace(/[\^=]/g, "");
    const u = (await queryRecords("sys_user", `user_name=${q}^ORemail=${q}^ORname=${q}`, 1))?.result?.[0];
    if (!u?.sys_id) return;
    await updateRecord("incident", s.incidentSysId, { assigned_to: u.sys_id });
    logAgent(s, "TCS Agentic AI", "ServiceNow", `assign ${s.incidentNumber} to ${owner}`);
  } catch { /* best effort */ }
}

/** Error budget burning fast: the incident becomes SEV-1 here and P1 on the ticket, and the war room opens with a summary. */
export async function escalateForSlo(sessionId, svc) {
  await hydrate();
  const s = _sessions.get(sessionId);
  if (!s || s.severity === "SEV-1") return null;
  const from = s.severity;
  s.severity = "SEV-1";
  s.sloEscalated = { at: nowIso(), burn: svc.burn, service: svc.service, from };
  const cur = s.warroomSummary || {};
  s.warroomSummary = { impact: cur.impact || s.rca?.impact || s.signal || svc.service, owner: cur.owner || s.approvedBy || null,
    status: `escalated by error budget (${svc.burn}×)`, next: cur.next || (s.remediation?.command ? `approve: ${s.remediation.command}` : "a person to investigate"), openedAt: cur.openedAt || nowIso() };
  if (ticketLive(s)) {
    try { await updateRecord("incident", s.incidentSysId, { impact: "1", urgency: "1" }); logAgent(s, "TCS Agentic AI", "ServiceNow", `raise ${s.incidentNumber} to P1 (error budget burning ${svc.burn}×)`); } catch { /* note below still explains */ }
  }
  await warRoomPost(s, `Error budget for ${svc.service} is burning ${svc.burn}× (${svc.budgetLeftPct}% left): escalated from ${from} to SEV-1 and changes to ${svc.namespace} are held.`, { kind: "slo" });
  await persist(s);
  return s;
}


/** Use a memory limit proven elsewhere (the same image healthy on another cluster), within the safe bounds. */
export async function useMemoryFrom(sessionId, { limit, from, by = "operator" }) {
  await hydrate();
  const s = _sessions.get(sessionId);
  if (!s) throw Object.assign(new Error("Incident not found"), { status: 404 });
  if (s.state !== S.AWAITING_APPROVAL || s.remediation?.action !== "increase_memory") throw Object.assign(new Error("Only a waiting memory fix can take another value"), { status: 409 });
  const mi = parseMemToMi(limit);
  if (!mi) throw Object.assign(new Error("A memory value like 1Gi or 768Mi is required"), { status: 400 });
  const r = s.remediation;
  const max = r.sizing?.maxMi || 65536, floor = r.sizing?.floorMi || parseMemToMi(r.beforeMemory) || 0;
  if (mi > max) throw Object.assign(new Error(`${limit} is above what can run here (${max} Mi)`), { status: 409 });
  if (mi < floor) throw Object.assign(new Error(`${limit} is below the ${floor} Mi minimum after an OOM kill`), { status: 409 });
  const req = r.afterRequest && parseMemToMi(r.afterRequest) > mi ? null : r.afterRequest;
  const command = `oc set resources ${r.workloadKind}/${s.target} -n ${s.namespace} --containers=${r.container} --limits=memory=${mi}Mi${req ? ` --requests=memory=${req}` : ""}`;
  const dry = await _clusterRunner(s.cluster, () => executeFixCommand(command, { dryRun: true }));
  if (!dry?.success) throw Object.assign(new Error(`Dry run failed: ${(dry?.stderr || "unknown").slice(0, 200)}`), { status: 409 });
  s.remediation = { ...r, afterMemory: `${mi}Mi`, afterRequest: req || null, command, classification: classifyCommand(command),
    sizing: { ...(r.sizing || {}), limitMi: mi, basis: [...(r.sizing?.basis || []), `Set to ${mi} Mi by ${by}: the same image runs without OOM at this limit on ${from}`] },
    rationale: `${r.rationale || ""} Limit set to ${mi}Mi, proven on ${from}.`.trim() };
  Object.assign(s, { dryRunOutput: dry.stdout || "dry-run OK", dryRunOk: true, dryRunAt: nowIso(), simulation: null });
  await noteOnTicket(s, `Fix changed by ${by}: memory limit ${mi}Mi, as the same image runs without OOM on ${from}.`);
  await persist(s);
  return s.remediation;
}
