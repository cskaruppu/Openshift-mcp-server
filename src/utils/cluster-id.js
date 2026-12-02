/**
 * One rule for "is this record about that cluster?", used wherever AI
 * Intelligence filters hub-stored records by the selected cluster.
 *
 * The hub's own cluster has several names: no value (older records), "local"
 * (what the console sends) and HUB_AGENT_CLUSTER (its agent). They all mean
 * the same cluster. "all" means every cluster (fleet views only).
 */
const hubAgent = () => String(process.env.HUB_AGENT_CLUSTER || "hub-cluster").toLowerCase();

/** Canonical id: the hub's own cluster becomes "local"; others are lower-cased. */
export function clusterKey(c) {
  const v = String(c ?? "").trim().toLowerCase();
  return !v || v === "local" || v === hubAgent() ? "local" : v;
}

/** True when a record (its cluster field) belongs to the selected cluster. */
export function sameCluster(recordCluster, selected) {
  if (selected === "all") return true;
  return clusterKey(recordCluster) === clusterKey(selected);
}

/** The cluster a hub-local request is about: the ?cluster value, else the hub's own. */
export const requestedCluster = (url) => url.searchParams.get("cluster") || "local";

/** Every lower-case name a cluster's rows may carry (for SQL `= ANY($n)`). */
export function clusterAliases(c) {
  const k = clusterKey(c);
  return k === "local" ? ["local", hubAgent()] : [k];
}
