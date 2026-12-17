// Platform security: per-cluster credentials, rotation without cut-off,
// one-time codes, the Enforce gate, the hub's automatic fallback, and the
// hub-to-agent credential retry in fedFetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";

process.env.MCP_MODE = "control";
process.env.MCP_API_TOKEN = "shared-hub-token-for-tests-0123456789";
process.env.KV_STATE_DIR = `/tmp/sec-test-${process.pid}`;

const SEC = await import("../../src/services/security/core.js");
const fresh = () => SEC._resetForTests(null, randomBytes(32));

test("a cluster credential verifies only for its own cluster", () => {
  fresh();
  const c = SEC.issueCredential("Cluster01");
  assert.ok(c.startsWith("tcsc_"));
  assert.deepEqual(SEC.verifyCredential(c), { cluster: "Cluster01", gen: 1 });
  assert.equal(SEC.verifyCredential(c.slice(0, -2) + "xx"), null, "forged MAC");
  assert.equal(SEC.noteAgentCredential({ method: "cluster-credential", cluster: "Cluster01", gen: 1 }, "cluster02-gpu") !== null, true, "presented as another cluster");
  assert.equal(SEC.noteAgentCredential({ method: "cluster-credential", cluster: "Cluster01", gen: 1 }, "cluster01"), null);
});

test("rotation never cuts a cluster off", () => {
  fresh();
  const old = SEC.issueCredential("c1");
  SEC.noteAgentCredential({ method: "cluster-credential", cluster: "c1", gen: 1 }, "c1");
  const next = SEC.rotateCredential("c1");
  assert.notEqual(old, next);
  assert.ok(SEC.verifyCredential(old), "previous generation still valid until the new one is seen");
  assert.ok(SEC.verifyCredential(next));
  SEC.noteAgentCredential({ method: "cluster-credential", cluster: "c1", gen: 2 }, "c1");
  assert.equal(SEC.verifyCredential(old), null, "retired once the cluster uses the new one");
});

test("the shared token is never refused and only goes back to agents that used it", () => {
  fresh();
  assert.equal(SEC.noteAgentCredential({ name: "api-client", method: "token" }, "old"), null);
  assert.equal(SEC.hubCredentialFor("old"), null, "older agent (no security report): header unchanged");
  SEC.onAgentReport("old", { authCapable: true, mode: "monitor" });
  assert.equal(SEC.hubCredentialFor("old"), process.env.MCP_API_TOKEN);
  SEC.issueCredential("new");
  SEC.onAgentReport("new", { authCapable: true, mode: "monitor" });
  assert.equal(SEC.hubCredentialFor("new"), null, "never sent the shared token, never seen with its own");
});

test("one-time codes are single use, cluster-bound and rate-limited", () => {
  fresh();
  const { code } = SEC.createCode({ kind: "join", cluster: "Cluster01" });
  assert.equal(SEC.consumeCode(code, "join", "cluster02", "1.2.3.4"), null, "other cluster");
  assert.equal(SEC.consumeCode(code, "credential", "Cluster01", "1.2.3.4"), null, "other kind");
  assert.ok(SEC.consumeCode(code.toLowerCase().replace("-", ""), "join", "cluster01", "1.2.3.4"), "case and dash insensitive");
  assert.equal(SEC.consumeCode(code, "join", "Cluster01", "1.2.3.4"), null, "already used");
  for (let i = 0; i < 20; i++) SEC.consumeCode("AAAA-AAAA", "join", "x", "9.9.9.9");
  assert.equal(SEC.codeAttemptsBlocked("9.9.9.9"), true);
  assert.equal(SEC.codeAttemptsBlocked("1.2.3.4"), false);
});

test("Enforce unlocks only after a clean run, and a refusal falls back to Monitor", () => {
  fresh();
  SEC.issueCredential("c1");
  SEC.noteAgentCredential({ method: "cluster-credential", cluster: "c1", gen: 1 }, "c1");
  SEC.onAgentReport("c1", { authCapable: true, mode: "monitor", counters: {} });
  assert.throws(() => SEC.setDesiredMode("c1", "enforce"), /Waiting for the hub/);
  SEC.noteHubCall("c1");
  assert.throws(() => SEC.setDesiredMode("c1", "enforce"), /Unlocks after/);
  SEC.clusterRecord("c1").monitorSince = new Date(Date.now() - 25 * 3600_000).toISOString();
  SEC.onAgentReport("c1", { authCapable: true, mode: "monitor", counters: { hubBad: 1 } });
  assert.throws(() => SEC.setDesiredMode("c1", "enforce"), /Unlocks after/, "a bad hub call restarts the clock");
  SEC.clusterRecord("c1").monitorSince = new Date(Date.now() - 25 * 3600_000).toISOString();
  SEC.onAgentReport("c1", { authCapable: true, mode: "monitor", counters: {} });
  SEC.setDesiredMode("c1", "enforce", "admin");
  assert.equal(SEC.onAgentReport("c1", { authCapable: true, mode: "enforce", counters: {} }).agentAuth, "enforce");
  SEC.onHubCallRefused("c1", "/api/dashboard/health");
  assert.equal(SEC.clusterRecord("c1").desiredMode, "monitor");
  assert.ok(SEC.listEvents({ type: "blocked" }).some((e) => e.type === "fallback"));
});

test("the model key never goes to agents", () => {
  assert.equal(SEC.agentLLMConfig({ provider: "azure", apiKey: "real-key" }).apiKey, "hub-managed");
  assert.equal(SEC.agentLLMConfig({ provider: "private", apiKey: "" }).apiKey, "", "no key: unchanged");
});

test("fedFetch signs hub calls and retries once with the other valid credential", async () => {
  fresh();
  const SP = await import("../../src/services/spoke-proxy.js");
  const seen = [];
  let accept = null;
  const server = http.createServer((req, res) => {
    seen.push({ auth: req.headers.authorization || "", hub: req.headers["x-tcs-hub-call"] });
    if (req.headers.authorization === `Bearer ${accept}`) { res.writeHead(200); return res.end("ok"); }
    res.writeHead(401, { "X-TCS-Agent-Auth": "refused" });
    res.end("no");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const own = SEC.issueCredential("c1");
    SEC.noteAgentCredential({ method: "cluster-credential", cluster: "c1", gen: 1 }, "c1");
    SEC.noteAgentCredential({ name: "api-client", method: "token" }, "c1"); // was on the shared token too
    SEC.noteAgentCredential({ method: "cluster-credential", cluster: "c1", gen: 1 }, "c1");
    SEC.onAgentReport("c1", { authCapable: true, mode: "monitor" });
    SP.registerSpoke("c1", base, {});

    accept = own;
    const r1 = await SP.fedFetch(`${base}/api/x`, { headers: { Authorization: "Bearer user-token" } });
    assert.equal(r1.status, 200);
    assert.equal(seen.at(-1).auth, `Bearer ${own}`, "the cluster's own credential replaces the forwarded header");
    assert.equal(seen.at(-1).hub, "1");

    accept = process.env.MCP_API_TOKEN; // agent still has the shared token: retry succeeds
    const r2 = await SP.fedFetch(`${base}/api/x`, {});
    assert.equal(r2.status, 200);
    assert.equal(seen.length, 3, "one refused call, one retry");

    accept = "nothing-matches";
    const r3 = await SP.fedFetch(`${base}/healthz`, {});
    assert.equal(seen.at(-1).auth, "", "health checks are not signed");
    assert.equal(r3.status, 401);
  } finally {
    server.close();
  }
});
