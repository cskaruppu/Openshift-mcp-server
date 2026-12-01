import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import * as KG from "../../src/services/knowledge-graph/index.js";
import { graphChatReply } from "../../src/services/knowledge-graph/chat.js";

const md = (name, namespace, extra = {}) => ({ metadata: { name, namespace, ...extra } });
const pod = (name, ns, node, labels, sa = "default", extra = {}) => ({ metadata: { name, namespace: ns, labels, ownerReferences: extra.owner ? [{ kind: "ReplicaSet", name: extra.owner }] : [] }, spec: { nodeName: node, serviceAccountName: sa, containers: [{ name: "c", image: "img:1" }] }, status: { phase: "Running" } });
const API = {
  "/api/v1/nodes": [md("worker-1"), md("worker-2"), md("gpu-1")].map((n) => ({ ...n, status: { conditions: [{ type: "Ready", status: "True" }] } })),
  "/api/v1/namespaces": [md("shop", undefined, { labels: { "tcs.com/business-service": "Checkout", "tcs.com/tier": "1" } }), md("ai")],
  "/apis/apps/v1/replicasets?limit=5000": [{ metadata: { name: "fe-1", namespace: "shop", ownerReferences: [{ kind: "Deployment", name: "frontend" }] } }],
  "/api/v1/pods?limit=5000": [pod("fe-1-a", "shop", "worker-2", { app: "frontend" }, "default", { owner: "fe-1" }), pod("fe-1-b", "shop", "worker-2", { app: "frontend" }, "default", { owner: "fe-1" }),
    pod("pred", "ai", "gpu-1", { "serving.kserve.io/inferenceservice": "llama-31-8b" }), pod("bot", "ai", "worker-1", { app: "support-bot", "tcs.com/uses-model": "llama-31-8b" })],
  "/apis/rbac.authorization.k8s.io/v1/clusterroles": [{ metadata: { name: "cluster-admin" }, rules: [{ verbs: ["*"], resources: ["*"] }] }],
  "/apis/rbac.authorization.k8s.io/v1/clusterrolebindings": [{ metadata: { name: "oncall-admin" }, roleRef: { kind: "ClusterRole", name: "cluster-admin" }, subjects: [{ kind: "Group", name: "ops-oncall" }] }],
  "/apis/user.openshift.io/v1/groups": [{ metadata: { name: "ops-oncall" }, users: ["bob.kumar"] }],
  "/apis/serving.kserve.io/v1beta1/inferenceservices": [{ metadata: { name: "llama-31-8b", namespace: "ai", annotations: { "tcs.com/model": "Llama-3.1-8B" } }, spec: { predictor: {} }, status: { conditions: [{ type: "Ready", status: "True" }] } }],
};
before(() => { KG._resetGraph(); KG.configureGraph({ ocp: { fetch: async (p) => ({ items: API[p] || [] }) }, scans: async () => [] }); });

describe("AI Chat answers from the knowledge graph", () => {
  it("answers a what-if about a node with the business impact", async () => {
    const r = await graphChatReply("What breaks if worker-2 goes down?");
    assert.equal(r.kind, "blast");
    assert.match(r.reply, /Checkout/);
    assert.match(r.reply, /frontend/);
  });
  it("explains why someone has full control, for admins only", async () => {
    const r = await graphChatReply("why does bob.kumar have cluster-admin?", { isAdmin: true });
    assert.equal(r.kind, "access");
    assert.match(r.reply, /ops-oncall/);
    const denied = await graphChatReply("why does bob.kumar have cluster-admin?", { isAdmin: false });
    assert.match(denied.reply, /shown to admins/);
  });
  it("gives the AI bill of materials for a model", async () => {
    const r = await graphChatReply("which apps use llama-31-8b?");
    assert.equal(r.kind, "ai-bom");
    assert.match(r.reply, /support-bot/);
    assert.match(r.reply, /gpu-1/);
  });
  it("leaves other questions to the normal chat", async () => {
    assert.equal(await graphChatReply("why did worker-2 fail?"), null);
    assert.equal(await graphChatReply("list pods in shop"), null);
    assert.equal(await graphChatReply("what breaks if node-that-does-not-exist goes down?"), null);
  });
});
