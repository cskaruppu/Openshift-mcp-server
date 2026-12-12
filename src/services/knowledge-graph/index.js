/**
 * Fleet knowledge graph service.
 *
 * On every agent (one per cluster): builds that cluster's graph from its own
 * API, cached for a minute, and answers questions on it (access paths, blast
 * radius, attack paths, AI bill of materials).
 *
 * On the hub: pulls each cluster's graph (the same way Ops Twin's DR check
 * does), keeps the latest copy, a short history in PostgreSQL when there is a
 * database, and the whole fleet in Neo4j when NEO4J_URL is set.
 *
 * Switch: KNOWLEDGE_GRAPH=off turns all of it off (the screens say so).
 */
import { buildGraph } from "./builder.js";
import { Graph, diff } from "./graph.js";
import * as A from "./analyses.js";
import { memoryStore, postgresStore, neo4jStore } from "./stores.js";

export { buildGraph, Graph, diff, A };

export const enabled = (env = process.env) => !["off", "false", "0", "no"].includes(String(env.KNOWLEDGE_GRAPH || "on").toLowerCase());

let _deps = {
  ocp: null,            // { fetch(path) → JSON }
  scans: async () => [], // → image scan results [{ image, vulnerabilities }]
  kev: async () => null, // → Set of CVE ids in CISA KEV
  callers: async () => null, // → { isvcName: [{ name, count }] } from the Private AI router
  now: () => Date.now(),
};
export function configureGraph(deps) { _deps = { ..._deps, ...deps }; }

// A graph is "fresh" for CACHE_MS; after that the last one is still served (up to
// STALE_MS) while a new one builds in the background, so a question never waits
// for a full build that has been done before. One build per cluster at a time.
const CACHE_MS = Number(process.env.KNOWLEDGE_GRAPH_FRESH_MS) || 120_000;
const STALE_MS = Number(process.env.KNOWLEDGE_GRAPH_STALE_MS) || 30 * 60_000;
const _cache = new Map(); // cluster → { atMs, graph, sources }
const _building = new Map(); // cluster → Promise<graph>
export function _resetGraph() { _building.clear(); _cache.clear(); _fleet.clear(); _stores = null; _fv = { key: null, g: null, copies: null }; _ins = { key: null, value: null }; }

async function list(path) {
  try { return (await _deps.ocp.fetch(path))?.items || []; } catch { return null; }
}

/** This cluster's graph (on the agent). */
export async function clusterGraph(cluster = "local", { fresh = false } = {}) {
  if (!enabled()) throw Object.assign(new Error("The knowledge graph is turned off (KNOWLEDGE_GRAPH=off)"), { status: 503 });
  const hit = _cache.get(cluster);
  const age = hit ? _deps.now() - hit.atMs : Infinity;
  if (!fresh && age < CACHE_MS) return hit.graph;
  if (!fresh && age < STALE_MS) { rebuild(cluster).catch(() => {}); return hit.graph; } // stale-while-revalidate
  return rebuild(cluster);
}
/** Build (or join the build already running). */
function rebuild(cluster) {
  let run = _building.get(cluster);
  if (!run) {
    run = buildNow(cluster).finally(() => _building.delete(cluster));
    _building.set(cluster, run);
  }
  return run;
}
/** Keep a cluster's graph built so questions answer at once (called on a timer). */
export async function warm(cluster = "local") {
  if (!enabled() || !_deps.ocp?.fetch) return null;
  const hit = _cache.get(cluster);
  if (hit && _deps.now() - hit.atMs < CACHE_MS) return hit.graph;
  return rebuild(cluster);
}
async function buildNow(cluster) {
  if (!_deps.ocp?.fetch) throw Object.assign(new Error("The knowledge graph is not connected to a cluster"), { status: 503 });
  const paths = {
    nodes: "/api/v1/nodes", namespaces: "/api/v1/namespaces", pods: "/api/v1/pods?limit=5000",
    replicasets: "/apis/apps/v1/replicasets?limit=5000", deployments: "/apis/apps/v1/deployments", statefulsets: "/apis/apps/v1/statefulsets", daemonsets: "/apis/apps/v1/daemonsets",
    services: "/api/v1/services", routes: "/apis/route.openshift.io/v1/routes", ingresses: "/apis/networking.k8s.io/v1/ingresses",
    pvcs: "/api/v1/persistentvolumeclaims", pvs: "/api/v1/persistentvolumes",
    roles: "/apis/rbac.authorization.k8s.io/v1/roles", clusterroles: "/apis/rbac.authorization.k8s.io/v1/clusterroles",
    rolebindings: "/apis/rbac.authorization.k8s.io/v1/rolebindings", clusterrolebindings: "/apis/rbac.authorization.k8s.io/v1/clusterrolebindings",
    groups: "/apis/user.openshift.io/v1/groups", networkpolicies: "/apis/networking.k8s.io/v1/networkpolicies",
    isvcs: "/apis/serving.kserve.io/v1beta1/inferenceservices",
    configmaps: "/api/v1/configmaps?limit=5000",
  };
  const keys = Object.keys(paths);
  const got = await Promise.all(keys.map((k) => list(paths[k])));
  const raw = Object.fromEntries(keys.map((k, i) => [k, got[i] || []]));
  if (got[keys.indexOf("nodes")] === null || got[keys.indexOf("pods")] === null) throw Object.assign(new Error("Could not read nodes and pods from this cluster"), { status: 502 });
  try { raw.scans = (await _deps.scans()) || []; } catch { raw.scans = []; }
  const g = buildGraph(raw, { cluster, at: new Date(_deps.now()).toISOString() });
  g.meta.sources = Object.fromEntries(keys.map((k, i) => [k, got[i] !== null]));
  g.meta.sources.scans = raw.scans.length > 0;
  _cache.set(cluster, { atMs: _deps.now(), graph: g });
  return g;
}

