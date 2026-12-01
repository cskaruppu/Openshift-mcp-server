import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGraph } from "../../src/services/knowledge-graph/builder.js";
import { Graph, diff } from "../../src/services/knowledge-graph/graph.js";
import * as A from "../../src/services/knowledge-graph/analyses.js";
import { isReadOnlyCypher, neo4jStore, memoryStore } from "../../src/services/knowledge-graph/stores.js";
import * as KG from "../../src/services/knowledge-graph/index.js";

const md = (name, namespace, extra = {}) => ({ metadata: { name, namespace, ...extra } });
const pod = (name, ns, node, { owner, labels = {}, sa = "default", secrets = [], pvc, image = "quay.io/shop/app:1" } = {}) => ({
  metadata: { name, namespace: ns, labels, ownerReferences: owner ? [{ kind: "ReplicaSet", name: owner }] : [] },
  spec: { nodeName: node, serviceAccountName: sa, containers: [{ name: "c", image, env: secrets.map((s) => ({ name: "X", valueFrom: { secretKeyRef: { name: s, key: "k" } } })) }],
    volumes: pvc ? [{ name: "d", persistentVolumeClaim: { claimName: pvc } }] : [] },
  status: { phase: "Running" },
});
const rs = (name, ns, dep) => ({ metadata: { name, namespace: ns, ownerReferences: [{ kind: "Deployment", name: dep }] } });
const svc = (name, ns, selector, type) => ({ metadata: { name, namespace: ns }, spec: { selector, type } });

function sample() {
  return {
    nodes: [md("worker-1"), md("worker-2"), md("gpu-node-1")].map((n) => ({ ...n, status: { conditions: [{ type: "Ready", status: "True" }], capacity: n.metadata.name.startsWith("gpu") ? { "nvidia.com/gpu": "2" } : {} } })),
    namespaces: [
      md("shop", undefined, { labels: { "tcs.com/business-service": "Checkout journey", "tcs.com/tier": "1" } }),
      md("payments", undefined, { labels: { "tcs.com/data-class": "pci", "tcs.com/business-service": "Card payments", "tcs.com/tier": "1" } }),
      md("ci"), md("ai"),
    ],
    replicasets: [rs("frontend-abc12", "shop", "frontend"), rs("checkout-def34", "shop", "checkout"), rs("payapi-gh567", "payments", "payments-api"), rs("bot-xy987", "ai", "support-bot")],
    pods: [
      pod("frontend-abc12-1", "shop", "worker-2", { owner: "frontend-abc12", labels: { app: "frontend", "app.kubernetes.io/part-of": "online-boutique" }, sa: "frontend-sa", secrets: ["payments-db-creds"] }),
      pod("frontend-abc12-2", "shop", "worker-1", { owner: "frontend-abc12", labels: { app: "frontend", "app.kubernetes.io/part-of": "online-boutique" }, sa: "frontend-sa" }),
      pod("checkout-def34-1", "shop", "worker-2", { owner: "checkout-def34", labels: { app: "checkout", "app.kubernetes.io/part-of": "online-boutique" } }),
      pod("checkout-def34-2", "shop", "worker-2", { owner: "checkout-def34", labels: { app: "checkout", "app.kubernetes.io/part-of": "online-boutique" } }),
      pod("cart-redis-0", "shop", "worker-2", { labels: { app: "cart", "app.kubernetes.io/part-of": "online-boutique" }, pvc: "cart-data" }),
      pod("payapi-gh567-1", "payments", "worker-1", { owner: "payapi-gh567", labels: { app: "payapi" } }),
      pod("llama-pred-1", "ai", "gpu-node-1", { labels: { "serving.kserve.io/inferenceservice": "llama-31-8b" } }),
      pod("bot-xy987-1", "ai", "worker-1", { owner: "bot-xy987", labels: { app: "support-bot", "tcs.com/uses-model": "llama-31-8b" } }),
    ],
    services: [svc("frontend", "shop", { app: "frontend" }), svc("checkoutservice", "shop", { app: "checkout" }), svc("cart-redis", "shop", { app: "cart" }), svc("payments", "payments", { app: "payapi" })],
    routes: [{ metadata: { name: "shop", namespace: "shop" }, spec: { host: "shop.apps.example", to: { kind: "Service", name: "frontend" } } }],
    pvcs: [{ metadata: { name: "cart-data", namespace: "shop" }, spec: { volumeName: "pv-1", accessModes: ["ReadWriteOnce"] } }],
    pvs: [{ metadata: { name: "pv-1" }, spec: { local: { path: "/mnt" }, nodeAffinity: { required: { nodeSelectorTerms: [{ matchExpressions: [{ key: "kubernetes.io/hostname", operator: "In", values: ["worker-2"] }] }] } } } }],
    clusterroles: [
      { metadata: { name: "cluster-admin" }, rules: [{ verbs: ["*"], resources: ["*"], apiGroups: ["*"] }] },
      { metadata: { name: "edit" }, rules: [{ verbs: ["create", "get", "list"], resources: ["pods", "deployments"], apiGroups: [""] }] },
      { metadata: { name: "secret-reader" }, rules: [{ verbs: ["get", "list"], resources: ["secrets"], apiGroups: [""] }] },
    ],
    clusterrolebindings: [
      { metadata: { name: "oncall-admin" }, roleRef: { kind: "ClusterRole", name: "cluster-admin" }, subjects: [{ kind: "Group", name: "ops-oncall" }] },
      { metadata: { name: "ci-deployer-admin" }, roleRef: { kind: "ClusterRole", name: "cluster-admin" }, subjects: [{ kind: "ServiceAccount", name: "ci-deployer", namespace: "ci" }] },
    ],
    rolebindings: [
      { metadata: { name: "bob-edit", namespace: "ci" }, roleRef: { kind: "ClusterRole", name: "edit" }, subjects: [{ kind: "User", name: "bob" }] },
      { metadata: { name: "alice-edit", namespace: "ci" }, roleRef: { kind: "ClusterRole", name: "edit" }, subjects: [{ kind: "User", name: "alice" }] },
      { metadata: { name: "frontend-secrets", namespace: "payments" }, roleRef: { kind: "ClusterRole", name: "secret-reader" }, subjects: [{ kind: "ServiceAccount", name: "frontend-sa", namespace: "shop" }] },
    ],
    serviceaccounts: [],
    groups: [{ metadata: { name: "ops-oncall" }, users: ["bob", "carol"] }],
    isvcs: [{ metadata: { name: "llama-31-8b", namespace: "ai", annotations: { "tcs.com/model": "Llama-3.1-8B", "tcs.com/licence": "Llama 3.1 Community", "tcs.com/data-sources": "support-kb@care-team,policies-docs" } }, spec: { predictor: { model: { modelFormat: { name: "vLLM" } } } }, status: { conditions: [{ type: "Ready", status: "True" }] } }],
    scans: [{ image: "quay.io/shop/app:1", vulnerabilities: [{ id: "CVE-2026-1142", severity: "CRITICAL", cvss: 9.8, package: "openssl" }, { id: "CVE-2026-0001", severity: "low" }] }],
  };
}

