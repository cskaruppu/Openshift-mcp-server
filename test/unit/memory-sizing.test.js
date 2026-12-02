import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { recommend, acceptAI } from "../../src/services/memory-sizing.js";

describe("memory sizing after an OOM kill", () => {
  it("sizes from measured peak + 25%, not by doubling", () => {
    const r = recommend({ limitMi: 384, requestMi: 256, usage: { peakMi: 420, p95Mi: 330, samples: 2000 }, growthMiPerH: 0.5, maxNodeMi: 16000 });
    assert.equal(r.limitMi, 576, JSON.stringify(r)); // 420 × 1.25 = 525 → 576 (64 Mi steps), above the 512 Mi OOM bump
    assert.equal(r.requestMi, 384);                   // p95 330 × 1.1 = 363 → 384, above the 256 request
    assert.equal(r.kind, "spike"); assert.equal(r.confidence, "high");
    assert.notEqual(r.limitMi, 768, "not simply doubled");
  });
  it("uses only the OOM bump when there is no usage history", () => {
    const r = recommend({ limitMi: 384, usage: null });
    assert.equal(r.limitMi, 512); assert.equal(r.kind, "no-history"); assert.equal(r.confidence, "low");
  });
  it("sizes a leak for a week of runway and says a permanent fix is needed", () => {
    const r = recommend({ limitMi: 389, usage: { peakMi: 389, p95Mi: 300, samples: 500 }, growthMiPerH: 4.8 + 1, maxNodeMi: 16000 });
    assert.equal(r.kind, "growth");
    assert.ok(r.limitMi >= 389 + 5.8 * 24 * 7 - 1, String(r.limitMi));
    assert.ok(r.basis.some((b) => /permanent fix/.test(b)));
  });
  it("stays within the node and LimitRange, and says when it cannot fit", () => {
    const capped = recommend({ limitMi: 1024, usage: { peakMi: 3000, samples: 50 }, maxNodeMi: 4096, limitRangeMaxMi: 2048 });
    assert.equal(capped.limitMi, 2048); assert.equal(capped.fits, true);
    const no = recommend({ limitMi: 3500, usage: null, maxNodeMi: 4096 });
    assert.equal(no.fits, false);
  });
  it("keeps the AI's value only inside the safe bounds", () => {
    const r = recommend({ limitMi: 384, usage: { peakMi: 420, p95Mi: 330, samples: 2000 }, maxNodeMi: 16000 });
    assert.equal(acceptAI(r, { limitMi: 640, reasoning: "peak plus a burst" }).limitMi, 640);
    const low = acceptAI(r, { limitMi: 400, reasoning: "x" });
    assert.equal(low.limitMi, r.limitMi); assert.equal(low.ai.used, false); assert.match(low.ai.why, /floor/);
  });
});
