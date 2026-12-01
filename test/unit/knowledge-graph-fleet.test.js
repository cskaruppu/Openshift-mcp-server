import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGraph } from "../../src/services/knowledge-graph/builder.js";
import * as F from "../../src/services/knowledge-graph/fleet.js";
import { neo4jStore } from "../../src/services/knowledge-graph/stores.js";

const md = (name, namespace, extra = {}) => ({ metadata: { name, namespace, ...extra } });
const pod = (name, ns, node, { owner, labels = {}, sa = "default", secrets = [], pvc } = {}) => ({ metadata: { name, namespace: ns, labels, ownerReferences: owner ? [{ kind: "ReplicaSet", name: owner }] : [] }, spec: { nodeName: node, serviceAccountName: sa, containers: [{ name: "c", image: "img:1", env: secrets.map((s) => ({ name: "X", valueFrom: { secretKeyRef: { name: s, key: "k" } } })) }], volumes: pvc ? [{ name: "d", persistentVolumeClaim: { claimName: pvc } }] : [] }, status: { phase: "Running" } });
function cluster(prefix) {
  return buildGraph({
    nodes: [md("worker-1"), md("worker-2")].map((n) => ({ ...n, status: { conditions: [{ type: "Ready", status: "True" }] } })),
    namespaces: [md("shop", undefined, { labels: { "tcs.com/business-service": "Checkout", "tcs.com/tier": "1" } }), md("pay", undefined, { labels: { "tcs.com/data-class": "pci", "tcs.com/business-service": "Payments", "tcs.com/tier": "1" } })],
    replicasets: [{ metadata: { name: "fe-1", namespace: "shop", ownerReferences: [{ kind: "Deployment", name: "frontend" }] } }, { metadata: { name: "ca-1", namespace: "shop", ownerReferences: [{ kind: "Deployment", name: "cart" }] } }, { metadata: { name: "pa-1", namespace: "pay", ownerReferences: [{ kind: "Deployment", name: "payapi" }] } }],
    pods: [
      pod("fe-1-a", "shop", "worker-2", { owner: "fe-1", labels: { app: "frontend" }, sa: "shop-sa", secrets: ["shared-db"] }),
      pod("ca-1-a", "shop", "worker-2", { owner: "ca-1", labels: { app: "cart" }, sa: "shop-sa", secrets: ["shared-db"] }),
      pod("pa-1-a", "pay", "worker-1", { owner: "pa-1", labels: { app: "payapi" }, sa: "pay-sa" }),
    ],
    services: [{ metadata: { name: "frontend", namespace: "shop" }, spec: { selector: { app: "frontend" } } }],
    routes: [{ metadata: { name: "shop", namespace: "shop" }, spec: { host: "shop.example", to: { name: "frontend" } } }],
    clusterroles: [{ metadata: { name: "cluster-admin" }, rules: [{ verbs: ["*"], resources: ["*"] }] }, { metadata: { name: "reader" }, rules: [{ verbs: ["get"], resources: ["secrets"] }] }],
    clusterrolebindings: [{ metadata: { name: "ops-admin" }, roleRef: { kind: "ClusterRole", name: "cluster-admin" }, subjects: [{ kind: "User", name: "rahul" }] }],
    rolebindings: [{ metadata: { name: "fe-secrets", namespace: "pay" }, roleRef: { kind: "ClusterRole", name: "reader" }, subjects: [{ kind: "ServiceAccount", name: "shop-sa", namespace: "shop" }] }],
    scans: [{ image: "img:1", vulnerabilities: [{ id: "CVE-1", severity: "critical", cvss: 9.8 }] }],
  }, { cluster: prefix }).toJSON();
}
const copies = { c1: cluster("c1"), c2: cluster("c2") };
const g = F.fleetGraph(copies);

describe("fleet graph: explore", () => {
  it("joins clusters with cluster-prefixed ids", () => {
    assert.ok(g.get("c1|App:shop/frontend"));
    assert.ok(g.get("c2|App:shop/frontend"));
    assert.equal(g.get("c2|App:shop/frontend").props.cluster, "c2");
  });
  it("finds things by name, apps first", () => {
    const r = F.search(g, "front");
    assert.equal(r[0].kind, "App");
    assert.equal(r.length, 6); // app, workload, service per cluster
  });
  it("returns a thing's neighbourhood with facts", () => {
    const r = F.neighbours(g, "c1|App:shop/frontend", { depth: 2 });
    assert.ok(r.nodes.some((n) => n.kind === "Workload"));
    assert.ok(r.nodes.some((n) => n.kind === "Pod"));
    assert.ok(r.links.length >= 2);
    assert.ok(r.details.facts.some((f) => f.k === "Supports" && /Checkout/.test(f.v)));
    assert.throws(() => F.neighbours(g, "nope"), /Not found/);
  });
});

