import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ownerOf, recordTrend, capacityPlan, monthlyCost, cleanRates } from "../../src/services/dashboard-extras.js";
import { patchRequests, patchManifest } from "../../src/services/gitops-followup.js";

const GiB = 1073741824, NOW = Date.parse("2026-12-09T12:00:00Z");

describe("dashboard extras", () => {
  it("finds a namespace owner from labels, then annotations", () => {
    assert.equal(ownerOf({ metadata: { labels: { team: "team-shop" } } }), "team-shop");
    assert.equal(ownerOf({ metadata: { annotations: { "openshift.io/requester": "alice" } } }), "alice");
    assert.equal(ownerOf({ metadata: {} }), null);
  });
  it("keeps one value a day and reports the change vs a week ago", () => {
    let st = {};
    for (let d = 10; d >= 0; d--) st = recordTrend(st, "vulnFixNow", 10 - Math.min(d, 3), { now: NOW - d * 86400000 }).store;
    const r = recordTrend(st, "vulnFixNow", 4, { now: NOW });
    assert.equal(r.series.at(-1)[1], 4); assert.equal(r.delta, -3); assert.equal(r.since, "2026-12-02");
    assert.equal(recordTrend({}, "vulnFixNow", null, { now: NOW }).delta, null);
  });
  it("plans capacity: used vs requested vs limits, runway, room if the largest node fails", () => {
    const nodes = [{ name: "a", schedulable: true, allocMemB: 64 * GiB, allocCpu: 16 }, { name: "b", schedulable: true, allocMemB: 64 * GiB, allocCpu: 16 }, { name: "c", schedulable: true, allocMemB: 32 * GiB, allocCpu: 8 }, { name: "m", schedulable: false, allocMemB: 32 * GiB, allocCpu: 8 }];
    const reqByNode = { a: { memB: 40 * GiB, cpu: 6 }, b: { memB: 40 * GiB, cpu: 6 }, c: { memB: 22 * GiB, cpu: 3 }, m: { memB: 20 * GiB, cpu: 4 } };
    const limByNode = { a: { memB: 60 * GiB, cpu: 20 }, b: { memB: 60 * GiB, cpu: 20 }, c: { memB: 20 * GiB, cpu: 8 } };
    const usedByNode = { a: { memB: 30 * GiB, cpu: 3 }, b: { memB: 28 * GiB, cpu: 3 }, c: { memB: 16 * GiB, cpu: 1 } };
    const reqSeries = Array.from({ length: 8 }, (_, i) => [NOW - (7 - i) * 86400000, (95 + i) * GiB]); // +1 GiB/day
    const p = capacityPlan({ nodes, reqByNode, limByNode, usedByNode, reqSeries });
    assert.equal(p.nodes, 3);
    assert.deepEqual([p.memory.usedPct, p.memory.reqPct, p.memory.limPct], [46, 64, 88]);
    assert.equal(p.askedNotUsedGi, 28);
    assert.equal(p.nPlusOnePct, 106, "102 GiB requested on 96 GiB left without a 64 GiB node");
    assert.equal(p.runwayDays, 58); assert.equal(p.growthGiPerDay, 1);
    assert.equal(capacityPlan({ nodes: [] }).available, false);
  });
  it("costs reclaimable resources per month at the configured rates", () => {
    const r = cleanRates({ currency: "₹", cpuCoreHour: "2.5", memGiBHour: 0.4, gpuHour: "", junk: 1 });
    assert.deepEqual(r, { currency: "₹", cpuCoreHour: 2.5, memGiBHour: 0.4, gpuHour: null });
    const c = monthlyCost({ cpuCores: 4, memGi: 18, gpus: 2 }, r);
    assert.equal(c.total, Math.round(4 * 2.5 * 730 + 18 * 0.4 * 730)); assert.equal(c.parts.gpu, null);
    assert.equal(monthlyCost({ cpuCores: 1 }, {}).total, null);
  });
  it("patches the container's requests in a manifest for a right-size pull request", () => {
    const yaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: spark-driver
spec:
  template:
    spec:
      containers:
        - name: driver
          resources:
            limits:
              memory: 8Gi
            requests:
              cpu: "4"
              memory: 8Gi  # sized for the old job
`;
    const out = patchRequests(yaml, "spark-driver", { container: "driver", cpuReq: "1500m", memReq: "3072Mi" });
    assert.match(out, /cpu: "1500m"/); assert.match(out, /memory: 3072Mi  # sized for the old job/);
    assert.match(out, /limits:\n\s+memory: 8Gi/, "limits unchanged");
    assert.equal(patchRequests(yaml, "other", { cpuReq: "1" }), null);
    assert.equal(patchManifest(yaml, { action: "rightsize", cpuReq: "1500m" }, { target: "spark-driver" }).includes('cpu: "1500m"'), true);
  });
});