/** Compact status of one cluster's graph. */
export function summary(g) {
  const s = g.stats();
  return { cluster: g.meta.cluster, at: g.meta.at, things: s.things, links: s.links, kinds: s.kinds, sources: g.meta.sources || {} };
}

export async function ask(cluster, question, params = {}) {
  const g = await clusterGraph(cluster, { fresh: !!params.fresh });
  switch (question) {
    case "access": return { cluster, ...A.accessPaths(g, params), at: g.meta.at };
    case "who-can": return { cluster, subjects: A.whoCan(g, params), at: g.meta.at };
    case "hidden-admins": return { cluster, users: A.hiddenAdmins(g), serviceAccounts: A.powerfulServiceAccounts(g), at: g.meta.at };
    case "blast": return { cluster, ...A.blastRadius(g, params), at: g.meta.at };
    case "depends": return { cluster, ...A.dependsOn(g, params), at: g.meta.at };
    case "image-usage": return { cluster, usage: A.imageUsage(g, params), at: g.meta.at };
    case "attack-paths": {
      let kev = null;
      try { kev = await _deps.kev(); } catch { kev = null; }
      return { cluster, ...A.attackPaths(g, { ...params, kev }), scans: !!g.meta.sources?.scans, at: g.meta.at };
    }
    case "ai-bom": {
      let callers = null;
      try { callers = await _deps.callers(); } catch { callers = null; }
      return { cluster, ...A.aiBom(g, { ...params, callers }), at: g.meta.at };
    }
    default: throw Object.assign(new Error(`Unknown question: ${question}`), { status: 400 });
  }
}

/* ─────────────────────────── hub: the fleet ─────────────────────────── */

const _fleet = new Map(); // cluster → { at, things, links, ok, error, syncedAt, label }
let _stores = null;

/** Stores in use on the hub. NEO4J_URL / NEO4J_USER / NEO4J_PASSWORD; dbQuery when PostgreSQL is there. */
export function stores({ env = process.env, dbQuery = null, driverFactory = null } = {}) {
  if (_stores) return _stores;
  const list = [memoryStore()];
  if (dbQuery) list.push(postgresStore(dbQuery));
  if (env.NEO4J_URL) list.push(neo4jStore({ url: env.NEO4J_URL, user: env.NEO4J_USER || "neo4j", password: env.NEO4J_PASSWORD || "", database: env.NEO4J_DATABASE || undefined, driverFactory }));
  _stores = list;
  return list;
}
export const storeOf = (kind) => (_stores || []).find((s) => s.kind === kind) || null;

/**
 * Pull every cluster's graph into the hub's stores. fetchGraph(cluster) returns
 * the graph JSON (from the cluster's agent). A cluster that cannot be reached
 * keeps its last copy, marked stale.
 */
export async function syncFleet(clusters, fetchGraph, { now = Date.now } = {}) {
  const st = _stores || stores();
  const results = await Promise.all(clusters.map(async (c) => {
    try {
      const json = await fetchGraph(c.name);
      const storeErrors = [];
      for (const s of st) { try { await s.put(c.name, json); } catch (e) { storeErrors.push(`${s.kind}: ${e.message}`); } }
      _fleet.set(c.name, { cluster: c.name, label: c.label || c.name, at: json.meta?.at || null, things: json.nodes?.length || 0, links: json.edges?.length || 0, ok: true, stale: false, syncedAt: new Date(now()).toISOString(), kinds: countKinds(json), storeErrors });
      return true;
    } catch (e) {
      const prev = _fleet.get(c.name);
      _fleet.set(c.name, { ...(prev || { cluster: c.name, label: c.label || c.name, things: 0, links: 0 }), ok: false, stale: !!prev?.at, error: e.message });
      return false;
    }
  }));
  return { synced: results.filter(Boolean).length, total: clusters.length };
}
function countKinds(json) { const k = {}; for (const n of json.nodes || []) k[n.kind] = (k[n.kind] || 0) + 1; return k; }

