/** The workload a pod belongs to, from its generated name (same rule as console/src/utils/alertDedupe.js). */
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
