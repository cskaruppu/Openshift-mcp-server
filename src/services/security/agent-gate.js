/**
 * Agent login (runs on each cluster's agent, MCP_MODE=spoke).
 *
 *   off      — no check (what every agent did before this feature)
 *   monitor  — every request is let through; requests without this agent's
 *              credential are only counted and reported to the hub
 *   enforce  — requests without the credential get 401
 *
 * The mode comes from the hub with each heartbeat answer, so an admin changes
 * it from the console. AGENT_AUTH on the cluster overrides the hub: it is the
 * break-glass (`oc set env deploy/agentic-ai-agent AGENT_AUTH=monitor`).
 * A new agent starts in Monitor, which blocks nothing.
 *
 * Accepted credentials: this agent's own hub credential (HUB_API_TOKEN, which
 * the hub also presents when it calls the agent) or MCP_API_TOKEN when set.
 * Calls from inside the pod (127.0.0.1) are trusted: the agent calls its own
 * API for some jobs, and `oc port-forward` already needs cluster access.
 */
import { timingSafeEqual } from "node:crypto";

const MODES = ["off", "monitor", "enforce"];
const PUBLIC = new Set(["/healthz", "/readyz", "/metrics"]);
const ENV_MODE = String(process.env.AGENT_AUTH || "").trim().toLowerCase();
const PINNED = MODES.includes(ENV_MODE);

let _hubMode = null;
let _modeSince = new Date().toISOString();
const _buckets = new Map(); // hour -> counters

function tokens() {
  return [process.env.HUB_API_TOKEN, process.env.MCP_API_TOKEN].filter((t) => t && t.length >= 16);
}
function matches(bearer) {
  const got = Buffer.from(bearer);
  for (const t of tokens()) {
    const want = Buffer.from(t);
    if (want.length === got.length && timingSafeEqual(want, got)) return true;
  }
  return false;
}
function bump(k) {
  const h = Math.floor(Date.now() / 3600_000);
  let b = _buckets.get(h);
  if (!b) {
    b = { ok: 0, hubOk: 0, hubBad: 0, noCred: 0, badCred: 0, refused: 0, local: 0 };
    _buckets.set(h, b);
    for (const key of _buckets.keys()) if (key < h - 24) _buckets.delete(key);
  }
  b[k] = (b[k] || 0) + 1;
}
function sums() {
  const h = Math.floor(Date.now() / 3600_000);
  const out = { ok: 0, hubOk: 0, hubBad: 0, noCred: 0, badCred: 0, refused: 0, local: 0 };
  for (const [k, b] of _buckets) if (k > h - 24) for (const f of Object.keys(out)) out[f] += b[f] || 0;
  return out;
}

export function agentMode() {
  if (PINNED) return ENV_MODE;
  return _hubMode || "monitor";
}

/** Returns false (and has answered 401) when the request must not go on. */
export function agentAuthGate(req, res, url) {
  const mode = agentMode();
  if (mode === "off" || PUBLIC.has(url.pathname)) return true;
  const remote = req.socket?.remoteAddress || "";
  if (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") { bump("local"); return true; }
  const hubMarked = req.headers["x-tcs-hub-call"] === "1";
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  const bearer = m ? m[1].trim() : "";
  if (bearer && matches(bearer)) { bump(hubMarked ? "hubOk" : "ok"); return true; }
  bump(hubMarked ? "hubBad" : bearer ? "badCred" : "noCred");
  if (mode !== "enforce") return true;
  bump("refused");
  res.writeHead(401, { "Content-Type": "application/json", "X-TCS-Agent-Auth": "refused" });
  res.end(JSON.stringify({ error: "This agent only accepts requests from its hub", hint: "Use the hub console; or set AGENT_AUTH=monitor on this cluster (break-glass)" }));
  return false;
}

/** Sent to the hub with registration and every heartbeat. */
export function agentSecurityReport() {
  const t = process.env.HUB_API_TOKEN || "";
  return {
    authCapable: tokens().length > 0,
    mode: agentMode(),
    pinned: PINNED,
    modeSince: _modeSince,
    tlsSkipVerify: String(process.env.HUB_TLS_SKIP_VERIFY || process.env.FEDERATION_TLS_SKIP_VERIFY || "").toLowerCase() === "true",
    credentialKind: t.startsWith("tcsc_") ? "own" : t ? "shared" : "none",
    counters: sums(),
    version: 1,
  };
}

/** Policy from the hub's heartbeat answer. */
export function applyHubSecurityPolicy(p) {
  if (!p || !MODES.includes(p.agentAuth)) return;
  if (p.agentAuth === _hubMode) return;
  const before = agentMode();
  _hubMode = p.agentAuth;
  if (agentMode() !== before) {
    _modeSince = new Date().toISOString();
    console.log(`[agent-auth] Mode ${before} → ${agentMode()} (set by the hub)`);
  } else if (PINNED) {
    console.log(`[agent-auth] Hub asks for ${p.agentAuth}; AGENT_AUTH=${ENV_MODE} on this cluster takes precedence`);
  }
}

export function agentSecurityStatus() {
  return { ...agentSecurityReport(), hubMode: _hubMode };
}
