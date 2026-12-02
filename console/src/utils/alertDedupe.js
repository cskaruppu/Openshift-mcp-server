/**
 * One row per problem in "Alerts & AI insights".
 *
 * The same problem arrives from up to three sources — the AI monitor
 * ("Pod cart-7f4d-x is in CrashLoopBackOff"), Alertmanager (KubePodCrashLooping)
 * and Kubernetes events (BackOff, Unhealthy) — and once per pod as pods are
 * recreated. Items are grouped by namespace + workload + kind of problem.
 * Pure functions (also used by the server's tests).
 */

/** The workload a pod belongs to, from its generated name. */
export function workloadOf(podName = "") {
  const n = String(podName);
  // Kubernetes generates suffixes from an alphabet without vowels or 0/1/3.
  let m = n.match(/^(.+)-[bcdfghjklmnpqrstvwxz2456789]{6,10}-[bcdfghjklmnpqrstvwxz2456789]{5}$/); // Deployment → ReplicaSet → pod
  if (m) return m[1];
  m = n.match(/^(.+)-\d+$/); // StatefulSet
  if (m) return m[1];
  m = n.match(/^(.+)-[bcdfghjklmnpqrstvwxz2456789]{5}$/); // DaemonSet / Job
  if (m) return m[1];
  return n;
}

/** The kind of problem, whatever the source called it. */
export function problemClass(item = {}) {
  const t = `${item.type || ""} ${item.title || item.name || ""} ${item.message || item.summary || ""}`.toLowerCase();
  if (/oom/.test(t)) return "oom";
  if (/imagepull|errimagepull|pulling image|pull image|inspectfailed|invalidimagename/.test(t)) return "image";
  if (/crashloop|back-off restarting|backoff|restarting failed|restart/.test(t)) return "crash";
  if (/unhealthy|probe failed|readiness|liveness/.test(t)) return "crash";
  if (/failedscheduling|pending|insufficient|unschedulable/.test(t)) return "pending";
  if (/failedmount|failedattach|persistentvolumeclaim|pvc/.test(t)) return "storage";
  if (/notready|node.*not ready/.test(t)) return "node";
  return (item.type || item.name || item.title || "other").toLowerCase().replace(/\s+/g, "-").slice(0, 40);
}

/** "namespace|kind/name-or-workload|class" — the identity of a problem. */
export function problemKey(item = {}) {
  const res = String(item.resource || "");
  const [kind, ...rest] = res.split("/");
  const name = rest.join("/");
  const obj = kind === "pod" ? `wl/${workloadOf(name)}` : res || "-";
  return `${item.namespace || ""}|${obj}|${problemClass(item)}`;
}

const RANK = { critical: 0, warning: 1, info: 2 };

/**
 * Merge items with the same problem key. The kept row is the most severe one
 * (an AI insight wins a tie, it carries the analysis); it lists every source,
 * the pods involved and the summed count.
 */
export function mergeProblems(items = []) {
  const groups = new Map();
  for (const it of items) {
    const k = problemKey(it);
    const g = groups.get(k);
    if (!g) { groups.set(k, { ...it, key: k, sources: [it.source || it.kind], pods: podOf(it), merged: 1 }); continue; }
    const better = (RANK[it.sevBucket] ?? 2) < (RANK[g.sevBucket] ?? 2) || ((RANK[it.sevBucket] ?? 2) === (RANK[g.sevBucket] ?? 2) && it.kind === "insight" && g.kind !== "insight");
    const keep = better ? { ...it, key: k, sources: g.sources, pods: g.pods, merged: g.merged } : g;
    keep.sources = [...new Set([...keep.sources, it.source || it.kind, g.source || g.kind])];
    keep.pods = [...new Set([...keep.pods, ...podOf(it), ...podOf(g)])].slice(0, 20);
    keep.count = (g.count || 1) + (it.count || 1);
    keep.merged = g.merged + 1;
    const ts = [g.timestamp, it.timestamp].filter(Boolean).sort().pop();
    if (ts) keep.timestamp = ts;
    groups.set(k, keep);
  }
  return [...groups.values()];
}
function podOf(it) { const r = String(it.resource || ""); return r.startsWith("pod/") ? [r.slice(4)] : []; }
