import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as G from "../../src/services/answer-grounding.js";

const ctx = {
  problemPods: [{ name: "cart-redis-0", namespace: "shop", status: "Pending", restarts: 0 }, { name: "checkout-7f4d-a", namespace: "shop", restarts: 38 }],
  nodes: [{ name: "worker-2", unschedulable: true }],
  version: "4.20.25",
  events: "Back-off restarting failed container · ECONNREFUSED cart-redis:6379",
};
const corpus = G.corpusOf({ context: ctx, evidence: [{ tool: "get_pv", args: { name: "pv-1" }, body: "pinnedNode: worker-2 claim cart-data" }] });

describe("answer grounding", () => {
  it("verifies names and numbers that were read, and flags the rest", () => {
    const answer = "Checkout is failing because `cart-redis-0` is Pending: its volume cart-data is pinned to worker-2. The checkout-7f4d-a pod has 38 restarts. The patch window on maint-cal-7 ends soon.";
    const r = G.checkAnswer(answer, corpus);
    const byFact = Object.fromEntries(r.facts.map((f) => [f.fact, f]));
    assert.equal(byFact["cart-redis-0"].ok, true);
    assert.equal(byFact["cart-data"].source, "get_pv");
    assert.equal(byFact["38"].ok, true);
    assert.equal(byFact["maint-cal-7"].ok, false);
    assert.equal(r.unverified.length, 1);
    assert.match(r.unverified[0], /patch window/);
  });
  it("does not check general knowledge, commands or code", () => {
    const answer = "OOMKilled means the container used more memory than its limit. Run:\n```\noc describe pod my-made-up-pod-1234\n```\nUse `oc get pods -n shop` to look.";
    const r = G.checkAnswer(answer, corpus);
    assert.equal(r.unverified.length, 0);
  });
  it("checks names in any case but not ordinary hyphenated words", () => {
    const r = G.checkAnswer("The change CHG-77120-b was a Pre-check on worker-2.", corpus);
    assert.ok(r.facts.some((f) => f.fact === "CHG-77120-b" && !f.ok));
    assert.ok(!r.facts.some((f) => /pre-check/i.test(f.fact)));
  });
  it("catches a made-up count", () => {
    const r = G.checkAnswer("There are 7 pods crashing in shop.", corpus);
    assert.equal(r.unverified.length, 1);
  });
  it("skips answers with no cluster data behind them", () => {
    assert.equal(G.checkAnswer("Kubernetes schedules pods onto nodes.", []).skipped, true);
  });
  it("removes unverified sentences and builds the card", () => {
    const answer = "worker-2 is cordoned. The ticket CHG-99812-x was approved.";
    const r = G.checkAnswer(answer, corpus);
    assert.equal(G.removeUnverified(answer, r.unverified), "worker-2 is cordoned.");
    const tok = G.groundingToken(r, { steps: [{ tool: "get_pods", ms: 400 }], model: "gpt-4o", tier: "deep" });
    assert.match(tok, /^\n\n@@GROUNDING\|/);
    assert.ok(JSON.parse(tok.slice(tok.indexOf("|") + 1, -2)).unverified.length === 1);
  });
  it("routes hard questions to the deep model", () => {
    assert.ok(G.DEEP_RE.test("Why is checkout failing?"));
    assert.ok(G.DEEP_RE.test("plan the upgrade to 4.21"));
    assert.ok(!G.DEEP_RE.test("list pods in shop"));
  });
});