describe("knowledge graph: build", () => {
  it("links pods to nodes, workloads, apps and business services", () => {
    const g = buildGraph(sample(), { cluster: "c1" });
    assert.ok(g.get("Workload:shop/frontend"));
    assert.equal(g.out("Workload:shop/frontend", "PART_OF")[0].to, "App:shop/online-boutique");
    assert.equal(g.out("App:shop/online-boutique", "SUPPORTS")[0].to, "BusinessService:Checkout journey");
    assert.equal(g.in("Pod:shop/checkout-def34-1", "SELECTS")[0].from, "Service:shop/checkoutservice");
    assert.ok(g.out("Image:quay.io/shop/app:1", "HAS_CVE").length === 1, "low severity CVEs are left out");
    assert.equal(g.get("PV:pv-1").props.pinnedNode, "worker-2");
  });
  it("survives a JSON round trip and reports differences", () => {
    const g = buildGraph(sample(), { cluster: "c1" });
    const back = Graph.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
    assert.equal(back.nodes.size, g.nodes.size);
    assert.equal(back.edges.length, g.edges.length);
    const s2 = sample(); s2.pods = s2.pods.filter((p) => p.metadata.name !== "cart-redis-0");
    const d = diff(g, buildGraph(s2, { cluster: "c1" }));
    assert.ok(d.removed.some((n) => n.id === "Pod:shop/cart-redis-0"));
  });
});

