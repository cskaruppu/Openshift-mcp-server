/**
 * The fleet as one graph, on the hub: Explore (search, neighbours), Insights
 * (single points of failure, app communities, shortest attack paths), saved
 * questions and "Ask the graph" (plain English → read-only Cypher, Neo4j).
 *
 * Explore and Insights work from the hub's latest copy of every cluster, with
 * or without Neo4j. With Neo4j, saved questions and Ask run as Cypher, and
 * PageRank comes from Graph Data Science when that plugin is installed.
 * Ids are "<cluster>|<id>", the same uid Neo4j uses.
 */
import { Graph } from "./graph.js";
import * as A from "./analyses.js";
import { isReadOnlyCypher } from "./stores.js";

const NOISY = new Set(["Internet", "Namespace", "Image"]);

/** One graph of the whole fleet from per-cluster copies ({ cluster: json }). */
export function fleetGraph(copies) {
  const g = new Graph({ fleet: true });
  for (const [cluster, json] of Object.entries(copies || {})) {
    if (!json) continue;
    for (const n of json.nodes || []) {
      const uid = `${cluster}|${n.id}`;
      g.nodes.set(uid, { id: uid, kind: n.kind, name: n.name, ns: n.ns || "", props: { ...(n.props || {}), cluster } });
    }
    for (const e of json.edges || []) g.link(`${cluster}|${e.from}`, e.rel, `${cluster}|${e.to}`, e.props || {});
  }
  return g;
}

const view = (n) => n && ({ id: n.id, kind: n.kind, name: n.name, ns: n.ns, cluster: n.props.cluster, tier: n.props.tier ?? null, dataClass: n.props.dataClass || null, privileged: n.props.privileged || undefined });

/** Things whose name matches, best first. */
export function search(g, q, { limit = 20, kinds = null } = {}) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return [];
  const rank = { App: 0, BusinessService: 0, User: 1, Group: 1, Node: 1, InferenceService: 1, Model: 1, Service: 2, Workload: 2, ServiceAccount: 3, CVE: 3, Secret: 4, Pod: 5 };
  const out = [];
  for (const n of g.nodes.values()) {
    if (NOISY.has(n.kind) || (kinds && !kinds.includes(n.kind))) continue;
    const name = String(n.name).toLowerCase();
    const i = name.indexOf(s);
    if (i < 0) continue;
    out.push({ n, score: (name === s ? 0 : i === 0 ? 1 : 2) * 10 + (rank[n.kind] ?? 6) });
  }
  out.sort((a, b) => a.score - b.score || String(a.n.name).localeCompare(String(b.n.name)));
  return out.slice(0, limit).map((x) => ({ ...view(x.n), degree: g.out(x.n.id).length + g.in(x.n.id).length }));
}

/**
 * The neighbourhood of a thing, `depth` hops. Busy hubs (a namespace, a node
 * with 100 pods) are capped so the picture stays readable; `more` says how
 * many were left out per thing.
 */
export function neighbours(g, uid, { depth = 1, kinds = null, perNode = 30, maxNodes = 160 } = {}) {
  const start = g.get(uid);
  if (!start) throw Object.assign(new Error("Not found in the graph"), { status: 404 });
  const keep = new Map([[uid, start]]);
  const links = [];
  const more = {};
  let frontier = [uid];
  for (let d = 0; d < Math.min(3, Math.max(1, depth)); d++) {
    const next = [];
    for (const id of frontier) {
      const es = [...g.out(id).map((e) => ({ e, other: e.to })), ...g.in(id).map((e) => ({ e, other: e.from }))]
        .filter(({ other }) => { const n = g.get(other); return n && (other === uid || !NOISY.has(n.kind) || NOISY.has(start.kind)) && (!kinds || kinds.includes(n.kind) || other === uid); });
      if (es.length > perNode) more[id] = es.length - perNode;
      for (const { e, other } of es.slice(0, perNode)) {
        if (!keep.has(other)) { if (keep.size >= maxNodes) continue; keep.set(other, g.get(other)); next.push(other); }
        links.push({ from: e.from, to: e.to, rel: e.rel });
      }
    }
    frontier = next;
  }
  const seen = new Set();
  return {
    center: uid,
    nodes: [...keep.values()].map(view),
    links: links.filter((l) => keep.has(l.from) && keep.has(l.to) && !seen.has(`${l.from}>${l.rel}>${l.to}`) && seen.add(`${l.from}>${l.rel}>${l.to}`)),
    more,
    details: details(g, start),
  };
}

