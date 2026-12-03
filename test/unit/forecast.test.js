import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fitLine, hoursTo, confidenceOf, windowOf, fmtEta, isSoon, collect, correlate, summarize, accuracy, ifNothing } from "../../src/services/forecast.js";
import { performance } from "../../src/services/performance.js";

const NOW = Date.parse("2026-12-03T15:00:00Z");
const H = 3600_000, MiB = 1048576;

describe("forecast: trend maths", () => {
  it("fits a line and finds when it reaches the limit", () => {
    const pts = Array.from({ length: 13 }, (_, i) => [NOW - (12 - i) * 1800_000, (300 + i * 5) * MiB]); // +10 Mi/h
    const f = fitLine(pts);
    assert.ok(f.r2 > 0.99);
    const h = hoursTo(f, 389 * MiB, NOW);
    assert.ok(Math.abs(h - 2.9) < 0.15, `hours ${h}`);
    assert.equal(hoursTo(fitLine(pts.map(([t, v], i) => [t, v - i * 20 * MiB])), 389 * MiB, NOW), null); // falling
    assert.equal(fitLine([[1, 1], [2, 2]]), null);
  });
  it("confidence rises with fit, data and agreeing signals; windows and labels", () => {
    const a = confidenceOf({ r2: 0.9, samples: 72 }), b = confidenceOf({ r2: 0.9, samples: 72, signals: [{ weight: 15 }, { weight: 10 }] });
    assert.ok(b > a && b <= 97);
    assert.equal(windowOf(0.5), "hour"); assert.equal(windowOf(3), "h6"); assert.equal(windowOf(9), "h24"); assert.equal(windowOf(40), "later"); assert.equal(windowOf(null), "later");
    assert.equal(fmtEta(3.67), "3 h 40 m"); assert.equal(fmtEta(0.4), "25 m"); assert.equal(fmtEta(72), "3 days");
    assert.ok(isSoon({ hours: 3, confidence: 80, signals: [{}, {}] }));
    assert.ok(!isSoon({ hours: 3, confidence: 80, signals: [{}] }), "needs 2 signals");
    assert.ok(!isSoon({ hours: 30, confidence: 90, signals: [{}, {}] }), "beyond 24 h");
  });
});

describe("forecast: collect from Prometheus and the API", () => {
  const series = Array.from({ length: 72 }, (_, i) => [Math.floor((NOW - (71 - i) * 300_000) / 1000), String((280 + i * 1) * MiB)]); // +12 Mi/h
  const query = async (e) => {
    if (e.includes("container_memory_working_set_bytes") && e.includes("> 0.6")) return [{ metric: { namespace: "mlflow", pod: "mlflow-server-7d9c8b6f5d-x2kqp", container: "server" }, value: [0, "0.9"] }, { metric: { namespace: "openshift-monitoring", pod: "prometheus-k8s-0", container: "prometheus" }, value: [0, "0.95"] }];
    if (e.startsWith("max(kube_pod_container_resource_limits")) return [{ metric: {}, value: [0, String(389 * MiB)] }];
    if (e.includes("restarts_total[1h])) >= 2")) return [{ metric: { namespace: "batch", pod: "export-5f6d7c8b9d-w7kqz" }, value: [0, "6"] }];
    if (e.includes("offset 1h")) return [{ metric: { namespace: "batch", pod: "export-5f6d7c8b9d-w7kqz" }, value: [0, "1"] }];
    return [];
  };
  const range = async (e) => (e.includes("container_memory_working_set_bytes") ? [{ values: series }] : []);
  const get = async (p) => {
    if (p.includes("/replicasets")) return { items: [{ metadata: { creationTimestamp: new Date(NOW - 20 * 60000).toISOString(), ownerReferences: [{ name: "export" }], annotations: { "deployment.kubernetes.io/revision": "4" } }, spec: { template: { spec: { containers: [{ image: "quay.io/tcs/export:2.1" }] } } } }] };
    if (p.includes("/secrets")) throw new Error("forbidden");
    return { items: [] };
  };
  it("predicts out of memory and restarts, skips platform namespaces, notes the recent change", async () => {
    const r = await collect({ query, range, get, now: NOW });
    const mem = r.predictions.find((p) => p.kind === "memory");
    assert.equal(mem.workload, "mlflow-server"); assert.equal(mem.container, "server"); assert.equal(mem.limit, 389);
    assert.ok(mem.hours > 3 && mem.hours < 3.4, `hours ${mem.hours}`);
    assert.equal(mem.detect.rule, "oomKilled");
    assert.ok(!r.predictions.some((p) => p.namespace === "openshift-monitoring"));
    const rs = r.predictions.find((p) => p.kind === "restarts");
    assert.equal(rs.workload, "export");
    assert.ok(rs.signals.some((s) => s.key === "change"), "recent rollout correlated");
    assert.ok(r.errors.some((e) => e.startsWith("certificates")), "missing permission reported, not fatal");
  });
  it("correlates with past incidents, the Argo CD reset and callers", async () => {
    const r = await collect({ query, range, get, now: NOW });
    const sessions = [
      { id: "s1", namespace: "mlflow", target: "mlflow-server", signal: "OOMKilled", signature: "oomKilled:mlflow:mlflow-server", incidentNumber: "INC1", detectedAt: new Date(NOW - 3 * 86400000).toISOString(), resolvedAt: new Date(NOW - 3 * 86400000 + 40 * 60000).toISOString() },
      { id: "s2", namespace: "mlflow", target: "mlflow-server", signal: "OOMKilled", signature: "oomKilled:mlflow:mlflow-server", incidentNumber: "INC2", detectedAt: new Date(NOW - 9 * 86400000).toISOString() },
    ];
    const memId = r.predictions.find((p) => p.kind === "memory").id;
    const preds = correlate(r.predictions, { sessions, depends: { [memId]: { callers: [{ name: "trainer" }, { name: "pipeline" }] } }, resetOf: () => "Argo CD set the limit back to 389 Mi", now: NOW });
    const mem = preds.find((p) => p.kind === "memory");
    assert.deepEqual(mem.signals.map((s) => s.key), ["trend", "history", "gitops", "graph"]);
    assert.ok(mem.confidence >= 85, `confidence ${mem.confidence}`);
    assert.equal(mem.pastIncidents.length, 2);
    assert.match(ifNothing(mem), /OOMKilled.*2 services.*trainer/);
    assert.match(ifNothing(mem), /Past incidents cost 40 min/);
    assert.equal(preds[0].kind, "restarts", "soonest first");
    const sum = summarize(preds.map((p) => ({ ...p, soon: isSoon(p) })));
    assert.equal(sum.all, 2); assert.equal(sum.byKind.memory, 1);
  });
});

