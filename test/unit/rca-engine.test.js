import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as E from "../../src/services/rca-engine.js";

const both = { azure: { ok: true }, private: { ok: true } };
describe("root cause engine", () => {
  beforeEach(() => { E._resetRcaEngine(); const m = new Map(); E.configureRcaEngine({ store: { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) } }); });
  it("defaults to Auto, per cluster", async () => {
    assert.equal((await E.getSettings("Cluster01")).engine, "auto");
    await E.saveSettings("Cluster01", { engine: "azure" });
    assert.equal((await E.getSettings("cluster01")).engine, "azure");
    assert.equal((await E.getSettings("local")).engine, "auto", "another cluster keeps its own");
    await assert.rejects(E.saveSettings("local", { engine: "gpt" }), /engine must be/);
  });
  it("Auto tries Private AI Factory first, then Azure OpenAI", () => {
    assert.deepEqual(E.plan({}, { avail: both }).order, ["private", "azure"]);
    assert.deepEqual(E.plan({ deepForSev1: true }, { severity: "SEV-1", avail: both }).order, ["azure", "private"]);
    assert.deepEqual(E.plan({}, { avail: { azure: { ok: true }, private: { ok: false } } }).order, ["azure"], "private not connected → Azure");
    assert.equal(E.plan({}, { avail: both }).threshold, 80);
  });
  it("keeps PCI / restricted evidence on the private models", () => {
    const p = E.plan({ engine: "azure" }, { restricted: true, avail: both });
    assert.deepEqual(p.order, ["private"]); assert.equal(p.restricted, true);
    assert.deepEqual(E.plan({ engine: "azure", restrictedPrivate: false }, { restricted: true, avail: both }).order, ["azure"]);
  });
  it("masks secrets, tokens and IP addresses before evidence leaves the network", () => {
    const out = E.maskForExternal("dial tcp 10.128.4.17:6379: refused; token sha256~AbCdEfGhIjKlMnOpQrStUvWxYz012345 bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzeXN0ZW0ifQ.c2lnbmF0dXJlLXZhbHVl");
    assert.doesNotMatch(out, /10\.128\.4\.17/);
    assert.doesNotMatch(out, /sha256~AbCd/);
    assert.doesNotMatch(out, /eyJhbGciOi/);
    assert.match(out, /\[ip\]/);
  });
  it("knows when two engines agree", () => {
    assert.equal(E.agree({ category: "Memory Exhaustion", rootCause: "a" }, { category: "Memory Exhaustion", rootCause: "b" }), true);
    assert.equal(E.agree({ rootCause: "redis-cart scaled to zero so checkout cannot connect" }, { rootCause: "checkout cannot connect because redis-cart was scaled down" }), true);
    assert.equal(E.agree({ category: "Image Issue", rootCause: "registry credentials expired for quay" }, { category: "Memory Exhaustion", rootCause: "container memory limit too low" }), false);
  });
  it("reports which engines are reachable", async () => {
    E.setProviders({ azure: async () => ({ azureDeployment: "gpt-4.1" }), privateModels: async () => [{ role: "large", model: "llama-3.1-70b" }] });
    const a = await E.availability();
    assert.deepEqual(a, { azure: { ok: true, model: "gpt-4.1" }, private: { ok: true, model: "llama-3.1-70b", count: 1 } });
    assert.deepEqual(await E.optsFor("private"), { provider: "private" });
    assert.equal((await E.optsFor("azure")).provider, "azure");
  });
});
