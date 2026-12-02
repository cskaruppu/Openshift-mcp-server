import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { simulateFix } from "../../src/services/fix-simulation.js";

const node = (name, memAlloc, memReq, o = {}) => ({ name, ready: true, schedulable: true, taints: [], cpuAlloc: 8000, cpuReq: 2000, memAlloc, memReq, ...o });
const twin = (nodes, pods, extra = {}) => ({ at: "2026-12-02T18:00:00Z", nodes, pods, pdbs: [], quotas: {}, ...extra });
const pod = (name, nodeName, mem = 389) => ({ ns: "mlflow", name, node: nodeName, cpu: 250, mem, labels: { app: "mlflow" }, owner: { kind: "ReplicaSet", name: "mlflow-server-5b8c7d9f4" } });
const sess = (rem) => ({ namespace: "mlflow", target: "mlflow-server", remediation: { risk: "medium", reversible: true, ...rem } });

describe("fix simulation in the Ops Twin", () => {
  it("passes a memory raise that fits, with a low risk", () => {
    const out = simulateFix(twin([node("worker-2", 16384, 12000), node("worker-3", 16384, 4000)], [pod("mlflow-server-5b8c7d9f4-q2wrt", "worker-2")]),
      sess({ action: "increase_memory", beforeMemory: "389Mi", afterMemory: "778Mi" }), { verifiedSimilar: 2 });
    assert.equal(out.verdict, "safe", JSON.stringify(out.checks));
    assert.ok(out.checks.some((c) => /Fits on its node: worker-2/.test(c.text)));
    assert.ok(out.checks.some((c) => /new pod fits on worker-3/.test(c.text)));
    assert.equal(out.risk.level, "low");
  });
  it("fails when the node cannot hold the new limit and nowhere has room to roll", () => {
    const out = simulateFix(twin([node("w1", 2048, 1900)], [pod("mlflow-server-5b8c7d9f4-q2wrt", "w1")]),
      sess({ action: "increase_memory", beforeMemory: "389Mi", afterMemory: "1Gi" }), { tier: 1, prod: true });
    assert.equal(out.verdict, "unsafe");
    assert.ok(out.risk.score >= 67, String(out.risk.score));
    assert.match(out.downtime, /restarts/);
  });
  it("says so when there is nothing to simulate", () => {
    assert.equal(simulateFix(twin([], []), sess({ action: "rollout_restart" })).verdict, "unknown");
    assert.equal(simulateFix(twin([], []), { remediation: {} }).verdict, "unknown");
  });
});
