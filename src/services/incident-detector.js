/**
 * Autonomous Incident Detection — Phase 1: THRESHOLD EVALUATOR + CORRELATION,
 * running in SHADOW MODE.
 *
 * This is the *detector* half of the autonomous incident loop. It answers
 * "which incidents would we have opened, without anyone asking?" — the trigger
 * that UC-01 lacks today (UC-01 only fires when a human types a question).
 *
 * SHADOW MODE IS A HARD GUARANTEE OF THIS MODULE:
 *   - It only READS cluster state (ocpGet) and Alertmanager.
 *   - It NEVER creates a ServiceNow ticket, never notifies, never remediates,
 *     never mutates anything.
 *   - Each detection carries `wouldRaiseTicket` / `wouldBeAutoRemediable` so the
 *     operator can see what the automation *would* have done, and tune
 *     thresholds against real traffic before granting it autonomy.
 * Promoting a detection into a real incident (RCA + INC + fix proposal) is a
 * later phase and deliberately lives outside this file.
 *
 * Thresholds default to the values encoded in the kubernetes-mixin /
 * kube-prometheus alerting rules that ship with OpenShift — i.e. the global
 * industry standard — rather than numbers invented here. Every one is
 * overridable via INCIDENT_THRESHOLDS (JSON) so a customer can own them.
 */

import { ocpGet } from "../utils/openshift-client.js";

// ---------------------------------------------------------------------------
// Threshold policy
// ---------------------------------------------------------------------------
// `dwellMinutes` is the sustain time before a breach becomes an incident — the
// direct equivalent of a Prometheus rule's `for:` clause. It is what prevents a
// transient blip (or a normal rolling deploy) from opening a ticket.
export const DEFAULT_THRESHOLDS = {
  crashLoop:        { enabled: true, dwellMinutes: 15, minRestarts: 3, severity: "SEV-2", standard: "KubePodCrashLooping" },
  oomKilled:        { enabled: true, dwellMinutes: 0,  windowMinutes: 30, severity: "SEV-2", standard: "container OOMKilled" },
  imagePull:        { enabled: true, dwellMinutes: 10, severity: "SEV-3", standard: "KubeContainerWaiting" },
  podNotReady:      { enabled: true, dwellMinutes: 15, severity: "SEV-3", standard: "KubePodNotReady" },
  podPending:       { enabled: true, dwellMinutes: 15, severity: "SEV-3", standard: "KubePodNotScheduled" },
  // Scheduled pods that cannot start — each its own signal, so each finds its own SOP.
  configError:      { enabled: true, dwellMinutes: 5,  severity: "SEV-2", standard: "KubeContainerWaiting (CreateContainerConfigError)" },
  containerStartError: { enabled: true, dwellMinutes: 5, severity: "SEV-2", standard: "KubeContainerWaiting (CreateContainerError / RunContainerError)" },
  containerCreating: { enabled: true, dwellMinutes: 10, severity: "SEV-3", standard: "KubeContainerWaiting (ContainerCreating — FailedMount / FailedAttachVolume)" },
  initFailure:      { enabled: true, dwellMinutes: 10, minRestarts: 3, severity: "SEV-2", standard: "KubePodNotReady (Init:CrashLoopBackOff / Init:Error)" },
  podTerminating:   { enabled: true, dwellMinutes: 15, severity: "SEV-3", standard: "pod stuck Terminating (past its grace period)" },
  jobFailed:        { enabled: true, windowMinutes: 120, severity: "SEV-3", standard: "KubeJobFailed (BackoffLimitExceeded / DeadlineExceeded)" },
  zeroReady:        { enabled: true, dwellMinutes: 5,  severity: "SEV-1", standard: "KubeDeploymentReplicasMismatch (0 ready)" },
  replicaMismatch:  { enabled: true, dwellMinutes: 15, severity: "SEV-3", standard: "KubeDeploymentReplicasMismatch" },
  nodeNotReady:     { enabled: true, dwellMinutes: 5,  severity: "SEV-1", standard: "KubeNodeNotReady" },
  nodePressure:     { enabled: true, dwellMinutes: 10, severity: "SEV-3", standard: "KubeNodeMemory/DiskPressure" },
  operatorDegraded: { enabled: true, dwellMinutes: 10, severity: "SEV-2", standard: "ClusterOperatorDegraded" },
  pvcPending:       { enabled: true, dwellMinutes: 15, severity: "SEV-3", standard: "KubePersistentVolumeClaimPending" },
  pvcFilling:       { enabled: true, freePctBelow: 10, severity: "SEV-2", standard: "KubePersistentVolumeFillingUp" },
  vmNotReady:       { enabled: true, dwellMinutes: 10, severity: "SEV-2", standard: "KubeVirtVMINotReady" },
  vmGuestDiskFull:  { enabled: true, freePctBelow: 10, severity: "SEV-2", standard: "guest filesystem filling up" },
};

// Namespaces whose noise should never open an incident on its own. Platform
// namespaces are still covered by operatorDegraded / node rules.
const NOISE_NAMESPACES = [/^openshift-marketplace$/, /^openshift-operator-lifecycle-manager$/];

// Rules for which a safe, deterministic remediation exists (rolling restart,
// memory bump, PVC expand). Shared with the orchestrator so the badge shown in
// shadow mode and the action actually planned later can never diverge.
// Infrastructure signals (node/operator/PVC-pending/image-pull) are deliberately
// absent — they escalate to a human instead of being guessed at.
export const AUTO_REMEDIABLE_RULES = new Set([
  "crashLoop", "podNotReady", "zeroReady", "replicaMismatch", "oomKilled", "pvcFilling", "imagePull",
]);

/** Merge operator overrides (env JSON) over the standard defaults. */
export function getThresholds() {
  let over = {};
  try {
    if (process.env.INCIDENT_THRESHOLDS) over = JSON.parse(process.env.INCIDENT_THRESHOLDS);
  } catch { /* malformed override → standards only */ }
  const out = {};
  for (const [k, v] of Object.entries(DEFAULT_THRESHOLDS)) out[k] = { ...v, ...(over[k] || {}) };
  return out;
}

// ---------------------------------------------------------------------------
// Suppression / recurrence memory (per-process; Phase 2 moves this to the DB
// alongside incident_history so it survives restarts and spans the fleet).
// ---------------------------------------------------------------------------
const _seen = new Map(); // signature -> { firstSeen, lastSeen, occurrences }

// These are read at CALL time, not import time, so changing them from the
// Settings panel takes effect on the very next scan without a pod restart.