describe("knowledge graph: real API quirks", () => {
  it("builds when aggregated ClusterRoles have rules: null and lists hold nulls", () => {
    const s = sample();
    s.clusterroles.push({ metadata: { name: "admin" }, aggregationRule: { clusterRoleSelectors: [] }, rules: null });
    s.clusterrolebindings.push({ metadata: { name: "empty" }, roleRef: { kind: "ClusterRole", name: "admin" }, subjects: null });
    s.groups.push({ metadata: { name: "nobody" }, users: null });
    s.scans.push({ image: "x", vulnerabilities: null });
    s.networkpolicies = null;
    s.pods.push(null);
    const g = buildGraph(s, { cluster: "c1" });
    assert.deepEqual(g.get("Role:admin").props.rules, []);
    assert.equal(A.accessPaths(g, { user: "bob" }).direct, 1);
  });
});

describe("knowledge graph: access paths", () => {
  const g = buildGraph(sample(), { cluster: "c1" });
  it("finds the direct path through a group and the hidden path through a pod", () => {
    const r = A.accessPaths(g, { user: "bob" });
    assert.equal(r.direct, 1);
    assert.equal(r.hidden, 1, "a grant that already gives full control is not also counted as an indirect route");
    const hidden = r.paths.find((p) => p.kind === "hidden");
    assert.ok(hidden.steps.some((s) => s.name === "ci-deployer"));
    assert.ok(r.paths[0].steps.some((s) => s.name === "ops-oncall"));
  });
  it("lists people who reach admin only through a service account", () => {
    const h = A.hiddenAdmins(g);
    assert.deepEqual(h.map((x) => x.user), ["alice"]);
  });
  it("answers who can do something", () => {
    const w = A.whoCan(g, { verb: "get", resource: "secrets", namespace: "payments" });
    assert.ok(w.some((s) => s.name === "frontend-sa"));
    assert.ok(w.some((s) => s.name === "ops-oncall" && s.members.includes("carol")));
  });
});

describe("knowledge graph: blast radius", () => {
  const g = buildGraph(sample(), { cluster: "c1" });
  it("follows a node failure to the business service", () => {
    const r = A.blastRadius(g, { node: "worker-2" });
    const byName = Object.fromEntries(r.columns.pods.map((p) => [p.name, p]));
    assert.equal(byName["cart-redis-0"].state, "down");
    assert.equal(byName.checkout.state, "brief");
    assert.equal(byName.frontend.state, "degraded");
    assert.equal(r.columns.business[0].name, "Checkout journey");
    assert.equal(r.columns.business[0].state, "down");
    assert.ok(r.suggestions.some((s) => s.fix === "spread" && /checkout/.test(s.title)));
    assert.ok(r.suggestions.some((s) => s.level === "crit" && /cart-redis/.test(s.title)));
    assert.equal(r.kpis.tier1Affected, 1);
  });
  it("rejects an unknown node", () => {
    assert.throws(() => A.blastRadius(g, { node: "nope" }), /No node/);
  });
});

describe("knowledge graph: attack paths", () => {
  it("ranks an exposed workload that reaches PCI data first", () => {
    const g = buildGraph(sample(), { cluster: "c1" });
    const r = A.attackPaths(g);
    const top = r.findings[0];
    assert.equal(top.workload, "frontend");
    assert.equal(top.tier, "fix-now");
    assert.deepEqual(top.dataTargets, ["payments"]);
    const checkout = r.findings.find((f) => f.workload === "checkout");
    assert.equal(checkout.tier, "planned");
    assert.equal(r.kpis.crownJewels, 1);
  });
});

describe("knowledge graph: AI bill of materials", () => {
  it("connects a model to its GPU node, the apps that call it and its evidence", () => {
    const g = buildGraph(sample(), { cluster: "c1" });
    const r = A.aiBom(g, { model: "llama-31-8b" });
    assert.equal(r.models[0].model, "Llama-3.1-8B");
    assert.deepEqual(r.models[0].nodes, ["gpu-node-1"]);
    assert.equal(r.models[0].apps[0].name, "support-bot");
    assert.equal(r.checklist.find((c) => c.id === "rag").ok, "gap");
    assert.deepEqual(r.spof.map((s) => s.node), ["gpu-node-1"]);
  });
});

