import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { workloadOf, problemClass, problemKey, mergeProblems } from "../../console/src/utils/alertDedupe.js";
import { workloadOf as serverWorkloadOf } from "../../src/utils/workload-name.js";
import { expireUnseen } from "../../src/services/proactive-agent.js";

const it2 = (o) => ({ sevBucket: "warning", count: 1, ...o });

describe("Alerts & AI insights: one row per problem", () => {
  it("finds the workload behind a pod name (same rule on server and console)", () => {
    for (const [pod, wl] of [["checkout-7f4d9c8b6-x2k9p", "checkout"], ["mysql-0", "mysql"], ["node-exporter-x7k2p", "node-exporter"], ["mlflow-server-5b8c7d9f4-q2wrt", "mlflow-server"], ["standalone", "standalone"]]) {
      assert.equal(workloadOf(pod), wl, pod);
      assert.equal(serverWorkloadOf(pod), wl, pod);
    }
  });
  it("recognises the same problem under different names", () => {
    assert.equal(problemClass({ title: "Pod cart-1 is in CrashLoopBackOff" }), "crash");
    assert.equal(problemClass({ name: "KubePodCrashLooping" }), "crash");
    assert.equal(problemClass({ name: "BackOff", summary: "Back-off restarting failed container" }), "crash");
    assert.equal(problemClass({ name: "BackOff", summary: "Back-off pulling image \"x:latest\"" }), "image");
    assert.equal(problemClass({ name: "OOMKilling" }), "oom");
    assert.equal(problemClass({ name: "FailedScheduling" }), "pending");
  });
  it("merges an insight, an Alertmanager alert and events for one crashing workload", () => {
    const rows = mergeProblems([
      it2({ kind: "insight", source: "proactive", title: "Pod checkout-7f4d9c8b6-x2k9p is in CrashLoopBackOff", namespace: "shop", resource: "pod/checkout-7f4d9c8b6-x2k9p", sevBucket: "critical", timestamp: "2026-12-02T10:00:00Z" }),
      it2({ kind: "insight", source: "proactive", title: "Pod checkout-7f4d9c8b6-w2b7c is in CrashLoopBackOff", namespace: "shop", resource: "pod/checkout-7f4d9c8b6-w2b7c", sevBucket: "critical" }),
      it2({ kind: "alert", source: "alertmanager", name: "KubePodCrashLooping", title: "KubePodCrashLooping", namespace: "shop", resource: "pod/checkout-7f4d9c8b6-x2k9p" }),
      it2({ kind: "alert", source: "events", name: "BackOff", title: "BackOff", message: "Back-off restarting failed container", namespace: "shop", resource: "pod/checkout-7f4d9c8b6-x2k9p", sevBucket: "critical", count: 14, timestamp: "2026-12-02T10:05:00Z" }),
      it2({ kind: "alert", source: "events", name: "Unhealthy", title: "Unhealthy", message: "Readiness probe failed", namespace: "shop", resource: "pod/checkout-7f4d9c8b6-x2k9p" }),
      it2({ kind: "alert", source: "events", name: "OOMKilling", title: "OOMKilling", namespace: "shop", resource: "pod/cart-6c5b4d7f2-zzzzz" }),
      it2({ kind: "alert", source: "events", name: "BackOff", title: "BackOff", message: "Back-off restarting failed container", namespace: "billing", resource: "pod/checkout-7f4d9c8b6-x2k9p" }),
    ]);
    assert.equal(rows.length, 3, rows.map((r) => r.key).join("\n"));
    const shop = rows.find((r) => r.key === "shop|wl/checkout|crash");
    assert.equal(shop.kind, "insight", "the AI insight row is kept (it carries the analysis)");
    assert.equal(shop.merged, 5);
    assert.deepEqual(shop.sources.sort(), ["alertmanager", "events", "proactive"]);
    assert.equal(shop.pods.length, 2);
    assert.equal(shop.count, 18);
    assert.equal(shop.timestamp, "2026-12-02T10:05:00Z");
    assert.ok(rows.find((r) => r.key === "shop|wl/cart|oom"), "a different problem stays separate");
    assert.ok(rows.find((r) => r.key.startsWith("billing|")), "another namespace stays separate");
  });
  it("keys nodes and other objects by their own name", () => {
    assert.equal(problemKey({ resource: "node/worker-2", title: "Node worker-2 is NotReady" }), "|node/worker-2|node");
  });
});

describe("AI monitor insights", () => {
  it("drops per-scan insights not seen for 3 scans, keeps the rest", () => {
    const now = Date.now();
    const list = [
      { type: "CrashLoopBackOff", lastSeen: now - 10 * 60_000 },
      { type: "CrashLoopBackOff", lastSeen: now - 30_000 },
      { type: "ImageVulnerability", lastSeen: now - 10 * 60_000 },
    ];
    assert.equal(expireUnseen(now, list), 1);
    assert.deepEqual(list.map((i) => i.type), ["CrashLoopBackOff", "ImageVulnerability"]);
  });
});