// A signature seen again while it was never absent is the SAME ongoing episode.
// It only counts as a genuine recurrence if the condition CLEARED (went missing
// from a scan for longer than this gap) and then came back. Without this, a
// 60-second poll would report "60× recurring" after an hour of one flat outage.
const recurrenceGapMinutes = () => parseInt(process.env.INCIDENT_RECURRENCE_GAP_MINUTES || "20", 10);

// A condition that was ALREADY broken for longer than this when we first saw it
// is chronic, not a new incident. Paging someone at 2am for something that has
// been failing for ten days is how automated ITSM loses credibility — chronic
// items are surfaced as Problem-record candidates instead.
const chronicHours = () => parseInt(process.env.INCIDENT_CHRONIC_HOURS || "24", 10);

// Only these severities are eligible for UNATTENDED ticket creation. Everything
// else is still detected and can be promoted by hand.
// SEV-1 to SEV-3 open an incident on their own (image pull, not ready, pending, volume issues are SEV-3);
// SEV-4/5 stay as signals. INCIDENT_AUTO_SEVERITY_FLOOR=SEV-2 keeps only the serious ones.
const autoSeverityFloor = () => (process.env.INCIDENT_AUTO_SEVERITY_FLOOR || "SEV-3").toUpperCase();

// Should current restart velocity override the age-based chronic classification?
// On by default: an actively churning workload is a live incident, not a Problem.
const chronicActivityOverride = () => process.env.INCIDENT_CHRONIC_ACTIVITY_OVERRIDE !== "false";

// Repeat offenders escalate. A condition that keeps coming back is not "another
// SEV-3" — it is an unresolved underlying fault, and ITIL says that belongs in
// Problem management. At this many episodes we raise severity one level and flag
// it for immediate attention in the console.
const escalateAfterOccurrences = () => parseInt(process.env.INCIDENT_ESCALATE_AFTER || "3", 10);

