import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { limitSetBack, recurrence } from "../../src/services/incident-insights.js";
import { testHypotheses } from "../../src/services/rca-evidence.js";

const day = (n) => new Date(Date.UTC(2026, 10, n, 10)).toISOString();
const inc = (id, n, { applied = true, before = "389Mi", after = "778Mi", resolved = true } = {}) => ({
  id, cluster: "c1", signature: "oomKilled:mlflow:mlflow-server", detectedAt: day(n), resolvedAt: resolved ? day(n) : null,
  approvedAt: applied ? day(n) : null, state: "closed", remediation: { action: "increase_memory", beforeMemory: before, afterMemory: after } });

describe("the memory limit keeps going back after it was raised", () => {
  const hist = [inc("a", 1), inc("b", 3), inc("c", 6), inc("d", 13, { applied: false, after: "512Mi", resolved: false })];
  it("is seen from the limits alone, without any change event", () => {
    const r = limitSetBack(hist, "389Mi");
    assert.deepEqual({ times: r.times, raisedTo: r.raisedTo, backTo: r.backTo }, { times: 3, raisedTo: "778Mi", backTo: "389Mi" });
  });
  it("not when the fixes were only proposed", () => {
    assert.equal(limitSetBack([inc("a", 1, { applied: false }), inc("b", 3, { applied: false })], "389Mi"), null);
  });
  it("not when the raised limit is still in place", () => {
    assert.equal(limitSetBack([inc("a", 1)], "778Mi"), null);
  });
  it("the history marks each fix that was set back, and says why it keeps coming back", () => {
    const r = recurrence(hist, hist[3], { now: Date.parse(day(14)) });
    assert.deepEqual(r.occurrences.slice(0, 3).map((o) => o.setBackTo), ["389Mi", "389Mi", "389Mi"]);
    assert.match(r.verdict, /raised 3× \(to 778Mi\) and each time went back to 389Mi/);
  });
  it("the root cause check confirms the set-back instead of ruling out a change", () => {
    const items = [{ id: "X1", kind: "X", text: "exit 137 OOMKilled" }, { id: "H1", kind: "H", text: "History: earlier fixes raised the memory limit to 778Mi (3×); it is now back at 389Mi — set back after the fix" }];
    const h = testHypotheses("oomKilled", items, { changes: [], memoryGrowthMiPerH: 0, limitSetBack: { times: 3, raisedTo: "778Mi", backTo: "389Mi" } });
    assert.equal(h.find((x) => x.id === "setback").status, "confirmed");
    assert.deepEqual(h.find((x) => x.id === "setback").evidence, ["H1"]);
    assert.equal(h.find((x) => x.id === "change").status, "confirmed");
    const plain = testHypotheses("oomKilled", items.slice(0, 1), { changes: [], memoryGrowthMiPerH: 0 });
    assert.equal(plain.find((x) => x.id === "change").status, "ruled_out");
  });
});