describe("forecast: accuracy", () => {
  it("counts came-true, missed, not-a-problem and prevented", () => {
    const at = new Date(NOW - 10 * H).toISOString();
    const st = {
      issued: {
        a: { id: "a", at, etaAt: new Date(NOW - 6 * H).toISOString(), kind: "memory", namespace: "ml", workload: "api" },
        b: { id: "b", at, etaAt: new Date(NOW - 6 * H).toISOString(), kind: "storage", namespace: "db", workload: "data" },
        c: { id: "c", at, etaAt: new Date(NOW - 6 * H).toISOString(), kind: "memory", namespace: "x", workload: "y" },
        d: { id: "d", at, etaAt: new Date(NOW + 6 * H).toISOString(), kind: "memory", namespace: "x", workload: "z" },
      },
      dismissed: { c: { at } }, prevented: { e: { at: new Date(NOW - H).toISOString() } },
    };
    const sessions = [{ namespace: "ml", target: "api", signal: "OOMKilled", detectedAt: new Date(NOW - 7 * H).toISOString() }];
    const a = accuracy(st, sessions, NOW);
    assert.deepEqual([a.right, a.wrong, a.open, a.pct, a.prevented, a.preventedWeek, a.notAProblem], [1, 2, 1, 33, 1, 1, 1]);
  });
});

describe("performance", () => {
  it("summarises the record and compares time to fix with the previous period", () => {
    const d = (daysAgo, min, extra = {}) => ({ detectedAt: new Date(NOW - daysAgo * 86400000).toISOString(), resolvedAt: min != null ? new Date(NOW - daysAgo * 86400000 + min * 60000).toISOString() : null, history: [], ...extra });
    const sessions = [d(2, 4, { autoApproved: true, verification: { ok: true }, agentLog: [{ from: "TCS Agentic AI", to: "ServiceNow" }, { from: "admin", to: "TCS Agentic AI" }], title: "t", id: "x" }), d(5, 10), d(9, null), d(40, 60), d(45, 30)];
    const p = performance({ sessions, rca: { rated: 4, right: 3, accuracy: 75 }, forecast: { prevented: 2, pct: 80 }, trust: { restart: { trust: "auto", verified: 5, total: 5, needed: 10, streak: 5 } }, fixTypes: { restart: { label: "Restart" } }, now: NOW });
    assert.equal(p.kpis.incidents, 3); assert.equal(p.kpis.autoFixed, 1); assert.equal(p.kpis.rcaPct, 75);
    assert.equal(p.kpis.ttfMin, 4); assert.equal(p.kpis.ttfPrevMin, 30);
    assert.equal(p.weeks.length, 5); assert.equal(p.weeks.at(-1).auto, 1);
    assert.equal(p.trust[0].trustLabel, "automatic");
    assert.deepEqual(p.chain.steps, ["TCS Agentic AI", "ServiceNow", "admin"]); assert.equal(p.chain.people, 1);
  });
});