function minutesSince(ts) {
  if (!ts) return null;
  const t = new Date(ts).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

// ---------------------------------------------------------------------------
// Restart-rate memory — how many restarts a container gained recently.
// ---------------------------------------------------------------------------
// Instantaneous state is not enough: a container restarting every few seconds
// is frequently Running at the moment we scan, so a CrashLoopBackOff-only check
// misses it entirely. We keep a short per-container history of restart counts
// and fire on the DELTA, which is what the kubernetes-mixin rule actually does
// (rate(kube_pod_container_status_restarts_total[5m])).
const _restarts = new Map(); // "ns/pod/container" -> [{ at, count }]
const restartWindowMinutes = () => parseInt(process.env.INCIDENT_RESTART_WINDOW_MINUTES || "15", 10);

/**
 * Record this scan's restart count and report how many restarts were gained
 * across the retained window.
 * @returns {{gained:number, spanMinutes:number, samples:number}}
 */
function trackRestarts(key, count) {
  const now = Date.now();
  let hist = _restarts.get(key);
  if (!hist) { hist = []; _restarts.set(key, hist); }
  // A pod replacement resets the counter — start a fresh baseline rather than
  // reporting a negative delta.
  if (hist.length && count < hist[hist.length - 1].count) hist.length = 0;
  hist.push({ at: now, count });
  const cutoff = now - restartWindowMinutes() * 60000;
  while (hist.length > 2 && hist[0].at < cutoff) hist.shift();
  if (hist.length > 120) hist.shift();
  const first = hist[0];
  return {
    gained: Math.max(0, count - first.count),
    spanMinutes: Math.max(1, Math.round((now - first.at) / 60000)),
    samples: hist.length,
  };
}

/** Drop restart history for containers that no longer exist. */
function pruneRestartHistory(seenKeys) {
  if (_restarts.size < 5000) {
    for (const k of _restarts.keys()) if (!seenKeys.has(k)) _restarts.delete(k);
  } else {
    _restarts.clear(); // pathological cluster size — reset rather than leak
  }
}

/** 14606 → "10d 3h". Raw minutes are unreadable past an hour or two. */
export function humanizeMinutes(m) {
  if (m == null || Number.isNaN(m)) return null;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return rm ? `${h}h ${rm}m` : `${h}h`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d}d ${rh}h` : `${d}d`;
}

/**
 * Strip a Kubernetes pod-template-hash suffix.
 *
 * The hash is 5-11 chars of [a-z0-9] and, in practice, always contains at least
 * one digit — the digit requirement is what stops a legitimate trailing word
 * being eaten ("my-app-server" must NOT become "my-app"). Getting this wrong is
 * not cosmetic: the derived name is both the dedup signature AND the remediation
 * target, so a ReplicaSet name left unstripped means the Deployment lookup 404s
 * and a fixable incident escalates instead.
 */
function stripHash(name) {
  return String(name || "").replace(/-(?=[a-z0-9]*\d)[a-z0-9]{5,11}$/, "");
}

/** Strip ReplicaSet/pod hash suffixes so a signature is stable across restarts. */
function stableName(name) {
  const s = String(name || "")
    .replace(/-[a-z0-9]{5,11}-[a-z0-9]{5}$/, "")   // deployment pod: foo-6bc756b95f-2vv7b
    .replace(/-\d+$/, "");                          // statefulset pod: foo-0
  return s === String(name || "") ? stripHash(s) : s; // bare replicaset: foo-6bc756b95f
}

// Causal precedence for merging several signals on one workload: the earlier a
// rule appears, the more likely it is the ROOT cause rather than a consequence.
// An OOM kill explains a crash loop; a crash loop explains zero-ready replicas.
const ROOT_PRECEDENCE = [
  "oomKilled", "imagePull", "podPending", "crashLoop", "vmNotReady", "vmGuestDiskFull", "podNotReady", "zeroReady", "replicaMismatch",
];

const SEV_RANK = { "SEV-1": 1, "SEV-2": 2, "SEV-3": 3, "SEV-4": 4, "SEV-5": 5 };
const worstSev = (a, b) => (SEV_RANK[a] <= SEV_RANK[b] ? a : b);

/**
 * Pod's owning workload name, for grouping symptoms and for targeting the fix.
 * A ReplicaSet owner is reduced to its Deployment name (strip the template hash)
 * so the target is a real, patchable workload and the signature survives
 * rollouts — otherwise every new deploy mints a new hash, hence a new signature,
 * hence a duplicate incident.
 */
function ownerOf(pod) {
  const o = (pod.metadata?.ownerReferences || [])[0];
  if (!o) return stableName(pod.metadata?.name);
  if (o.kind === "ReplicaSet") return stripHash(o.name);
  return o.name;
}

/** How long a pod has been not-Ready (the dwell signal for pod-level rules). */
function notReadyMinutes(pod) {
  const c = (pod.status?.conditions || []).find((x) => x.type === "Ready");
  if (c && c.status !== "True" && c.lastTransitionTime) return minutesSince(c.lastTransitionTime);
  return minutesSince(pod.status?.startTime || pod.metadata?.creationTimestamp);
}

function conditionAge(obj, type, wantStatus) {
  const c = (obj.status?.conditions || []).find((x) => x.type === type);
  if (!c || c.status !== wantStatus) return null;
  return minutesSince(c.lastTransitionTime);
}

async function fetchAlertmanager() {
  for (const p of [
    "/api/v1/namespaces/openshift-monitoring/services/alertmanager-main:web/proxy/api/v2/alerts",
    "/api/v1/namespaces/monitoring/services/alertmanager-main:web/proxy/api/v2/alerts",
  ]) {
    try { const r = await ocpGet(p); if (Array.isArray(r)) return r; } catch { /* try next */ }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Symptom collection — one raw finding per breached threshold
// ---------------------------------------------------------------------------
export function collectPodSymptoms(pods, T, symptoms, seenKeys = new Set()) {
  for (const pod of pods) {
    const ns = pod.metadata?.namespace || "";
    if (NOISE_NAMESPACES.some((re) => re.test(ns))) continue;
    // Terminating is normal for its grace period; stuck well past it is an incident
    // (finalizers, an unreachable node, or a volume that will not detach).
    if (pod.metadata?.deletionTimestamp) {
      const grace = Math.ceil((pod.metadata.deletionGracePeriodSeconds ?? pod.spec?.terminationGracePeriodSeconds ?? 30) / 60);
      const stuck = (minutesSince(pod.metadata.deletionTimestamp) ?? 0) - grace;
      if (T.podTerminating?.enabled && stuck >= T.podTerminating.dwellMinutes) {
        const fin = pod.metadata.finalizers || [];
        symptoms.push({ namespace: ns, pod: pod.metadata.name, node: pod.spec?.nodeName || null, owner: ownerOf(pod), kind: "pod",
          signal: "Terminating", severity: T.podTerminating.severity, dwellMinutes: stuck, rule: "podTerminating", standard: T.podTerminating.standard,
          evidence: `stuck Terminating ${stuck}m past its grace period${fin.length ? ` — finalizers: ${fin.join(", ").slice(0, 120)}` : ""}${pod.spec?.nodeName ? ` · node ${pod.spec.nodeName}` : ""}` });
      }
      continue;
    }
    const name = pod.metadata.name;
    const node = pod.spec?.nodeName || null;
    const phase = pod.status?.phase;
    const statuses = pod.status?.containerStatuses || [];
    const dwell = notReadyMinutes(pod);
    const base = { namespace: ns, pod: name, node, owner: ownerOf(pod), kind: "pod" };

    // Succeeded/Completed pods are not incidents.
    if (phase === "Succeeded") continue;

    for (const cs of statuses) {
      const waitReason = cs.state?.waiting?.reason || "";
      const lastTerm = cs.lastState?.terminated;

      // CrashLoop detection has TWO independent triggers:
      //  (a) the container is sitting in CrashLoopBackOff at scan time, or
      //  (b) it GAINED restarts since we last looked — the restart-rate signal.
      // (b) matters because a container flapping on a few-second cycle is often
      // Running at the instant we scan, so (a) alone silently misses it. The
      // real KubePodCrashLooping standard is rate-based for exactly this reason.
      if (T.crashLoop.enabled) {
        const restarts = cs.restartCount || 0;
        const rkey = `${ns}/${name}/${cs.name}`;
        seenKeys.add(rkey);
        const rate = trackRestarts(rkey, restarts);
        const inBackoff = waitReason === "CrashLoopBackOff";
        const backoffFires = inBackoff && restarts >= T.crashLoop.minRestarts && (dwell ?? 0) >= T.crashLoop.dwellMinutes;
        const rateFires = rate.gained >= (T.crashLoop.minRestarts ?? 3);
        if (backoffFires || rateFires) {
          // For the rate path the pod may still be Ready between restarts, so
          // fall back to the observation span rather than a not-Ready duration.
          const effDwell = inBackoff ? dwell : (dwell ?? rate.spanMinutes);
          const detail = rateFires
            ? `restarted ${rate.gained}× in the last ${rate.spanMinutes}m (total ${restarts})`
            : `restarted ${restarts}× — CrashLoopBackOff for ${dwell}m`;
          symptoms.push({ ...base, signal: "CrashLoopBackOff", container: cs.name, severity: T.crashLoop.severity,
            dwellMinutes: effDwell, rule: "crashLoop", standard: T.crashLoop.standard,
            restartRate: rateFires ? { gained: rate.gained, windowMinutes: rate.spanMinutes, total: restarts } : null,
            // Cumulative count, carried on both trigger paths — the remediation
            // planner uses it to refuse a restart that has already been tried
            // hundreds of times by the kubelet.
            restartCount: restarts,
            trigger: rateFires ? (inBackoff ? "backoff+rate" : "restart-rate") : "backoff",
            evidence: `container "${cs.name}" ${detail}` });
        }
      }

      // OOM detection has to be wider than `reason === "OOMKilled"`. The kubelet
      // only sets that string when it still holds the kernel's OOM annotation for
      // that specific termination; a container repeatedly killed by the OOM killer
      // very often surfaces as `reason: "Error", exitCode: 137` (SIGKILL) instead.
      // Missing it is not a cosmetic gap: the merged detection then falls to
      // `crashLoop`, whose remediation is a rolling restart — and restarting an
      // OOM-killed container simply repeats the kill.
      if (T.oomKilled.enabled) {
        // A container may be terminated right now, or terminated-then-restarted.
        const term = cs.state?.terminated || lastTerm;
        const ago = minutesSince(term?.finishedAt);
        const inBackoff = waitReason === "CrashLoopBackOff";
        const explicitOom = term?.reason === "OOMKilled";
        // exit 137 is SIGKILL, which the OOM killer uses — but so does a probe
        // kill or an eviction. Only treat it as OOM when the container actually
        // has a memory limit it could have exceeded.
        const specC = (pod.spec?.containers || []).find((x) => x.name === cs.name);
        const hasMemLimit = Boolean(specC?.resources?.limits?.memory);
        const oomSignature = !explicitOom && term?.exitCode === 137 && hasMemLimit;
        // A stale termination still counts while the container is visibly stuck
        // in CrashLoopBackOff — the condition is ongoing, not historical.
        const inWindow = ago == null || ago <= T.oomKilled.windowMinutes || inBackoff;
        if ((explicitOom || oomSignature) && inWindow) {
          const when = ago == null ? "recently" : `${ago}m ago`;
          symptoms.push({ ...base, signal: "OOMKilled", container: cs.name, severity: T.oomKilled.severity,
            dwellMinutes: ago, rule: "oomKilled", standard: T.oomKilled.standard,
            oomInferred: !explicitOom,
            evidence: explicitOom
              ? `container "${cs.name}" OOMKilled ${when} (exit ${term.exitCode ?? "?"})`
              : `container "${cs.name}" exited 137 (SIGKILL) ${when} against a ${specC.resources.limits.memory} memory limit — consistent with an OOM kill`,
          });
        }
      }

      // Config the container needs is missing (Secret / ConfigMap / key / env).
      const waitMsg = String(cs.state?.waiting?.message || "").replace(/\s+/g, " ").slice(0, 160);
      const waitedFor = minutesSince(pod.status?.startTime || pod.metadata?.creationTimestamp) ?? 0;
      if (T.configError?.enabled && waitReason === "CreateContainerConfigError" && waitedFor >= T.configError.dwellMinutes) {
        symptoms.push({ ...base, signal: "CreateContainerConfigError", container: cs.name, severity: T.configError.severity, dwellMinutes: waitedFor,
          rule: "configError", standard: T.configError.standard, evidence: `container "${cs.name}" cannot be created: ${waitMsg || "missing Secret / ConfigMap / key"}` });
      }
      // The runtime refused to create or start it (often permissions / SCC, a bad command or mount).
      if (T.containerStartError?.enabled && /^(CreateContainerError|RunContainerError)$/.test(waitReason) && waitedFor >= T.containerStartError.dwellMinutes) {
        symptoms.push({ ...base, signal: waitReason, container: cs.name, severity: T.containerStartError.severity, dwellMinutes: waitedFor,
          rule: "containerStartError", standard: T.containerStartError.standard, evidence: `container "${cs.name}": ${waitReason}${waitMsg ? ` — ${waitMsg}` : ""}` });
      }
      // Scheduled but never got past ContainerCreating: almost always a volume that will not mount.
      if (T.containerCreating?.enabled && waitReason === "ContainerCreating" && waitedFor >= T.containerCreating.dwellMinutes) {
        const pvcs = (pod.spec?.volumes || []).filter((v) => v.persistentVolumeClaim).map((v) => v.persistentVolumeClaim.claimName);
        symptoms.push({ ...base, signal: "ContainerCreating", container: cs.name, severity: T.containerCreating.severity, dwellMinutes: waitedFor,
          rule: "containerCreating", standard: T.containerCreating.standard,
          evidence: `stuck in ContainerCreating for ${waitedFor}m — usually a volume that cannot mount or attach (FailedMount)${pvcs.length ? `; PVCs: ${pvcs.join(", ").slice(0, 100)}` : ""}` });
      }

      if (T.imagePull.enabled && /^(ImagePullBackOff|ErrImagePull|InvalidImageName)$/.test(waitReason)) {
        if ((dwell ?? 0) >= T.imagePull.dwellMinutes) {
          symptoms.push({ ...base, signal: waitReason, container: cs.name, severity: T.imagePull.severity,
            dwellMinutes: dwell, rule: "imagePull", standard: T.imagePull.standard,
            evidence: `container "${cs.name}" cannot pull image for ${dwell}m — ${cs.state?.waiting?.message?.slice(0, 120) || waitReason}` });
        }
      }
    }

    // Init containers run before the app: a failing one keeps the pod at Init:… forever.
    if (T.initFailure?.enabled) {
      for (const ic of pod.status?.initContainerStatuses || []) {
        const wr = ic.state?.waiting?.reason || "";
        const term = ic.state?.terminated || ic.lastState?.terminated;
        const failing = wr === "CrashLoopBackOff" || (term && term.exitCode !== 0 && (ic.restartCount || 0) >= (T.initFailure.minRestarts || 3));
        const waited = minutesSince(pod.status?.startTime || pod.metadata?.creationTimestamp) ?? 0;
        if (wr === "CreateContainerConfigError" && T.configError?.enabled && waited >= T.configError.dwellMinutes) {
          symptoms.push({ ...base, signal: "CreateContainerConfigError", container: ic.name, severity: T.configError.severity, dwellMinutes: waited,
            rule: "configError", standard: T.configError.standard, evidence: `init container "${ic.name}" cannot be created: ${String(ic.state?.waiting?.message || "missing Secret / ConfigMap / key").slice(0, 160)}` });
        } else if (failing && waited >= T.initFailure.dwellMinutes) {
          symptoms.push({ ...base, signal: `Init:${wr || "Error"}`, container: ic.name, severity: T.initFailure.severity, dwellMinutes: waited,
            rule: "initFailure", standard: T.initFailure.standard,
            evidence: `init container "${ic.name}" ${wr === "CrashLoopBackOff" ? "crash looping" : "failed"}${term ? ` (exit ${term.exitCode}${term.reason ? `, ${term.reason}` : ""})` : ""} · restarts ${ic.restartCount || 0}` });
        }
        if (failing || wr) break; // later init containers have not run yet
      }
    }

    // Pending means NOT SCHEDULED. A scheduled pod that cannot start is reported
    // by the specific rules above (config error, start error, ContainerCreating, init).
    if (T.podPending.enabled && phase === "Pending" && !(pod.status?.conditions || []).some((c) => c.type === "PodScheduled" && c.status === "True")) {
      const sched = (pod.status?.conditions || []).find((c) => c.type === "PodScheduled");
      const pendFor = sched && sched.status !== "True" ? minutesSince(sched.lastTransitionTime) : dwell;
      if ((pendFor ?? 0) >= T.podPending.dwellMinutes) {
        symptoms.push({ ...base, signal: "Pending", severity: T.podPending.severity, dwellMinutes: pendFor,
          rule: "podPending", standard: T.podPending.standard,
          evidence: `pod unscheduled for ${pendFor}m — ${sched?.message?.slice(0, 140) || "no matching node"}` });
      }
    }

    // Catch-all: running but never becoming Ready (probe failures) — only when
    // no more specific signal already fired for this pod.
    if (T.podNotReady.enabled && phase === "Running" && (dwell ?? 0) >= T.podNotReady.dwellMinutes) {
      const ready = (pod.status?.conditions || []).find((c) => c.type === "Ready");
      const already = symptoms.some((s) => s.pod === name && s.namespace === ns);
      if (ready && ready.status !== "True" && !already) {
        symptoms.push({ ...base, signal: "NotReady", severity: T.podNotReady.severity, dwellMinutes: dwell,
          rule: "podNotReady", standard: T.podNotReady.standard,
          evidence: `running but not Ready for ${dwell}m — likely failing readiness probe` });
      }
    }
  }
}

/**
 * Failed Jobs (BackoffLimitExceeded / DeadlineExceeded). For a CronJob only its
 * latest run counts: a failure followed by a successful run is history, not an incident.
 */
export function collectJobSymptoms(jobs, T, symptoms) {
  if (!T.jobFailed?.enabled) return;
  const latest = new Map();
  for (const j of jobs) {
    const ns = j.metadata?.namespace || "";
    if (NOISE_NAMESPACES.some((re) => re.test(ns))) continue;
    const cron = (j.metadata?.ownerReferences || []).find((o) => o.kind === "CronJob")?.name || null;
    const key = `${ns}/${cron || j.metadata.name}`;
    const prev = latest.get(key);
    if (!prev || Date.parse(j.metadata.creationTimestamp) > Date.parse(prev.job.metadata.creationTimestamp)) latest.set(key, { job: j, cron });
  }
  for (const { job: j, cron } of latest.values()) {
    const failed = (j.status?.conditions || []).find((c) => c.type === "Failed" && c.status === "True");
    if (!failed) continue;
    const ago = minutesSince(failed.lastTransitionTime);
    if (ago != null && ago > (T.jobFailed.windowMinutes || 120)) continue;
    symptoms.push({ namespace: j.metadata.namespace, pod: null, node: null, owner: cron || j.metadata.name, kind: "job",
      signal: failed.reason || "JobFailed", severity: T.jobFailed.severity, dwellMinutes: ago, rule: "jobFailed", standard: T.jobFailed.standard,
      evidence: `${cron ? `CronJob ${cron}: latest run ${j.metadata.name}` : `Job ${j.metadata.name}`} failed — ${failed.reason || "Failed"}${failed.message ? `: ${String(failed.message).slice(0, 140)}` : ""} · ${j.status?.failed || 0} failed pod(s)` });
  }
}

function collectNodeSymptoms(nodes, T, symptoms) {
  for (const n of nodes) {
    const name = n.metadata?.name;
    if (T.nodeNotReady.enabled) {
      const notReadyFor = conditionAge(n, "Ready", "False") ?? conditionAge(n, "Ready", "Unknown");
      if (notReadyFor != null && notReadyFor >= T.nodeNotReady.dwellMinutes) {
        symptoms.push({ kind: "node", node: name, namespace: null, signal: "NodeNotReady",
          severity: T.nodeNotReady.severity, dwellMinutes: notReadyFor, rule: "nodeNotReady",
          standard: T.nodeNotReady.standard, evidence: `node "${name}" has been NotReady for ${notReadyFor}m` });
      }
    }
    if (T.nodePressure.enabled) {
      for (const p of ["MemoryPressure", "DiskPressure", "PIDPressure"]) {
        const age = conditionAge(n, p, "True");
        if (age != null && age >= T.nodePressure.dwellMinutes) {
          symptoms.push({ kind: "node", node: name, namespace: null, signal: p,
            severity: T.nodePressure.severity, dwellMinutes: age, rule: "nodePressure",
            standard: T.nodePressure.standard, evidence: `node "${name}" reporting ${p} for ${age}m` });
        }
      }
    }
  }
}

function collectWorkloadSymptoms(deploys, T, symptoms) {
  for (const d of deploys) {
    const ns = d.metadata?.namespace || "";
    if (NOISE_NAMESPACES.some((re) => re.test(ns))) continue;
    const name = d.metadata?.name;
    const want = d.spec?.replicas ?? 0;
    const ready = d.status?.readyReplicas ?? 0;
    if (want === 0 || ready >= want) continue;
    // Dwell from the Available condition so a healthy rolling update is ignored.
    const age = conditionAge(d, "Available", "False") ?? minutesSince(d.metadata?.creationTimestamp);
    const zero = ready === 0;
    const rule = zero ? T.zeroReady : T.replicaMismatch;
    if (!rule.enabled) continue;
    if ((age ?? 0) < rule.dwellMinutes) continue;
    symptoms.push({ kind: "workload", namespace: ns, owner: name, signal: zero ? "ZeroReadyReplicas" : "ReplicasMismatch",
      severity: rule.severity, dwellMinutes: age, rule: zero ? "zeroReady" : "replicaMismatch", standard: rule.standard,
      evidence: `deployment "${name}" has ${ready}/${want} replicas ready for ${age}m` });
  }
}

function collectOperatorSymptoms(operators, T, symptoms) {
  if (!T.operatorDegraded.enabled) return;
  for (const co of operators) {
    const age = conditionAge(co, "Degraded", "True");
    if (age != null && age >= T.operatorDegraded.dwellMinutes) {
      const c = (co.status?.conditions || []).find((x) => x.type === "Degraded");
      symptoms.push({ kind: "operator", namespace: null, owner: co.metadata?.name, signal: "ClusterOperatorDegraded",
        severity: T.operatorDegraded.severity, dwellMinutes: age, rule: "operatorDegraded",
        standard: T.operatorDegraded.standard,
        evidence: `cluster operator "${co.metadata?.name}" Degraded for ${age}m — ${(c?.message || "").slice(0, 140)}` });
    }
  }
}

function collectPvcSymptoms(pvcs, T, symptoms) {
  if (!T.pvcPending.enabled) return;
  for (const p of pvcs) {
    if (p.status?.phase !== "Pending") continue;
    const age = minutesSince(p.metadata?.creationTimestamp);
    if ((age ?? 0) < T.pvcPending.dwellMinutes) continue;
    symptoms.push({ kind: "pvc", namespace: p.metadata?.namespace, owner: p.metadata?.name, signal: "PVCPending",
      severity: T.pvcPending.severity, dwellMinutes: age, rule: "pvcPending", standard: T.pvcPending.standard,
      evidence: `PVC "${p.metadata?.name}" unbound for ${age}m (class ${p.spec?.storageClassName || "default"})` });
  }
}

async function collectPvcFillingSymptoms(T, symptoms) {
  if (!T.pvcFilling.enabled) return;
  try {
    const { promQuery } = await import("./prometheus.js");
    const rows = await promQuery(
      `(kubelet_volume_stats_available_bytes / kubelet_volume_stats_capacity_bytes) * 100 < ${T.pvcFilling.freePctBelow}`
    );
    for (const r of rows || []) {
      const ns = r.metric?.namespace, name = r.metric?.persistentvolumeclaim;
      if (!ns || !name) continue;
      const freePct = Math.round(parseFloat(r.value?.[1]));
      symptoms.push({ kind: "pvc", namespace: ns, owner: name, signal: "PVCFillingUp",
        severity: T.pvcFilling.severity, dwellMinutes: null, rule: "pvcFilling", standard: T.pvcFilling.standard,
        evidence: `PVC "${name}" only ${freePct}% free (threshold <${T.pvcFilling.freePctBelow}%)` });
    }
  } catch { /* Prometheus optional — other rules still fire */ }
}

/**
 * VirtualMachines that are not doing what their spec says. Only VMs this
 * platform provisioned are evaluated — the agent takes responsibility for what
 * it built, and does not page anyone about VMs someone else created by hand.
 */
async function collectVMSymptoms(T, symptoms) {
  if (!T.vmNotReady.enabled && !T.vmGuestDiskFull.enabled) return;
  let vms;
  try {
    vms = await ocpGet("/apis/kubevirt.io/v1/virtualmachines"
      + "?labelSelector=" + encodeURIComponent("app.kubernetes.io/managed-by=tcs-agentic-ai"));
  } catch { return; }               // KubeVirt absent, or no permission

  for (const vm of vms.items || []) {
    const ns = vm.metadata?.namespace, name = vm.metadata?.name;
    if (!ns || !name || vm.metadata?.deletionTimestamp) continue;
    const ann = vm.metadata?.annotations || {};
    const base = {
      namespace: ns, owner: name, kind: "virtualmachine",
      requestId: ann["tcs.ai/request-id"] || null,
      vmOwner: ann["tcs.ai/owner"] || null,
    };

    if (T.vmNotReady.enabled) {
      // Only a VM that is SUPPOSED to be running counts. Halted is a choice.
      const wantsRunning = vm.spec?.runStrategy === "Always" || vm.spec?.running === true;
      const status = vm.status?.printableStatus || "Unknown";
      const ready = (vm.status?.conditions || []).some((c) => c.type === "Ready" && c.status === "True");
      if (wantsRunning && !ready) {
        // Provisioning takes time — a VM still importing its disk is not a fault.
        const importing = /Provisioning|Starting|WaitingForVolumeBinding|DataVolumeError/i.test(status);
        const ageMin = minutesSince(vm.metadata?.creationTimestamp);
        const dwell = ageMin;
        if (!(importing && (ageMin ?? 0) < 30) && (dwell ?? 0) >= T.vmNotReady.dwellMinutes) {
          symptoms.push({ ...base, signal: "VMNotReady", severity: T.vmNotReady.severity,
            dwellMinutes: dwell, rule: "vmNotReady", standard: T.vmNotReady.standard,
            evidence: `VM "${name}" is set to run but is not Ready — status ${status}`
              + (base.requestId ? ` (provisioned under ${base.requestId})` : "") });
        }
      }
    }
  }

  if (T.vmGuestDiskFull.enabled) {
    try {
      const { promQuery } = await import("./prometheus.js");
      const rows = await promQuery(
        `max by (namespace, name) (100 * kubevirt_vmi_filesystem_free_bytes`
        + ` / kubevirt_vmi_filesystem_capacity_bytes) < ${T.vmGuestDiskFull.freePctBelow}`);
      const managed = new Set((vms.items || []).map((v) => `${v.metadata.namespace}/${v.metadata.name}`));
      for (const r of rows || []) {
        const ns = r.metric?.namespace, name = r.metric?.name;
        if (!ns || !name || !managed.has(`${ns}/${name}`)) continue;
        const freePct = Math.round(parseFloat(r.value?.[1]));
        symptoms.push({ namespace: ns, owner: name, kind: "virtualmachine",
          signal: "VMGuestDiskFillingUp", severity: T.vmGuestDiskFull.severity, dwellMinutes: null,
          rule: "vmGuestDiskFull", standard: T.vmGuestDiskFull.standard,
          evidence: `Guest filesystem on VM "${name}" is only ${freePct}% free (threshold <${T.vmGuestDiskFull.freePctBelow}%)` });
      }
    } catch { /* guest agent or Prometheus absent */ }
  }
}

// ---------------------------------------------------------------------------
// Correlation — collapse many symptoms into few incidents
// ---------------------------------------------------------------------------
// This is the step that separates a usable automation from an alert storm: a
// NotReady node that takes 20 pods with it must be ONE incident with 20
// symptoms, not 21 tickets.
function correlate(symptoms) {
  const incidents = [];
  const claimed = new Set();

  const nodeSymptoms = symptoms.filter((s) => s.kind === "node" && s.signal === "NodeNotReady");
  for (const ns of nodeSymptoms) {
    const children = symptoms.filter((s) => s !== ns && s.node && s.node === ns.node);
    children.forEach((c) => claimed.add(c));
    claimed.add(ns);
    incidents.push({
      primary: ns, symptoms: [ns, ...children], severity: ns.severity,
      title: `Node ${ns.node} NotReady — ${children.length} workload symptom(s) impacted`,
      rootHint: `The node has been NotReady for ${ns.dwellMinutes}m; the pod-level failures on it are almost certainly consequences, not independent faults.`,
      correlation: children.length ? "node-cascade" : "single",
    });
  }

  // Group the REMAINING symptoms per affected object — deliberately NOT per
  // rule. A workload that is OOMKilled *and* crash-looping is ONE problem (the
  // OOM causes the crash loop); grouping per rule produced two tickets for the
  // same underlying fault. Pod/workload symptoms therefore key on
  // (namespace, owner) only, so every signal on a workload lands in one incident.
  const groups = new Map();
  for (const s of symptoms) {
    if (claimed.has(s)) continue;
    const workloadScoped = s.kind === "pod" || s.kind === "workload";
    const key = workloadScoped
      ? `wl|${s.namespace || "-"}|${s.owner || s.pod || "-"}`
      : `${s.rule}|${s.namespace || "-"}|${s.owner || s.node || "-"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }

  for (const [key, group] of groups) {
    // Choose the ROOT-CAUSE signal, not merely the most severe: an OOM kill
    // explains a crash loop, a failed image pull explains an unready pod. The
    // others are folded in as corroborating symptoms.
    const byRoot = [...group].sort((a, b) => {
      const ra = ROOT_PRECEDENCE.indexOf(a.rule), rb = ROOT_PRECEDENCE.indexOf(b.rule);
      const pa = ra === -1 ? 99 : ra, pb = rb === -1 ? 99 : rb;
      if (pa !== pb) return pa - pb;
      return SEV_RANK[a.severity] - SEV_RANK[b.severity];
    });
    const primary = byRoot[0];

    // Severity = worst across the merged signals, then breadth escalation.
    let severity = group.reduce((w, s) => worstSev(w, s.severity), "SEV-5");
    const distinctPods = new Set(group.map((s) => s.pod).filter(Boolean)).size;
    if (distinctPods >= 3 && SEV_RANK[severity] > 1) severity = worstSev(severity, "SEV-2");

    // Cluster-scoped objects (nodes, cluster operators) have no namespace —
    // don't render a "null/" prefix for them.
    const qualify = (n) => (primary.namespace ? `${primary.namespace}/${n}` : n);
    const scope = primary.owner ? qualify(primary.owner) : (primary.node || "cluster");
    const signals = [...new Set(byRoot.map((s) => s.signal))];
    const extra = signals.length - 1;

    let title = `${primary.signal} — ${primary.owner ? scope : (primary.pod ? qualify(primary.pod) : scope)}`;
    if (extra > 0) title += ` (+${extra} related signal${extra > 1 ? "s" : ""})`;
    else if (distinctPods > 1) title += ` (${distinctPods} instances)`;

    const isMerged = signals.length > 1;
    incidents.push({
      primary,
      symptoms: byRoot,
      severity,
      title,
      signals,
      // Workload-scoped key so the signature stays stable even as the mix of
      // firing rules changes — that is what prevents a second ticket appearing
      // when, say, the OOM window lapses but the crash loop continues.
      groupKey: key.startsWith("wl|") ? key : null,
      rootHint: isMerged
        ? `${signals.length} signals on the same workload were merged into one incident. "${primary.signal}" is treated as the root cause; ${signals.slice(1).join(", ")} are consequences.`
        : null,
      correlation: isMerged ? "causal-merge" : (distinctPods > 1 ? "workload-group" : "single"),
    });
  }

  return incidents;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
/**
 * Evaluate every threshold against live cluster state and return the incidents
 * that WOULD be opened. Read-only. Never raises a ticket (shadow mode).
 */
export async function detectIncidents({ cluster = "local" } = {}) {
  // Episodes are remembered per cluster: the same app on two clusters is two histories.
  const ck = String(cluster || "local").toLowerCase();
  const T = getThresholds();

  const [pods, nodes, deploys, operators, pvcs, amAlerts] = await Promise.all([
    ocpGet("/api/v1/pods?limit=3000").catch(() => ({ items: [] })),
    ocpGet("/api/v1/nodes").catch(() => ({ items: [] })),
    ocpGet("/apis/apps/v1/deployments?limit=1000").catch(() => ({ items: [] })),
    ocpGet("/apis/config.openshift.io/v1/clusteroperators").catch(() => ({ items: [] })),
    ocpGet("/api/v1/persistentvolumeclaims?limit=1000").catch(() => ({ items: [] })),
    fetchAlertmanager(),
  ]);
  const jobs = T.jobFailed?.enabled ? await ocpGet("/apis/batch/v1/jobs?limit=2000").catch(() => ({ items: [] })) : { items: [] };

  const symptoms = [];
  collectNodeSymptoms(nodes.items || [], T, symptoms);
  const restartKeys = new Set();
  collectPodSymptoms(pods.items || [], T, symptoms, restartKeys);
  collectWorkloadSymptoms(deploys.items || [], T, symptoms);
  collectOperatorSymptoms(operators.items || [], T, symptoms);
  collectPvcSymptoms(pvcs.items || [], T, symptoms);
  collectJobSymptoms(jobs.items || [], T, symptoms);
  await collectPvcFillingSymptoms(T, symptoms);
  await collectVMSymptoms(T, symptoms);

  pruneRestartHistory(restartKeys);

  const correlated = correlate(symptoms);

  // Fingerprint, apply recurrence memory, and shape the result.
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const seenThisScan = new Set();
  const out = [];
  for (const inc of correlated) {
    const p = inc.primary;
    // Workload-scoped when available, so a workload keeps ONE signature (and so
    // ONE ticket) even as the set of firing rules changes over time.
    const signature = inc.groupKey
      ? `wl:${p.namespace || "cluster"}:${p.owner || stableName(p.pod) || "-"}`
      : `${p.rule}:${p.namespace || "cluster"}:${p.owner || p.node || stableName(p.pod) || "-"}`;
    seenThisScan.add(signature);
    const prev = _seen.get(`${ck}|${signature}`);

    // True recurrence = the condition disappeared for longer than the gap and
    // then returned. A continuously-present condition stays occurrence #1 no
    // matter how many times we poll.
    const gap = prev ? minutesSince(prev.lastSeen) : null;
    const isNewEpisode = !prev || (gap != null && gap > recurrenceGapMinutes());
    const occurrences = isNewEpisode ? ((prev?.occurrences || 0) + 1) : (prev.occurrences || 1);
    const firstSeen = isNewEpisode
      ? new Date(now - (p.dwellMinutes || 0) * 60000).toISOString()
      : prev.firstSeen;
    _seen.set(`${ck}|${signature}`, { firstSeen, lastSeen: nowIso, occurrences });

    // Strongest live restart activity across the correlated symptoms.
    const activeRestart = inc.symptoms.map((s) => s.restartRate).filter(Boolean)
      .sort((a, b) => b.gained - a.gained)[0] || null;
    // Highest cumulative restart count across the merged symptoms, regardless of
    // which trigger fired. Present even when there is no live restart *rate*.
    const peakRestarts = inc.symptoms.reduce((m, s) => Math.max(m, s.restartCount || 0), 0) || null;

    // Chronic: already broken longer than the chronic window when first seen.
    //
    // ACTIVITY OVERRIDE: age alone is the wrong test for something that is still
    // actively failing. A deployment stuck at 0/2 for ten days is genuinely a
    // Problem record; a container that has restarted 2,141 times and is STILL
    // restarting every few seconds is a live incident that happens to be old.
    // When a detection shows current restart velocity we treat it as active and
    // let it page, regardless of age. Disable with
    // INCIDENT_CHRONIC_ACTIVITY_OVERRIDE=false to go back to age-only.
    const ageMinutes = p.dwellMinutes ?? minutesSince(firstSeen) ?? 0;
    const chronicH = chronicHours();
    const chronicByAge = ageMinutes > chronicH * 60;
    const activityOverride = chronicByAge && !!activeRestart && chronicActivityOverride();
    const chronic = chronicByAge && !activityOverride;

    // Repeat-offender escalation: bump one severity level and flag it.
    const escalateAt = escalateAfterOccurrences();
    const repeatEscalated = occurrences >= escalateAt;
    const baseSeverity = inc.severity;
    const escalatedSeverity = repeatEscalated
      ? (["SEV-1", "SEV-2", "SEV-3", "SEV-4", "SEV-5"][Math.max(0, (SEV_RANK[baseSeverity] || 3) - 2)] || baseSeverity)
      : baseSeverity;
    const effectiveSeverity = escalatedSeverity;

    // Ticket eligibility for UNATTENDED creation: severity floor + not chronic.
    // (Chronic items remain fully promotable by hand from the UI.)
    const meetsSeverity = SEV_RANK[effectiveSeverity] <= (SEV_RANK[autoSeverityFloor()] || 2);
    const autoTicketEligible = meetsSeverity && !chronic;

    out.push({
      signature,
      title: inc.title,
      severity: effectiveSeverity,
      baseSeverity,
      escalated: repeatEscalated,
      escalationLevel: repeatEscalated ? Math.min(3, Math.floor(occurrences / escalateAt)) : 0,
      escalationReason: repeatEscalated
        ? `Recurred ${occurrences}× (escalation threshold ${escalateAt}). Severity raised ${baseSeverity} → ${effectiveSeverity}. A repeatedly-returning fault is an unresolved root cause — raise a Problem record rather than closing another Incident.`
        : null,
      correlation: inc.correlation,
      symptomCount: inc.symptoms.length,
      namespace: p.namespace || null,
      target: p.owner || p.pod || p.node || null,
      // The specific container the root-cause signal fired on. The remediation
      // planner needs this: bumping containers[0] on a multi-container pod would
      // give the extra memory to a sidecar and leave the offender unchanged.
      container: p.container || null,
      pod: p.pod || null,
      node: p.node || null,
      kind: p.kind,
      signal: p.signal,
      signals: inc.signals || [p.signal],
      rule: p.rule,
      thresholdStandard: p.standard,
      threshold: T[p.rule] || null,
      dwellMinutes: p.dwellMinutes,
      dwellHuman: humanizeMinutes(p.dwellMinutes),
      ageHuman: humanizeMinutes(ageMinutes),
      detectedAt: nowIso,
      firstSeen,
      occurrences,
      recurring: occurrences > 1,
      chronic,
      classification: chronic ? "problem" : "incident",
      chronicReason: chronic
        ? `Already failing for ${humanizeMinutes(ageMinutes)} when first detected (chronic threshold ${chronicH}h). Treated as a Problem candidate, not a new Incident — raise it manually if you want a ticket.`
        : null,
      // Old, but still actively failing — explain why it is being treated as live.
      activityOverride,
      activityReason: activityOverride
        ? `${humanizeMinutes(ageMinutes)} old, but still actively restarting (${activeRestart.gained}× in the last ${activeRestart.windowMinutes}m) — treated as a LIVE incident rather than a chronic Problem.`
        : null,
      rootHint: inc.rootHint,
      evidence: inc.symptoms.slice(0, 8).map((s) => s.evidence),
      affected: inc.symptoms.slice(0, 20).map((s) => ({
        namespace: s.namespace, pod: s.pod || null, container: s.container || null,
        node: s.node || null, owner: s.owner || null, signal: s.signal,
        restartRate: s.restartRate || null, trigger: s.trigger || null,
      })),
      // Distinct containers involved — a 1/2 pod must show WHICH container failed.
      containers: [...new Set(inc.symptoms.map((s) => s.container).filter(Boolean))],
      // Strongest live restart activity across the correlated symptoms.
      restartRate: activeRestart,
      restartCount: peakRestarts,
      // Transparency: exactly what the automation would do, and why.
      wouldRaiseTicket: autoTicketEligible,
      autoTicketEligible,
      autoTicketBlockedBy: autoTicketEligible ? null : (chronic ? "chronic" : "severity-floor"),
      wouldBeAutoRemediable: AUTO_REMEDIABLE_RULES.has(p.rule),
      shadowMode: true,
    });
  }

  // Age out signatures that have fully cleared, so a later reappearance counts
  // as a real recurrence and self-heal detection can see them disappear.
  for (const [key, rec] of _seen) {
    const [kc, ...rest] = key.split("|"); const sig = rest.join("|");
    if (kc === ck && !seenThisScan.has(sig) && (minutesSince(rec.lastSeen) ?? 0) > 24 * 60) _seen.delete(key);
  }

  out.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || (b.symptomCount - a.symptomCount));

  const bySeverity = out.reduce((m, i) => { m[i.severity] = (m[i.severity] || 0) + 1; return m; }, {});
  return {
    shadowMode: true,
    notice: "Shadow mode — detections only. No ServiceNow tickets were raised, no notifications sent, and nothing was remediated.",
    incidents: out,
    // Live signature set, so the poller can spot conditions that have cleared.
    activeSignatures: [...seenThisScan],
    stats: {
      detections: out.length,
      symptoms: symptoms.length,
      correlationSavings: Math.max(0, symptoms.length - out.length), // tickets avoided by correlating
      chronic: out.filter((i) => i.chronic).length,
      activeOverrides: out.filter((i) => i.activityOverride).length,
      escalated: out.filter((i) => i.escalated).length,
      recurring: out.filter((i) => i.recurring).length,
      wouldRaiseTickets: out.filter((i) => i.autoTicketEligible).length,
      bySeverity,
      alertmanagerAlerts: Array.isArray(amAlerts) ? amAlerts.filter((a) => a.status?.state === "active").length : 0,
    },
    policy: {
      chronicHours: chronicHours(),
      autoSeverityFloor: autoSeverityFloor(),
      recurrenceGapMinutes: recurrenceGapMinutes(),
      chronicActivityOverride: chronicActivityOverride(),
      escalateAfterOccurrences: escalateAfterOccurrences(),
    },
    thresholds: T,
    generatedAt: nowIso,
  };
}
