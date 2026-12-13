import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "../../src/services/knowledge-graph/builder.js";
import { dependsOn } from "../../src/services/knowledge-graph/analyses.js";
import { impactKnowledge, tablesOf } from "../../src/services/dep-knowledge.js";
import { parseDocument } from "../../src/services/sop-library.js";

const NS = "online-boutique";
const pod = (name, app, env = [], o = {}) => ({ metadata: { namespace: NS, name: `${app}-abc12-${name}`, labels: { app }, ownerReferences: [{ kind: "ReplicaSet", name: `${app}-abc12` }] },
  spec: { nodeName: "w1", containers: [{ name: "server", image: `${app}:v1`, env }] },
  status: { phase: "Running", containerStatuses: [{ ready: o.ready ?? true, restartCount: o.restarts || 0, ...(o.waiting ? { state: { waiting: { reason: o.waiting } } } : {}) }],
    conditions: o.ready === false ? [{ type: "Ready", status: "False", lastTransitionTime: o.since }] : [] } });
const svc = (name) => ({ metadata: { namespace: NS, name }, spec: { selector: { app: name } } });
const boutique = ({ redisReady = false, cartReady = true } = {}) => ({
  namespaces: [{ metadata: { name: NS } }],
  pods: [
    pod("f1", "frontend", [{ name: "CART_SERVICE_ADDR", value: "cartservice:7070" }, { name: "CHECKOUT_SERVICE_ADDR", value: "checkoutservice:5050" }, { name: "PRODUCT_CATALOG_SERVICE_ADDR", value: "productcatalogservice:3550" }]),
    pod("c1", "checkoutservice", [{ name: "CART_SERVICE_ADDR", value: "cartservice:7070" }, { name: "PAYMENT_SERVICE_ADDR", value: "paymentservice:50051" }]),
    pod("k1", "cartservice", [{ name: "REDIS_ADDR", value: "redis-cart:6379" }], cartReady ? {} : { ready: false, waiting: "CrashLoopBackOff", since: "2026-12-13T11:04:00Z" }),
    pod("r1", "redis-cart", [], redisReady ? {} : { ready: false, waiting: "ImagePullBackOff", since: "2026-12-13T11:02:00Z" }),
    pod("p1", "productcatalogservice"), pod("y1", "paymentservice"),
  ],
  services: ["frontend", "checkoutservice", "cartservice", "redis-cart", "productcatalogservice", "paymentservice"].map(svc),
  routes: [{ metadata: { namespace: NS, name: "frontend" }, spec: { host: "shop.apps", to: { name: "frontend" } } }],
});

const ROOT = fileURLToPath(new URL("../../docs/ops-knowledge-templates/samples/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".md") && f !== "README.md" ? [join(d, f)] : []));
const docs = walk(ROOT).map((f) => parseDocument({ name: f.split("/").pop(), text: readFileSync(f, "utf8"), source: "git" }));

describe("application impact chain", () => {
  it("redis-cart down: it is the root; cartservice is direct, checkout and frontend 2 hops; customers feel it", () => {
    const im = dependsOn(buildGraph(boutique()), { ns: NS, name: "redis-cart" }).impact;
    assert.equal(im.root, "redis-cart"); assert.equal(im.rootIsFocus, true);
    assert.deepEqual(im.levels.map((l) => l.nodes), [["redis-cart"], ["cartservice"], ["checkoutservice", "frontend"]]);
    assert.equal(im.customers, true);
    assert.deepEqual(im.unaffected, ["paymentservice", "productcatalogservice"]);
    const link = im.path.find((l) => l.from === "cartservice" && l.to === "redis-cart");
    assert.deepEqual([link.key, link.value], ["REDIS_ADDR", "redis-cart:6379"]);
    assert.equal(im.services.find((s) => s.name === "redis-cart").waiting, "ImagePullBackOff");
  });
  it("incident on cartservice: walks down and names redis-cart, which failed first, as the likely root", () => {
    const im = dependsOn(buildGraph(boutique({ cartReady: false })), { ns: NS, name: "cartservice" }).impact;
    assert.equal(im.root, "redis-cart"); assert.equal(im.rootIsFocus, false); assert.equal(im.focusDepth, 1);
    assert.ok(im.affected.includes("cartservice"));
    assert.ok(im.rootSince < im.focusSince);
  });
  it("healthy dependency below: not the cause", () => {
    const im = dependsOn(buildGraph(boutique({ redisReady: true, cartReady: false })), { ns: NS, name: "cartservice" }).impact;
    assert.equal(im.root, "cartservice"); assert.deepEqual(im.healthyBelow, ["redis-cart"]);
  });
  it("credentials in a configured URL are not shown", () => {
    const raw = boutique(); raw.pods[2].spec.containers[0].env = [{ name: "REDIS_ADDR", value: "redis://user:secret@redis-cart:6379" }];
    const link = dependsOn(buildGraph(raw), { ns: NS, name: "redis-cart" }).impact.path.find((l) => l.to === "redis-cart");
    assert.doesNotMatch(link.value, /secret/);
  });
});

describe("what the SOP library says about each link", () => {
  it("reads markdown tables", () => {
    assert.deepEqual(tablesOf("| A | B |\n|---|---|\n| `x` | y |"), [{ header: ["A", "B"], rows: [["x", "y"]] }]);
  });
  it("explains links and services from the Online Boutique cards and ARCH-APP-003", () => {
    const im = dependsOn(buildGraph(boutique()), { ns: NS, name: "redis-cart" }).impact;
    const k = impactKnowledge(im, docs, NS);
    assert.equal(k.arch.id, "ARCH-APP-003");
    assert.match(k.links["cartservice>redis-cart"].usedFor, /holds shoppers. carts/);
    assert.match(k.links["cartservice>redis-cart"].ifBreaks, /carts cannot be read or saved/);
    assert.ok(k.links["cartservice>redis-cart"].docs.includes("ob-cartservice"));
    assert.match(k.nodes["redis-cart"].usersSee, /carts lost/);
    // the shop app's redis-cart card is for namespace shop: never used here
    assert.notEqual(k.nodes["redis-cart"].card?.id, "redis-cart");
  });
});
