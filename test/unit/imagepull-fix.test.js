import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { changedBy, recentBadRollout } from "../../src/services/incident-orchestrator.js";
import { AUTO_REMEDIABLE_RULES } from "../../src/services/incident-detector.js";

describe("image pull: a rollback fix and who changed it", () => {
  it("image-pull problems get a prepared fix", () => { assert.ok(AUTO_REMEDIABLE_RULES.has("imagePull")); });
  it("names the tool that changed the deployment, near the new revision", () => {
    const at = Date.parse("2026-12-13T17:35:00Z");
    const dep = { metadata: { managedFields: [
      { manager: "kube-controller-manager", operation: "Update", time: "2026-12-13T17:35:05Z" },
      { manager: "kubectl-set", operation: "Update", time: "2026-12-13T17:35:01Z" },
      { manager: "oc", operation: "Update", time: "2026-12-10T09:00:00Z" },
      { manager: "kubelet", operation: "Update", time: "2026-12-13T17:35:02Z", subresource: "status" },
    ] } };
    assert.equal(changedBy(dep, at), "kubectl-set");
    assert.equal(changedBy(dep, Date.parse("2026-12-01T00:00:00Z")), null, "nothing near that time");
  });
  it("a failing new revision with an earlier one to go back to is a rollback", async () => {
    const now = Date.parse("2026-12-13T17:40:00Z");
    const dep = { metadata: { name: "redis-cart", annotations: { "deployment.kubernetes.io/revision": "2" } }, spec: { replicas: 1 } };
    const rs = (rev, ready, created) => ({ metadata: { annotations: { "deployment.kubernetes.io/revision": String(rev) }, ownerReferences: [{ kind: "Deployment", name: "redis-cart" }], creationTimestamp: created }, spec: { replicas: 1 }, status: { readyReplicas: ready } });
    const get = async () => ({ items: [rs(1, 1, "2026-12-13T10:00:00Z"), rs(2, 0, "2026-12-13T17:35:00Z")] });
    assert.deepEqual(await recentBadRollout("online-boutique", dep, { now, get }), { current: 2, previous: 1, ageMin: 5 });
  });
});
