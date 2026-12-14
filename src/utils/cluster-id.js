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
  if (v === hubAgent()) return "local";
  // On a spoke, "local" is the spoke itself: compare and key it by its own name,
  // because its records live in the hub's database where "local" means the hub.
  if (!v || v === "local") return spokeSelf() || "local";
  return v;
}

/** This process's own cluster name (lower-case) when it is a spoke other than the hub's agent; else null. */
function spokeSelf(env = process.env) {
  if (String(env.MCP_MODE || "").toLowerCase() !== "spoke" || !env.CLUSTER_NAME) return null;
  const n = String(env.CLUSTER_NAME).toLowerCase();
  return n === hubAgent() ? null : n;
}

/**
 * A key-value key for per-cluster state that is saved without a cluster in it
 * (e.g. "watcher_state"). On a spoke it gets the spoke's name so spokes and the
 * hub never overwrite each other through the shared database.
 */
export function scopedKey(base, env = process.env) {
  const self = spokeSelf(env);
  return self ? `${base}@${self}` : base;
}

/** True when a record (its cluster field) belongs to the selected cluster. */
export function sameCluster(recordCluster, selected) {
  if (selected === "all") return true;
  return clusterKey(recordCluster) === clusterKey(selected);
}

/**
 * The name to STORE for "this cluster". On the hub that is "local". On a spoke,
 * "local" means the spoke itself, but the spoke writes through the hub's database
 * (DB relay), where "local" means the hub — so a spoke must store its own name.
 * Without this, an assessment or upgrade session run on Cluster01 shows up under
 * the hub cluster.
 */
export function ownCluster(c, env = process.env) {
  const v = String(c ?? "").trim();
  if ((!v || v.toLowerCase() === "local") && String(env.MCP_MODE || "").toLowerCase() === "spoke" && env.CLUSTER_NAME) return env.CLUSTER_NAME;
  return v || "local";
}

/** ownCluster, but the hub's own agent (HUB_AGENT_CLUSTER) still stores "local" like the hub. */
export function ownClusterName(c, env = process.env) {
  const n = ownCluster(c, env);
  return clusterKey(n) === "local" ? "local" : n;
}

/** The cluster a hub-local request is about: the ?cluster value, else the hub's own. */
export const requestedCluster = (url) => url.searchParams.get("cluster") || "local";

/** Every lower-case name a cluster's rows may carry (for SQL `= ANY($n)`). */
export function clusterAliases(c) {
  const k = clusterKey(c);
  return k === "local" ? ["local", hubAgent()] : [k];
}