/** Facts about one thing for the side panel. */
export function details(g, n) {
  const ins = (rel) => g.in(n.id, rel).map((e) => g.get(e.from));
  const outs = (rel) => g.out(n.id, rel).map((e) => g.get(e.to));
  const facts = [];
  if (n.kind === "App") {
    const wls = ins("PART_OF");
    const pods = wls.flatMap((w) => g.in(w.id, "PART_OF").map((e) => g.get(e.from)));
    const nodes = [...new Set(pods.flatMap((p) => g.out(p.id, "RUNS_ON").map((e) => g.get(e.to).name)))];
    const biz = outs("SUPPORTS")[0];
    if (biz) facts.push(["Supports", `${biz.name}${biz.props.tier ? ` · Tier ${biz.props.tier}` : ""}`, biz.props.tier === 1 ? "r" : "b"]);
    facts.push(["Workloads · pods", `${wls.length} · ${pods.length}`]);
    facts.push(["Runs on nodes", nodes.slice(0, 4).join(", ") + (nodes.length > 4 ? ` +${nodes.length - 4}` : "")]);
    const cves = new Set(pods.flatMap((p) => g.out(p.id, "RUNS_IMAGE").flatMap((i) => g.out(i.to, "HAS_CVE").map((c) => g.get(c.to).name))));
    if (cves.size) facts.push(["Critical/high CVEs", `${cves.size} · ${[...cves][0]}`, "r"]);
  } else if (n.kind === "Node") {
    const pods = ins("RUNS_ON");
    facts.push(["Pods", String(pods.length)]);
    if (n.props.gpus) facts.push(["GPUs", `${n.props.gpus} × ${n.props.gpuProduct || "GPU"}`]);
    facts.push(["Ready", n.props.ready ? "yes" : "no", n.props.ready ? null : "r"]);
  } else if (n.kind === "User" || n.kind === "Group" || n.kind === "ServiceAccount") {
    const grants = outs("BOUND_TO").flatMap((b) => g.out(b.id, "GRANTS").map((r) => ({ b, r: g.get(r.to) })));
    const groups = n.kind === "User" ? ins("HAS_MEMBER") : [];
    if (groups.length) facts.push(["Groups", groups.map((x) => x.name).slice(0, 4).join(", ")]);
    if (n.kind === "Group") facts.push(["Members", String(outs("HAS_MEMBER").length)]);
    const admin = grants.filter((x) => x.b.props.scope === "*" && A.allows(x.r.props.rules || [], "*", "*"));
    facts.push(["Roles", grants.map((x) => x.r.name).slice(0, 4).join(", ") || "none directly"]);
    if (admin.length) facts.push(["Full control", `via ${admin.map((x) => x.b.name).join(", ")}`, "r"]);
    if (n.kind === "ServiceAccount") facts.push(["Used by pods", String(ins("RUNS_AS").length)]);
  } else if (n.kind === "Pod") {
    facts.push(["Node", outs("RUNS_ON")[0]?.name || "—"]);
    facts.push(["Service account", outs("RUNS_AS")[0]?.name || "—"]);
    const cves = outs("RUNS_IMAGE").flatMap((i) => g.out(i.id, "HAS_CVE").map((c) => g.get(c.to).name));
    if (cves.length) facts.push(["CVEs", cves.slice(0, 3).join(", "), "r"]);
    if (n.props.privileged) facts.push(["Privileged", "yes", "r"]);
  } else if (n.kind === "InferenceService") {
    const m = outs("SERVES")[0];
    if (m) facts.push(["Model", m.name]);
    facts.push(["Replicas", String(ins("SERVES_FOR").length)]);
    facts.push(["Apps calling it", ins("CALLS_MODEL").map((a) => a.name).join(", ") || "none labelled"]);
  } else {
    facts.push(["Links", `${g.out(n.id).length} out · ${g.in(n.id).length} in`]);
  }
  return { ...view(n), facts: facts.map(([k, v, level]) => ({ k, v, level: level || null })) };
}

/* ───────────────────────────── Insights ───────────────────────────── */

