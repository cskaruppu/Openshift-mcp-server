import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as RE from "../../src/services/rca-evidence.js";

const ev = {
  events: [{ reason: "OOMKilled", message: "Container mlflow-server was OOMKilled", at: "2026-12-02T02:14:00Z" }, { reason: "BackOff", message: "Back-off restarting failed container" }],
  logLines: ["[previous] mlflow-server: WARN artifact cache 361 MiB"],
  exitCodes: [{ container: "mlflow-server", code: 137, reason: "OOMKilled" }],
  limits: [{ container: "mlflow-server", limits: { memory: "389Mi" } }],
};
const change = { text: "2026-12-01T23:48:00Z mlflow-server revision 6 → 7: image mlflow:2.8 → mlflow:2.9", minutesBefore: 146, onPath: true };
const extras = { changes: [change], metrics: [{ text: "memory over 6 h: 120 → 381 MiB (~40 MiB/h)" }], node: [{ text: "node worker-2: no pressure (Ready=True)" }] };

describe("evidence-first RCA", () => {
  const items = RE.indexEvidence(ev, extras);
  it("numbers the evidence by kind", () => {
    assert.deepEqual(items.map((i) => i.id), ["E1", "E2", "L1", "X1", "R1", "M1", "C1", "N1"]);
  });
  it("tests the likely causes of an OOM kill against the evidence", () => {
    const h = RE.testHypotheses("oomKilled", items, { changes: [change], memoryGrowthMiPerH: 40, limitChanged: false, node: true });
    const by = Object.fromEntries(h.map((x) => [x.id, x]));
    assert.equal(by.leak.status, "confirmed");
    assert.ok(by.leak.evidence.includes("M1"));
    assert.equal(by.change.status, "confirmed");
    assert.deepEqual(by.change.evidence, ["C1"]);
    assert.equal(by.node.status, "ruled_out");
    assert.equal(by.limit.status, "ruled_out");
  });
  it("tests crash-loop causes: dependency, config, rollout", () => {
    const it2 = RE.indexEvidence({ logLines: ["cart: dial tcp 10.0.0.5:6379: connect: connection refused"], events: [{ reason: "BackOff", message: "Back-off" }] }, { changes: [] });
    const h = RE.testHypotheses("crashLoop", it2, { changes: [] });
    assert.equal(h.find((x) => x.id === "dependency").status, "confirmed");
    assert.equal(h.find((x) => x.id === "change").status, "ruled_out");
  });
  it("computes confidence from what agrees", () => {
    const h = RE.testHypotheses("oomKilled", items, { changes: [change], memoryGrowthMiPerH: 40, limitChanged: false, node: true });
    const high = RE.computeConfidence({ hypotheses: h, changeOnPath: true, pastMatch: true, claims: { checked: 5, verified: 5, unverified: [] }, aiAnalysed: true });
    assert.ok(high.score >= 80, String(high.score));
    const low = RE.computeConfidence({ hypotheses: [], aiAnalysed: false });
    assert.equal(low.level, "low");
  });
  it("removes AI claims that cite unread evidence or unknown facts", () => {
    const ai = { rootCause: "Memory leak from the v2.9 rollout [M1] [C1]", analysis: "Memory grows ~40 MiB/h [M1]. The patch window CHG-77120-b ends at 10:00 [X9].", whyChain: ["OOM kill at the limit [X1]", "Cache in pod mlflow-cache-zz9 [Q7]"], contributingFactors: [] };
    const r = RE.checkRcaClaims(ai, items);
    assert.equal(r.rootCauseUnsupported, false);
    assert.ok(!/CHG-77120-b/.test(r.ai.analysis));
    assert.deepEqual(r.ai.whyChain, ["OOM kill at the limit [X1]"]);
    const bad = RE.checkRcaClaims({ rootCause: "Disk full on node zz-node-99 [N7]" }, items);
    assert.equal(bad.rootCauseUnsupported, true);
  });
  it("collapses repeated steps in the causal chain", () => {
    assert.deepEqual(RE.dedupeChain([{ cause: "CrashLoopBackOff" }, { cause: "OOMKilled" }, { cause: "OOMRisk" }, { cause: "OOMRisk" }]).map((c) => c.cause), ["CrashLoopBackOff", "OOMKilled", "OOMRisk"]);
  });
});