describe("knowledge graph: move groups", () => {
  it("groups VMs by traffic and flags a VM shared by two groups", () => {
    const flows = [
      ["lb", "web1", 9e9], ["lb", "web2", 9e9], ["web1", "cache", 5e9], ["web2", "cache", 5e9],
      ["web1", "order1", 2e6], ["order1", "mq", 8e9], ["order2", "mq", 8e9], ["order1", "db", 8e9], ["order2", "db", 8e9],
      ["etl", "db", 4e9], ["etl", "dwh", 6e9], ["rpt", "dwh", 6e9], ["rpt", "lic.corp", 5e6],
    ].map(([src, dst, bytes]) => ({ src, dst, bytes }));
    const vms = ["lb", "web1", "web2", "cache", "order1", "order2", "mq", "db", "etl", "dwh", "rpt"].map((name) => ({ name, diskGB: 200 }));
    const r = A.moveGroups({ flows, vms });
    assert.equal(r.groups.length, 3);
    const groupOf = (vm) => r.groups.find((gr) => gr.members.includes(vm));
    assert.equal(groupOf("web1"), groupOf("lb"));
    assert.equal(groupOf("order1"), groupOf("db"));
    assert.equal(groupOf("rpt"), groupOf("dwh"));
    assert.ok(r.blockers.some((b) => b.vm === "etl" || b.vm === "db"));
    assert.deepEqual(r.external.map((e) => e.host), ["lic.corp"]);
  });
});

describe("knowledge graph: stores and switch", () => {
  it("allows only read-only Cypher", () => {
    assert.ok(isReadOnlyCypher("MATCH (n:Thing {kind:'Pod'}) RETURN n LIMIT 5"));
    assert.ok(!isReadOnlyCypher("MATCH (n) DETACH DELETE n"));
    assert.ok(!isReadOnlyCypher("MATCH (n) SET n.x = 1 RETURN n"));
    assert.ok(!isReadOnlyCypher("CALL apoc.periodic.iterate('x','y',{})"));
    assert.ok(isReadOnlyCypher("MATCH (n) WHERE n.name = 'DELETE me' RETURN n"));
  });
  it("replaces a cluster's part in Neo4j on each sync", async () => {
    const calls = [];
    const tx = { run: async (q, p) => { calls.push({ q, p }); return { records: [] }; } };
    const fake = { session: () => ({ executeWrite: (fn) => fn(tx), close: async () => {} }) };
    const st = neo4jStore({ url: "bolt://x", user: "u", password: "p", driverFactory: async () => fake });
    const g = buildGraph(sample(), { cluster: "c1" });
    await st.put("c1", g.toJSON());
    assert.match(calls[0].q, /DETACH DELETE/);
    assert.equal(calls[0].p.c, "c1");
    assert.ok(calls.some((c) => /CREATE \(n:Thing/.test(c.q)));
    assert.ok(calls.some((c) => /\[:LINK/.test(c.q)));
  });
  it("is turned off with KNOWLEDGE_GRAPH=off", async () => {
    assert.equal(KG.enabled({ KNOWLEDGE_GRAPH: "off" }), false);
    assert.equal(KG.enabled({}), true);
  });
  it("keeps a stale copy when a cluster cannot be reached", async () => {
    KG._resetGraph();
    KG.stores({ env: {} });
    let up = true;
    const fetchGraph = async () => { if (!up) throw new Error("timeout"); return buildGraph(sample(), { cluster: "c1" }).toJSON(); };
    await KG.syncFleet([{ name: "c1" }], fetchGraph);
    up = false;
    await KG.syncFleet([{ name: "c1" }], fetchGraph);
    const s = await KG.fleetStatus();
    assert.equal(s.clusters[0].stale, true);
    assert.ok(s.clusters[0].things > 0);
    assert.equal(s.primary, "memory");
    const m = memoryStore(); await m.put("x", { a: 1 }); assert.deepEqual(await m.get("x"), { a: 1 });
  });
  it("builds from a cluster API through the agent", async () => {
    KG._resetGraph();
    const data = sample();
    const map = { "/api/v1/nodes": data.nodes, "/api/v1/pods?limit=5000": data.pods, "/api/v1/namespaces": data.namespaces, "/apis/apps/v1/replicasets?limit=5000": data.replicasets, "/api/v1/services": data.services };
    KG.configureGraph({ ocp: { fetch: async (p) => (map[p] ? { items: map[p] } : { items: [] }) }, scans: async () => data.scans });
    const r = await KG.ask("local", "blast", { node: "worker-2" });
    assert.ok(r.columns.pods.length >= 3);
  });
});