export async function fleetStatus() {
  const st = _stores || stores();
  const storeStates = await Promise.all(st.map(async (s) => ({ kind: s.kind, ...(await s.status().catch((e) => ({ ok: false, error: e.message }))) })));
  const rows = [..._fleet.values()];
  const synced = rows.filter((r) => r.ok);
  const ages = synced.map((r) => (r.at ? Date.now() - Date.parse(r.at) : null)).filter((x) => x != null);
  return {
    enabled: enabled(),
    clusters: rows,
    kpis: { things: rows.reduce((s, r) => s + (r.things || 0), 0), links: rows.reduce((s, r) => s + (r.links || 0), 0), synced: synced.length, total: rows.length, oldestSec: ages.length ? Math.round(Math.max(...ages) / 1000) : null },
    stores: storeStates,
    primary: storeStates.find((s) => s.kind === "neo4j") ? "neo4j" : storeStates.find((s) => s.kind === "postgres") ? "postgres" : "memory",
  };
}

/** What changed in a cluster's graph since `before` (needs PostgreSQL history). */
export async function changesSince(cluster, before) {
  const pg = storeOf("postgres");
  if (!pg) throw Object.assign(new Error("History needs the hub database"), { status: 501 });
  const [old, cur] = await Promise.all([pg.get(cluster, { before }), pg.get(cluster)]);
  if (!old || !cur) throw Object.assign(new Error("No graph saved for that time yet"), { status: 404 });
  const d = diff(old, cur);
  return { cluster, from: old.meta?.at, to: cur.meta?.at, counts: { added: d.added.length, removed: d.removed.length, changed: d.changed.length, linksAdded: d.linksAdded.length, linksRemoved: d.linksRemoved.length }, ...d, added: d.added.slice(0, 200), removed: d.removed.slice(0, 200), changed: d.changed.slice(0, 200) };
}

/** Access paths for one person across every cluster (hub). ask(cluster) → per-cluster answer. */
export async function fleetAccess(clusters, askCluster) {
  const out = await Promise.all(clusters.map(async (c) => {
    try { return { cluster: c.name, label: c.label || c.name, ...(await askCluster(c.name)) }; }
    catch (e) { return { cluster: c.name, label: c.label || c.name, error: e.message, paths: [] }; }
  }));
  return { clusters: out, paths: out.flatMap((c) => (c.paths || []).map((p) => ({ ...p, cluster: c.cluster, label: c.label }))), hidden: out.reduce((s, c) => s + (c.hidden || 0), 0), direct: out.reduce((s, c) => s + (c.direct || 0), 0) };
}

/* ─────────────────────────── hub: explore, insights, ask ─────────────────────────── */

import * as F from "./fleet.js";
export { F };

let _fv = { key: null, g: null, copies: null };
/** The whole fleet as one graph, from the hub's latest copies (rebuilt after each sync). */
export async function fleetView() {
  const mem = storeOf("memory") || (_stores || stores())[0];
  const names = await mem.clusters();
  const key = names.map((n) => `${n}@${_fleet.get(n)?.at || ""}`).join(",");
  if (_fv.key === key && _fv.g) return _fv;
  const copies = {};
  for (const n of names) copies[n] = await mem.get(n);
  _fv = { key, g: F.fleetGraph(copies), copies };
  _ins = { key: null, value: null };
  return _fv;
}

let _ins = { key: null, value: null };
export async function fleetInsights({ fresh = false } = {}) {
  const fv = await fleetView();
  if (!fresh && _ins.key === fv.key && _ins.value) return _ins.value;
  let rank = null, engine = "built-in";
  const neo = storeOf("neo4j");
  if (neo) { try { rank = await neo.gdsPageRank(); if (rank) engine = "Neo4j Graph Data Science"; } catch { rank = null; } }
  let kev = null;
  try { kev = await _deps.kev(); } catch { kev = null; }
  const spof = F.singlePointsOfFailure(fv.g, { rank });
  const comm = F.appCommunities(fv.g);
  const attacks = F.shortestAttackPaths(fv.copies, { kev });
  const value = {
    at: new Date().toISOString(), engine,
    spof, communities: comm.communities, cross: comm.cross, communityBasis: comm.basis, attacks: attacks.slice(0, 10),
    kpis: { spof: spof.length, attacks: attacks.length, communities: comm.communities.length, unlabelled: comm.communities.filter((c) => !c.labelled).reduce((s, c) => s + c.members.length, 0) },
  };
  _ins = { key: fv.key, value };
  return value;
}

export async function runSaved(id) {
  const neo = storeOf("neo4j");
  const q = F.SAVED.find((x) => x.id === id);
  if (!q) throw Object.assign(new Error("Unknown saved question"), { status: 404 });
  if (!neo) throw Object.assign(new Error("Saved questions run on Neo4j (set NEO4J_URL on the hub)"), { status: 501 });
  return { question: q.label, cypher: q.cypher, answer: null, ...(await neo.queryGraph(q.cypher, {}, { timeoutMs: 10_000 })) };
}
