import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Q from "../../src/services/ai-quality.js";

const ready = (name, labels = {}) => ({ metadata: { name, labels }, status: { conditions: [{ type: "Ready", status: "True" }] } });
const pod = (name, ns, node, phase = "Running", waiting = null) => ({ metadata: { name, namespace: ns, labels: { app: name.split("-")[0] } }, spec: { nodeName: node }, status: { phase, containerStatuses: waiting ? [{ state: { waiting: { reason: waiting } } }] : [{ state: { running: {} } }] } });
const raw = {
  nodes: [ready("master-0", { "node-role.kubernetes.io/master": "" }), ready("worker-1"), ready("worker-2")],
  pods: [pod("frontend-abc12-x", "shop", "worker-1"), pod("cart-abc12-y", "shop", "worker-2"), pod("checkout-abc12-z", "shop", "worker-2", "Running", "CrashLoopBackOff"), pod("api-abc12-q", "pay", "worker-1")],
  deployments: [{ metadata: { name: "frontend", namespace: "shop" }, spec: { replicas: 3, template: { spec: { containers: [{ image: "quay.io/shop/frontend:2.1" }] } } } }],
  clusterversion: { status: { desired: { version: "4.20.25" } } },
  clusteroperators: [{ metadata: { name: "ingress" }, status: { conditions: [{ type: "Degraded", status: "False" }] } }],
};

describe("AI quality: golden questions from the live cluster", () => {
  const qs = Q.generateQuestions(raw);
  const by = Object.fromEntries(qs.map((q) => [q.id, q]));
  it("works out the right answers from cluster data", () => {
    assert.deepEqual(by["nodes-count"].expect, { all: ["3"] });
    assert.deepEqual(by.version.expect, { all: ["4.20.25"] });
    assert.deepEqual(by["ns-running-shop"].expect, { all: ["3"] });
    assert.deepEqual(by["ns-notrunning-shop"].expect, { all: ["checkout-abc12-z"] });
    assert.deepEqual(by["replicas-shop-frontend"].expect, { all: ["3"] });
    assert.deepEqual(by["image-shop-frontend"].expect, { all: ["frontend"] });
    assert.ok(by["why-shop-checkout-abc12-z"].expect.any.includes("CrashLoopBackOff"));
    assert.ok(by["blast-worker-2"]);
    assert.ok(!by["blast-master-0"]);
    assert.ok(by["unknown-pod"]);
  });
  it("scores answers: correct, partial, wrong, numbers stand alone", () => {
    assert.equal(Q.scoreAnswer(by["nodes-count"], "This cluster has **3** nodes.").verdict, "correct");
    assert.equal(Q.scoreAnswer(by["nodes-count"], "It has 13 nodes.").verdict, "wrong");
    assert.equal(Q.scoreAnswer({ expect: { all: ["a1-x", "b2-y"] } }, "a1-x is down").verdict, "partial");
    assert.equal(Q.scoreAnswer(by["unknown-pod"], "I couldn't find a pod called payments-ledger-zz9q1.").verdict, "correct");
    const s = Q.scoreAnswer(by["nodes-count"], "3 nodes\n\n@@GROUNDING|{\"checked\":2,\"verified\":1,\"unverified\":[\"x\"],\"tier\":\"deep\"}@@");
    assert.equal(s.unverified, 1);
    assert.equal(s.tier, "deep");
  });
  it("runs questions and summarises by category", async () => {
    const answers = { "How many nodes does this cluster have?": "3 nodes", "What version of OpenShift is this cluster running?": "4.20.25" };
    const results = await Q.runQuestions(qs.slice(0, 3), async (q) => ({ reply: answers[q] || "no idea", provider: "azure" }));
    const sum = Q.summarize(results);
    assert.equal(sum.total, 3);
    assert.ok(sum.correct >= 2);
    assert.ok(sum.byCategory.find((c) => c.category === "Status and lists"));
  });
});

describe("AI quality: feedback review and history", () => {
  it("turns a 👎 into a reviewed golden question", async () => {
    Q._resetQuality();
    const mem = new Map();
    Q.configureQuality({ store: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, v) } });
    const f = await Q.addFeedback({ question: "How many pods in pay?", answer: "5", reason: "wrong-facts", cluster: "Cluster01" });
    assert.equal(await Q.addFeedback({ question: "How many pods in pay?", cluster: "Cluster01" }), null, "no duplicates");
    await assert.rejects(Q.reviewFeedback(f.id, { action: "accept", expect: "" }), /must contain/);
    await Q.reviewFeedback(f.id, { action: "accept", expect: "1, api-abc12-q" });
    const custom = await Q.customQuestions("Cluster01");
    assert.deepEqual(custom[0].expect, { all: ["1", "api-abc12-q"] });
    await Q.saveRun({ id: "r1", cluster: "Cluster01", at: "2026-12-01T01:00:00Z", summary: { accuracy: 90 }, results: [] });
    assert.equal((await Q.runs()).length, 1);
    assert.ok(mem.get("ai_quality_runs"));
  });
});
