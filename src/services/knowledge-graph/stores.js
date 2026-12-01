/**
 * Where the fleet knowledge graph is kept on the hub.
 *
 *   memory      always: the latest copy of each cluster's graph
 *   postgres    when the hub has a database: a short history per cluster
 *               (for "what changed since it last worked")
 *   neo4j       when NEO4J_URL is set: the whole fleet as one graph that can be
 *               explored and queried (read-only Cypher)
 *
 * Every store holds a COPY. Each sync replaces a cluster's part entirely, so a
 * store never keeps a link the cluster no longer has.
 */

export function memoryStore() {
  const data = new Map();
  return {
    kind: "memory",
    async put(cluster, json) { data.set(cluster, json); },
    async get(cluster) { return data.get(cluster) || null; },
    async clusters() { return [...data.keys()]; },
    async status() { return { ok: true }; },
  };
}

export function postgresStore(dbQuery, { keep = 48 } = {}) {
  let ready = null;
  const init = () => (ready ||= dbQuery(`CREATE TABLE IF NOT EXISTS kg_snapshots (
      cluster TEXT NOT NULL, at TIMESTAMPTZ NOT NULL, things INT, links INT, data JSONB,
      PRIMARY KEY (cluster, at))`).catch((e) => { ready = null; throw e; }));
  return {
    kind: "postgres",
    async put(cluster, json) {
      await init();
      const at = json.meta?.at || new Date().toISOString();
      await dbQuery("INSERT INTO kg_snapshots (cluster, at, things, links, data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (cluster, at) DO NOTHING",
        [cluster, at, json.nodes?.length || 0, json.edges?.length || 0, JSON.stringify(json)]);
      await dbQuery(`DELETE FROM kg_snapshots WHERE cluster = $1 AND at NOT IN (SELECT at FROM kg_snapshots WHERE cluster = $1 ORDER BY at DESC LIMIT ${Math.max(1, keep | 0)})`, [cluster]);
    },
    async get(cluster, { before = null } = {}) {
      await init();
      const r = before
        ? await dbQuery("SELECT data FROM kg_snapshots WHERE cluster = $1 AND at <= $2 ORDER BY at DESC LIMIT 1", [cluster, before])
        : await dbQuery("SELECT data FROM kg_snapshots WHERE cluster = $1 ORDER BY at DESC LIMIT 1", [cluster]);
      const d = r?.rows?.[0]?.data;
      return typeof d === "string" ? JSON.parse(d) : d || null;
    },
    async history(cluster) {
      await init();
      const r = await dbQuery("SELECT at, things, links FROM kg_snapshots WHERE cluster = $1 ORDER BY at DESC", [cluster]);
      return r?.rows || [];
    },
    async status() { try { await init(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } },
  };
}

/** Read-only Cypher only: no writes, no procedures that change anything. */
export function isReadOnlyCypher(q = "") {
  const s = String(q).replace(/\/\/.*$/gm, "").replace(/'[^']*'|"[^"]*"/g, "''");
  if (/\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH)\b/i.test(s)) return false;
  if (/\bCALL\b/i.test(s) && !/\bCALL\s+(db\.labels|db\.relationshipTypes|gds\.[\w.]+\.stream)\b/i.test(s)) return false;
  return /\b(MATCH|RETURN|WITH|UNWIND|CALL)\b/i.test(s);
}

/**
 * Neo4j. Things become (:Thing {id, kind, name, ns, cluster, …}); links become
 * [:LINK {rel}] so any relation name is allowed without building query text.
 * The driver is loaded only when NEO4J_URL is set.
 */
export function neo4jStore({ url, user, password, database = undefined, driverFactory = null }) {
  let driver = null;
  const connect = async () => {
    if (driver) return driver;
    if (driverFactory) { driver = await driverFactory(); return driver; }
    const neo4j = (await import("neo4j-driver")).default;
    driver = neo4j.driver(url, neo4j.auth.basic(user, password), { disableLosslessIntegers: true });
    return driver;
  };
  const session = async (mode) => (await connect()).session({ database, defaultAccessMode: mode });
  const flat = (props = {}) => {
    const o = {};
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (["string", "number", "boolean"].includes(typeof v)) o[k] = v;
      else if (Array.isArray(v) && v.every((x) => ["string", "number"].includes(typeof x))) o[k] = v;
      else o[k] = JSON.stringify(v);
    }
    return o;
  };
  return {
    kind: "neo4j",
    async put(cluster, json) {
      const s = await session("WRITE");
      try {
        await s.executeWrite(async (tx) => {
          await tx.run("MATCH (n:Thing {cluster: $c}) DETACH DELETE n", { c: cluster });
          const nodes = (json.nodes || []).map((n) => ({ uid: `${cluster}|${n.id}`, id: n.id, kind: n.kind, name: n.name, ns: n.ns || "", props: flat(n.props) }));
          for (let i = 0; i < nodes.length; i += 2000) {
            await tx.run("UNWIND $rows AS r CREATE (n:Thing {uid: r.uid}) SET n += r.props, n.id = r.id, n.kind = r.kind, n.name = r.name, n.ns = r.ns, n.cluster = $c", { rows: nodes.slice(i, i + 2000), c: cluster });
          }
          const edges = (json.edges || []).map((e) => ({ a: `${cluster}|${e.from}`, b: `${cluster}|${e.to}`, rel: e.rel }));
          for (let i = 0; i < edges.length; i += 5000) {
            await tx.run("UNWIND $rows AS r MATCH (a:Thing {uid: r.a}), (b:Thing {uid: r.b}) CREATE (a)-[:LINK {rel: r.rel, cluster: $c}]->(b)", { rows: edges.slice(i, i + 5000), c: cluster });
          }
        });
      } finally { await s.close(); }
    },
    async get() { return null; }, // the hub keeps the latest copy in memory; Neo4j is for exploring
    async query(cypher, params = {}, { limit = 500 } = {}) {
      if (!isReadOnlyCypher(cypher)) throw Object.assign(new Error("Only read-only queries are allowed here"), { status: 400 });
      const s = await session("READ");
      try {
        const r = await s.executeRead((tx) => tx.run(cypher, params));
        return r.records.slice(0, limit).map((rec) => Object.fromEntries(rec.keys.map((k) => { const v = rec.get(k); return [k, v && v.properties ? v.properties : v]; })));
      } finally { await s.close(); }
    },
    async status() {
      try { const s = await session("READ"); try { await s.run("RETURN 1"); } finally { await s.close(); } return { ok: true }; }
      catch (e) { return { ok: false, error: e.message }; }
    },
    async init() {
      const s = await session("WRITE");
      try { await s.run("CREATE CONSTRAINT thing_uid IF NOT EXISTS FOR (n:Thing) REQUIRE n.uid IS UNIQUE"); await s.run("CREATE INDEX thing_kind IF NOT EXISTS FOR (n:Thing) ON (n.kind, n.cluster)"); }
      finally { await s.close(); }
    },
  };
}