describe("fleet graph: insights", () => {
  it("ranks nodes and people that much depends on", () => {
    const s = F.singlePointsOfFailure(g);
    assert.ok(s.some((x) => x.kind === "Node" && x.name === "worker-2"));
    const rahul = s.find((x) => x.name === "rahul");
    assert.ok(rahul && rahul.clusters.length === 2, "the same person is merged across clusters");
    assert.ok(s[0].score >= s[s.length - 1].score);
  });
  it("groups apps by what they share", () => {
    const r = F.appCommunities(g);
    const c = r.communities.find((x) => x.members.some((m) => m.name === "cart"));
    assert.ok(c.members.some((m) => m.name === "frontend"), "frontend and cart share a secret and a service account");
    assert.equal(c.name, "Checkout");
  });
  it("lists the shortest exploitable path per cluster", () => {
    const a = F.shortestAttackPaths(copies);
    assert.equal(a.length, 2);
    assert.equal(a[0].tier, "fix-now");
  });
});

describe("fleet graph: ask", () => {
  it("only runs read-only, bounded queries", () => {
    assert.match(F.extractCypher("```cypher\nMATCH (n:Thing) RETURN n\n```"), /LIMIT 200$/);
    assert.match(F.extractCypher("MATCH (n) RETURN n LIMIT 5000"), /LIMIT 200$/);
    assert.throws(() => F.extractCypher("```cypher\nMATCH (n) DETACH DELETE n\n```"), /not read-only/);
    assert.throws(() => F.extractCypher("CALL db.labels()"), /not read-only/);
    for (const q of F.SAVED) assert.doesNotThrow(() => F.extractCypher(q.cypher), q.id);
  });
  it("turns a question into a query, runs it and answers", async () => {
    const calls = [];
    const llm = async (o) => { calls.push(o); return { text: calls.length === 1 ? "```cypher\nMATCH p=(u:Thing {kind:'User'})-[:LINK]->(b) RETURN p\n```" : "Rahul holds cluster-admin." }; };
    const ran = [];
    const neo = { queryGraph: async (q) => { ran.push(q); return { columns: ["p"], rows: [{ p: "1 hop path" }], nodes: [{ id: "c1|User:rahul" }], links: [] }; } };
    const r = await F.ask("who is admin?", { llm, neo });
    assert.match(ran[0], /LIMIT 200/);
    assert.equal(r.answer, "Rahul holds cluster-admin.");
    assert.match(calls[0].system, /read-only Cypher/);
    await assert.rejects(F.ask("x", { llm, neo: null }), /needs Neo4j/);
  });
  it("turns Neo4j paths into things and links", async () => {
    const node = (id, uid) => ({ elementId: id, labels: ["Thing"], properties: { uid, kind: "Pod", name: uid, cluster: "c1" } });
    const a = node("1", "c1|Pod:a"), b = node("2", "c1|Node:b");
    const rel = { type: "LINK", properties: { rel: "RUNS_ON" }, startNodeElementId: "1", endNodeElementId: "2" };
    const rec = { keys: ["p", "n"], get: (k) => (k === "p" ? { start: a, end: b, segments: [{ start: a, relationship: rel, end: b }] } : 3) };
    const fake = { session: () => ({ executeRead: (fn) => fn({ run: async () => ({ records: [rec] }) }), close: async () => {} }) };
    const st = neo4jStore({ url: "bolt://x", user: "u", password: "p", driverFactory: async () => fake });
    const r = await st.queryGraph("MATCH p=(a)-->(b) RETURN p, 3 AS n");
    assert.equal(r.nodes.length, 2);
    assert.deepEqual(r.links, [{ from: "c1|Pod:a", to: "c1|Node:b", rel: "RUNS_ON" }]);
    assert.deepEqual(r.rows[0], { p: "1 hop path", n: 3 });
  });
});
