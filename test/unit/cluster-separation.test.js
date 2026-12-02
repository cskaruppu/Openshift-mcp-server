import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clusterKey, sameCluster, requestedCluster } from "../../src/utils/cluster-id.js";
import * as AR from "../../src/services/auto-remediation.js";

// AI Intelligence keeps every cluster's records on the hub. Each view must show
// only the selected cluster's; the hub's own cluster has several names.
describe("cluster separation", () => {
  it("treats the hub's names as one cluster and keeps the others apart", () => {
    for (const v of [undefined, null, "", "local", "LOCAL", "hub-cluster"]) assert.equal(clusterKey(v), "local");
    assert.equal(sameCluster("hub-cluster", "local"), true);
    assert.equal(sameCluster(undefined, "local"), true);
    assert.equal(sameCluster("Cluster01", "cluster01"), true);
    assert.equal(sameCluster("Cluster01", "local"), false);
    assert.equal(sameCluster("cluster02-gpu", "Cluster01"), false);
    assert.equal(sameCluster("cluster02-gpu", "all"), true);
  });
  it("defaults a request with no ?cluster to the hub's own cluster, never to all", () => {
    assert.equal(requestedCluster(new URL("http://x/api/intelligence/incident-sessions")), "local");
    assert.equal(requestedCluster(new URL("http://x/api/intelligence/incident-sessions?cluster=Cluster01")), "Cluster01");
  });
  describe("auto-remediation figures", () => {
    beforeEach(() => { AR._resetAutoRemediation(); const m = new Map(); AR.configureAutoRemediation({ store: { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) } }); });
    it("counts only the selected cluster's fixes", async () => {
      await AR.recordOutcome({ fixType: "restart", result: "verified", auto: true, cluster: "Cluster01", sessionId: "a" });
      await AR.recordOutcome({ fixType: "restart", result: "verified", auto: true, cluster: "local", sessionId: "b" });
      await AR.recordOutcome({ fixType: "restart", result: "rolled_back", auto: true, cluster: "cluster02-gpu", sessionId: "c" });
      assert.equal((await AR.stats({ cluster: "Cluster01" })).autoFixed, 1);
      assert.equal((await AR.stats({ cluster: "hub-cluster" })).autoFixed, 1);
      assert.equal((await AR.stats({ cluster: "cluster02-gpu" })).rolledBack, 1);
      assert.equal((await AR.stats()).autoTotal, 3);
    });
  });
});
