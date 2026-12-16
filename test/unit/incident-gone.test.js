import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ORCH from "../../src/services/incident-orchestrator.js";

const base = (id, extra = {}) => ({ id, cluster: "local", namespace: "online-boutique", target: "redis-cart", signature: `wl:online-boutique:${id}`, state: "awaiting_approval", detectedAt: new Date(Date.now() - 21 * 3600_000).toISOString(), ...extra });

describe("incidents about deleted resources", () => {
  it("a deleted namespace closes the incident at once; an unreachable cluster closes nothing", async () => {
    ORCH._seedSessionsForTest([base("a"), base("b", { namespace: "other" })]);
    const check = async (s) => (s.namespace === "online-boutique" ? { verdict: "gone", detail: "namespace online-boutique no longer exists" } : { verdict: "unknown", detail: "cluster not reachable" });
    const closed = await ORCH.closeGone({ check });
    assert.deepEqual(closed.map((s) => s.id), ["a"]);
    assert.equal(closed[0].state, "closed");
    assert.match(closed[0].verification.summary, /Resource deleted/);
  });
  it("a deleted workload must be gone on two checks in a row", async () => {
    ORCH._seedSessionsForTest([base("c")]);
    const check = async () => ({ verdict: "gone", detail: "online-boutique/redis-cart no longer exists" });
    const t0 = Date.now();
    assert.equal((await ORCH.closeGone({ check, now: t0 })).length, 0);
    assert.equal((await ORCH.closeGone({ check, now: t0 + 60_000 })).length, 0); // checked too recently
    assert.equal((await ORCH.closeGone({ check, now: t0 + 6 * 60_000 })).length, 1);
  });
  it("a failed fix on a deleted resource is closed too; an in-flight fix is left alone", async () => {
    ORCH._seedSessionsForTest([base("d", { state: "failed" }), base("e", { state: "remediating" })]);
    const check = async () => ({ verdict: "gone", detail: "namespace online-boutique no longer exists" });
    const closed = await ORCH.closeGone({ check });
    assert.deepEqual(closed.map((s) => s.id), ["d"]);
  });
  it("stale expiry counts real activity, not background re-analysis", async () => {
    const now = Date.now();
    ORCH._seedSessionsForTest([base("f", { updatedAt: new Date(now - 60_000).toISOString(), lastSeenAt: new Date(now - 30 * 3600_000).toISOString(), detectedAt: new Date(now - 40 * 3600_000).toISOString() })]);
    const r = await ORCH.expireStale({ staleHours: 24, now, check: async () => ({ verdict: "gone", detail: "namespace online-boutique no longer exists" }) });
    assert.deepEqual(r.cleared, ["f"]);
  });
});

describe("closure notes for a deleted resource", () => {
  it("say what was observed, what was found, and that nothing was applied", () => {
    const t = ORCH.goneClosureNotes({ cluster: "local", namespace: "online-boutique", target: "redis-cart", detectedAt: "2026-12-15T14:00:00Z", signal: "ImagePullBackOff", severity: "P1", lastSeenAt: "2026-12-15T18:00:00Z", rca: { rootCause: "Image redis:no-such-tag does not exist" } }, "namespace online-boutique no longer exists", "2026-12-16T11:20:00Z");
    for (const re of [/RESOURCE DELETED/, /ImagePullBackOff/, /redis:no-such-tag/, /Last seen.*18:00/, /namespace online-boutique no longer exists/, /No remediation was applied/]) assert.match(t, re);
  });
});