/** Undirected PageRank (built in; Neo4j GDS is used instead when it is installed). */
export function pageRank(g, { iterations = 20, damping = 0.85, skip = NOISY } = {}) {
  const ids = [...g.nodes.keys()].filter((k) => !skip.has(g.get(k).kind));
  const idx = new Map(ids.map((k, i) => [k, i]));
  const nb = ids.map((k) => [...g.out(k).map((e) => e.to), ...g.in(k).map((e) => e.from)].filter((x) => idx.has(x)).map((x) => idx.get(x)));
  let pr = new Float64Array(ids.length).fill(1 / Math.max(1, ids.length));
  for (let it = 0; it < iterations; it++) {
    const nx = new Float64Array(ids.length).fill((1 - damping) / Math.max(1, ids.length));
    for (let i = 0; i < ids.length; i++) { const d = nb[i].length; if (!d) continue; const share = (damping * pr[i]) / d; for (const j of nb[i]) nx[j] += share; }
    pr = nx;
  }
  return new Map(ids.map((k, i) => [k, pr[i]]));
}

const TIER_W = { 1: 3, 2: 2 };

/** Things too much depends on: tier-weighted apps behind them, with PageRank to break ties. */
export function singlePointsOfFailure(g, { rank = null, limit = 8 } = {}) {
  const pr = rank || pageRank(g);
  const appsOfPods = (pods) => {
    const apps = new Map();
    for (const p of pods) for (const w of g.out(p, "PART_OF")) {
      const wn = g.get(w.to);
      if (wn.props.workloadKind === "DaemonSet" || wn.props.system) continue;
      for (const a of g.out(w.to, "PART_OF")) {
        const biz = g.out(a.to, "SUPPORTS")[0];
        apps.set(a.to, biz ? g.get(biz.to).props.tier : null);
      }
    }
    return apps;
  };
  const rows = [];
  for (const n of g.nodes.values()) {
    let apps = null, why = null, kindLabel = n.kind;
    if (n.kind === "Node") { apps = appsOfPods(g.in(n.id, "RUNS_ON").map((e) => e.from)); kindLabel = n.props.gpus ? "GPU node" : "Node"; }
    else if (n.kind === "PV" && n.props.pinnedNode) { apps = appsOfPods(g.in(n.id, "BOUND_TO").flatMap((c) => g.in(c.from, "CLAIMS").map((e) => e.from))); kindLabel = "Local volume"; }
    else if (n.kind === "Service") { apps = appsOfPods(g.out(n.id, "SELECTS").map((e) => e.to)); }
    else if (n.kind === "User") continue; // people are weighed below, per cluster

    if (!apps || !apps.size) continue;
    const weight = [...apps.values()].reduce((s, t) => s + (TIER_W[t] || 1), 0);
    const t1 = [...apps.values()].filter((t) => t === 1).length;
    why = `${apps.size} app${apps.size === 1 ? "" : "s"}${t1 ? ` · ${t1} Tier 1` : ""}`;
    rows.push({ ...view(n), kindLabel, weight, why, pr: pr.get(n.id) || 0 });
  }
  // People: a person is a single point of failure when they are one of at most
  // two people with full control of a cluster (key-person risk).
  const adminsOf = new Map(); // cluster → Set of user names
  for (const u of g.ofKind("User")) {
    if (/^system:/.test(u.name) || u.name === "kube:admin") continue;
    const ids = [u.id, ...g.in(u.id, "HAS_MEMBER").map((e) => e.from)];
    const full = ids.some((s) => g.out(s, "BOUND_TO").some((e) => g.get(e.to).props.scope === "*" && g.out(e.to, "GRANTS").some((r) => A.allows(g.get(r.to).props.rules || [], "*", "*"))));
    if (!full) continue;
    const c = u.props.cluster;
    if (!adminsOf.has(c)) adminsOf.set(c, new Set());
    adminsOf.get(c).add(u.name);
  }
  const people = new Map();
  for (const [c, set] of adminsOf) {
    if (set.size > 2) continue;
    for (const name of set) {
      const p = people.get(name) || { ...view(g.get(`${c}|User:${name}`)), kindLabel: "Person", clusters: [], weight: 0, pr: 0 };
      p.clusters.push(c); p.weight += 4; p.pr += pr.get(`${c}|User:${name}`) || 0;
      p.why = `${set.size === 1 ? "the only person" : "one of 2 people"} with full control of ${p.clusters.join(", ")}`;
      people.set(name, p);
    }
  }
  const all = [...rows.filter((x) => x.kind !== "User"), ...people.values()].filter((r) => r.weight >= 3);
  const maxW = Math.max(1, ...all.map((r) => r.weight)), maxP = Math.max(1e-12, ...all.map((r) => r.pr));
  for (const r of all) r.score = Math.round(100 * (0.75 * (r.weight / maxW) + 0.25 * (r.pr / maxP)));
  return all.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Apps that work together: apps linked by what they share (namespace,
 * secrets, service accounts, models, volumes). No network traffic is used.
 */
export function appCommunities(g, { minShared = 2 } = {}) {
  const apps = g.ofKind("App").filter((a) => !a.props.system);
  const res = new Map(); // app → Set of shared things
  const add = (a, key) => { if (!res.has(a)) res.set(a, new Set()); res.get(a).add(key); };
  for (const a of apps) {
    for (const w of g.in(a.id, "PART_OF")) for (const p of g.in(w.from, "PART_OF")) {
      for (const rel of ["MOUNTS", "RUNS_AS", "CLAIMS"]) for (const e of g.out(p.from, rel)) add(a.id, e.to);
    }
    for (const e of g.out(a.id, "CALLS_MODEL")) add(a.id, `${a.props.cluster}|model|${g.get(e.to).name}`);
  }
  const ids = apps.map((a) => a.id);
  const w = new Map(ids.map((k) => [k, new Map()]));
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = ids[i], b = ids[j];
    const sa = res.get(a) || new Set(), sb = res.get(b) || new Set();
    let shared = 0; for (const x of sa) if (sb.has(x)) shared++;
    const sameNs = g.get(a).ns === g.get(b).ns && g.get(a).props.cluster === g.get(b).props.cluster ? 1 : 0;
    const weight = shared * 2 + sameNs;
    if (weight >= minShared) { w.get(a).set(b, weight); w.get(b).set(a, weight); }
  }
  const label = new Map(ids.map((k) => [k, k]));
  for (let it = 0; it < 20; it++) {
    let changed = false;
    for (const n of [...ids].sort()) {
      const score = new Map();
      for (const [m, x] of w.get(n)) score.set(label.get(m), (score.get(label.get(m)) || 0) + x);
      if (!score.size) continue;
      let best = label.get(n), bs = -1;
      for (const [l, s] of [...score.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (s > bs) { best = l; bs = s; }
      if (best !== label.get(n)) { label.set(n, best); changed = true; }
    }
    if (!changed) break;
  }
  const groups = new Map();
  for (const k of ids) { const l = label.get(k); if (!groups.has(l)) groups.set(l, []); groups.get(l).push(k); }
  const out = [...groups.values()].filter((m) => m.length >= 2).map((members) => {
    const biz = new Map();
    for (const m of members) for (const e of g.out(m, "SUPPORTS")) biz.set(g.get(e.to).name, (biz.get(g.get(e.to).name) || 0) + 1);
    const name = [...biz.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const links = [];
    for (const a of members) for (const [b, x] of w.get(a)) if (a < b && members.includes(b)) links.push({ from: a, to: b, weight: x });
    return { name: name || null, labelled: !!name, members: members.map((m) => view(g.get(m))), links };
  }).sort((a, b) => b.members.length - a.members.length);
  const cross = [];
  const gi = new Map(); out.forEach((c, i) => c.members.forEach((m) => gi.set(m.id, i)));
  for (const [a, nb] of w) for (const [b, x] of nb) if (a < b && gi.has(a) && gi.has(b) && gi.get(a) !== gi.get(b)) cross.push({ from: a, to: b, groups: [gi.get(a), gi.get(b)], weight: x });
  return { communities: out.slice(0, 12), cross: cross.slice(0, 40), basis: "shared namespaces, secrets, service accounts, volumes and models (no network traffic)" };
}

/** The shortest exploitable path to sensitive data on each cluster, from the per-cluster copies. */
export function shortestAttackPaths(copies, { kev = null } = {}) {
  const out = [];
  for (const [cluster, json] of Object.entries(copies || {})) {
    if (!json) continue;
    const r = A.attackPaths(Graph.fromJSON(json), { kev });
    for (const f of r.findings.filter((x) => x.tier === "fix-now")) out.push({ cluster, ...f, hops: f.steps.length - 1 });
  }
  return out.sort((a, b) => a.hops - b.hops || (b.maxCvss || 0) - (a.maxCvss || 0));
}

/* ───────────────────────────── Saved questions (Cypher) ───────────────────────────── */

export const SAVED = [
  { id: "admins", label: "Who has admin anywhere?", cypher: `MATCH (s:Thing)-[:LINK {rel:'BOUND_TO'}]->(b:Thing)-[:LINK {rel:'GRANTS'}]->(r:Thing {kind:'Role', name:'cluster-admin'})
OPTIONAL MATCH (s)-[:LINK {rel:'HAS_MEMBER'}]->(u:Thing {kind:'User'})
WITH coalesce(u.name, s.name) AS who, CASE WHEN u IS NULL THEN s.kind ELSE 'User via ' + s.name END AS how, b.name AS binding, r.cluster AS cluster
WHERE NOT who STARTS WITH 'system:'
RETURN who, how, binding, collect(DISTINCT cluster) AS clusters ORDER BY who LIMIT 200` },
  { id: "pci", label: "What reaches sensitive data from the internet?", cypher: `MATCH p=(:Thing {kind:'Internet'})-[:LINK*1..5]->(s:Thing {kind:'Secret'})
WHERE s.dataClass IS NOT NULL
RETURN p LIMIT 25` },
  { id: "tier1-single", label: "Tier 1 apps with one replica", cypher: `MATCH (w:Thing {kind:'Workload'})-[:LINK {rel:'PART_OF'}]->(a:Thing {kind:'App'})-[:LINK {rel:'SUPPORTS'}]->(b:Thing {kind:'BusinessService'})
WHERE b.tier = 1
MATCH (p:Thing)-[:LINK {rel:'PART_OF'}]->(w)
WITH w, a, b, count(p) AS pods WHERE pods = 1
RETURN w.cluster AS cluster, w.ns AS namespace, w.name AS workload, a.name AS app, b.name AS business LIMIT 200` },
  { id: "idle-admin-sa", label: "Admin service accounts no pod uses", cypher: `MATCH (sa:Thing {kind:'ServiceAccount'})-[:LINK {rel:'BOUND_TO'}]->(b:Thing)-[:LINK {rel:'GRANTS'}]->(:Thing {kind:'Role', name:'cluster-admin'})
WHERE NOT (:Thing {kind:'Pod'})-[:LINK {rel:'RUNS_AS'}]->(sa) AND NOT sa.ns STARTS WITH 'openshift' AND NOT sa.ns STARTS WITH 'kube-'
RETURN sa.cluster AS cluster, sa.ns AS namespace, sa.name AS serviceAccount, b.name AS binding LIMIT 200` },
  { id: "gpu", label: "What depends on each GPU node?", cypher: `MATCH (n:Thing {kind:'Node'}) WHERE n.gpus > 0
OPTIONAL MATCH (p:Thing)-[:LINK {rel:'RUNS_ON'}]->(n)
OPTIONAL MATCH (p)-[:LINK {rel:'SERVES_FOR'}]->(s:Thing)
RETURN n.cluster AS cluster, n.name AS node, n.gpus AS gpus, collect(DISTINCT s.name) AS models, count(DISTINCT p) AS pods LIMIT 100` },
  { id: "priv-exposed", label: "Privileged pods reachable from the internet", cypher: `MATCH p=(:Thing {kind:'Internet'})-[:LINK*1..3]->(pod:Thing {kind:'Pod'})
WHERE pod.privileged = true
RETURN p LIMIT 25` },
];

/* ───────────────────────────── Ask the graph ───────────────────────────── */

export const SCHEMA = `Neo4j graph of a fleet of OpenShift clusters.
Every node has label :Thing and properties: uid, kind, name, ns (namespace, may be ""), cluster.
kind is one of: Internet, External, Node, Namespace, Pod, Workload, App, BusinessService, Service, Route, PVC, PV, ServiceAccount, Secret, Role, Binding, User, Group, Image, CVE, InferenceService, Model, DataSource.
Extra properties: Node.gpus (int), Node.ready (bool); BusinessService.tier (1 = most critical); Namespace.dataClass and Secret.dataClass ("pci","pii","customer" or null);
Pod.privileged (bool); Workload.workloadKind ("Deployment","StatefulSet","DaemonSet"); Binding.scope ("*" = cluster-wide, else a namespace); CVE.severity ("critical","high"), CVE.cvss (number); InferenceService.ready (bool).
Every relationship is [:LINK {rel, cluster}]. rel values and direction:
(Pod)-RUNS_ON->(Node), (Pod)-IN->(Namespace), (Pod)-PART_OF->(Workload), (Workload)-PART_OF->(App), (App)-SUPPORTS->(BusinessService),
(Service)-SELECTS->(Pod), (Route)-TO->(Service), (Internet)-REACHES->(Route|Service), (Pod)-RUNS_AS->(ServiceAccount), (Pod)-MOUNTS->(Secret),
(Pod)-CLAIMS->(PVC), (PVC)-BOUND_TO->(PV), (PV)-PINNED_TO->(Node), (User|Group|ServiceAccount)-BOUND_TO->(Binding), (Binding)-GRANTS->(Role),
(Group)-HAS_MEMBER->(User), (Pod)-RUNS_IMAGE->(Image), (Image)-HAS_CVE->(CVE), (Pod)-SERVES_FOR->(InferenceService), (InferenceService)-SERVES->(Model),
(Model)-USES_DATA->(DataSource), (App)-CALLS_MODEL->(InferenceService),
(Workload)-CALLS->(Service|External) (found in env / ConfigMaps; link props via, key, source).
Workload.memLimit, Workload.image; Pod.ready (bool), Pod.restarts (int), Pod.node.
The role "cluster-admin" means full control.`;

export function askPrompt(question) {
  return {
    system: `You write ONE read-only Cypher query for Neo4j 5 that answers the user's question about their infrastructure.
${SCHEMA}
Rules: only MATCH / OPTIONAL MATCH / WHERE / WITH / RETURN / ORDER BY / LIMIT / UNWIND; never CREATE, MERGE, SET, DELETE, REMOVE, LOAD, CALL or FOREACH.
Match relationships as -[:LINK {rel:'NAME'}]->. Always end with LIMIT 200 or less. Prefer returning paths (p=...) when the answer is about how things connect, otherwise named columns.
Answer with only the query in a \`\`\`cypher block.`,
    user: String(question || "").slice(0, 500),
  };
}

/** Pull the Cypher out of a model reply, check it is read-only and bounded. */
export function extractCypher(text) {
  const m = String(text || "").match(/```(?:cypher)?\s*([\s\S]*?)```/i);
  let q = (m ? m[1] : String(text || "")).trim().replace(/;+\s*$/, "");
  if (!q) throw Object.assign(new Error("The AI did not return a query"), { status: 502 });
  if (!isReadOnlyCypher(q) || /\bCALL\b/i.test(q)) throw Object.assign(new Error("The generated query was not read-only, so it was not run"), { status: 422, cypher: q });
  const lim = q.match(/\bLIMIT\s+(\d+)\s*$/i);
  if (!lim) q += "\nLIMIT 200";
  else if (Number(lim[1]) > 200) q = q.replace(/\bLIMIT\s+\d+\s*$/i, "LIMIT 200");
  return q;
}

/** Ask: question → Cypher (LLM) → run (Neo4j, read-only) → short answer (LLM). */
export async function ask(question, { llm, neo, provider = null }) {
  if (!neo) throw Object.assign(new Error("Ask the graph needs Neo4j (set NEO4J_URL on the hub)"), { status: 501 });
  if (!question || !String(question).trim()) throw Object.assign(new Error("Type a question"), { status: 400 });
  const p = askPrompt(question);
  const r1 = await llm({ system: p.system, messages: [{ role: "user", content: p.user }], maxTokens: 600, temperature: 0, ...(provider ? { provider } : {}) });
  const cypher = extractCypher(r1?.text);
  const result = await neo.queryGraph(cypher, {}, { timeoutMs: 10_000, limit: 200 });
  let answer = null;
  try {
    const sample = JSON.stringify(result.rows.slice(0, 30)).slice(0, 6000);
    const r2 = await llm({ system: "Answer the question in one or two plain sentences from the query result. Use only the result; if it is empty, say nothing was found. No markdown.", messages: [{ role: "user", content: `Question: ${p.user}\nRows (${result.rows.length}): ${sample}${result.nodes.length ? `\nGraph: ${result.nodes.length} things, ${result.links.length} links` : ""}` }], maxTokens: 200, temperature: 0, ...(provider ? { provider } : {}) });
    answer = String(r2?.text || "").trim() || null;
  } catch { answer = null; }
  return { question: p.user, cypher, answer, ...result };
}
