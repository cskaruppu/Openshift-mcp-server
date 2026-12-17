/**
 * Security self-check (hub). Runs an hour after another and on demand from
 * Settings → Security → Self-check. Each check tests the running hub, not the
 * paperwork: live requests to this server over loopback, the request gate
 * with a simulated Viewer, the model-key and endpoint rules, the cluster
 * records the agents report, and the Audit trail's hash chain.
 *
 * Tags: OWASP API Security Top 10 2023 (API2 broken authentication, API5
 * function-level authorization, API7 SSRF, API8 misconfiguration, API9
 * inventory) and OWASP Top 10 for LLM Applications 2025 (LLM01 prompt
 * injection, LLM02 sensitive information disclosure).
 *
 * A check that goes from passing to failing raises a critical security event
 * (and so an Audit trail entry).
 */
import { kvGet, kvSet } from "../../utils/kv-store.js";
import * as SEC from "./core.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
let _last = null;
let _timer = null;
let _running = null;
let _knownClusters = null;
function knownClusterList() {
  try { return _knownClusters ? _knownClusters() || [] : []; } catch { return []; }
}
let _port = 3000;

export function getLastResult() { return _last; }

async function probe(path, method = "GET") {
  try {
    const r = await fetch(`http://127.0.0.1:${_port}${path}`, {
      method,
      // same-origin: the request gate does not log the probe as an attack.
      headers: { "sec-fetch-site": "same-origin", "x-tcs-self-check": "1", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      body: method === "POST" ? "{}" : undefined,
      signal: AbortSignal.timeout(5000),
    });
    const text = await r.text().catch(() => "");
    return { status: r.status, text };
  } catch (e) {
    return { status: 0, error: e.message };
  }
}

const fakeReq = (method, role = "viewer") => ({ method, headers: {}, socket: {}, user: { name: `self-check-${role}`, method: "session" } });

function check(id, title, owasp, status, detail, extra = {}) {
  return { id, title, owasp, status, detail, ...extra };
}

async function runChecks() {
  const auth = await import("../auth.js");
  const out = [];
  const authMode = auth.getAuthMode();

  // 1 — Login on every API
  if (authMode === "none") {
    out.push(check("login", "Login required on every API", ["API2"], "fail", "AUTH_MODE is none on the hub: every API is open to anyone who can reach it."));
  } else {
    const paths = ["/api/agent/yaml-cmd/self-check-probe", "/api/spoke/join-config", "/api/agent/status", "/api/settings/llm", "/api/security/overview"];
    const results = await Promise.all(paths.map((p) => probe(p)));
    const open = paths.filter((p, i) => results[i].status && results[i].status !== 401);
    const unreachable = results.every((r) => !r.status);
    out.push(unreachable
      ? check("login", "Login required on every API", ["API2"], "warn", "The hub could not reach itself on loopback to test this.")
      : open.length
        ? check("login", "Login required on every API", ["API2"], "fail", `Answered without a login: ${open.join(", ")}`)
        : check("login", "Login required on every API", ["API2"], "ok", `${paths.length} sensitive endpoints refused a request without a login (live test).`));
  }

  // 2 — Install files and the hub token
  {
    const y = await probe("/api/agent/yaml/self-check-probe");
    const j = await probe("/api/spoke/join-token");
    const tok = SEC.apiToken();
    const leaked = tok && [y.text, j.text].some((t) => t && t.includes(tok));
    if (leaked) out.push(check("hub-token", "Hub token never leaves the hub", ["API2", "API8"], "fail", "The hub token appeared in an install file or join answer."));
    else if (authMode !== "none" && y.status && y.status !== 401) out.push(check("hub-token", "Hub token never leaves the hub", ["API2", "API8"], "fail", `An install file was served without a one-time code (HTTP ${y.status}).`));
    else out.push(check("hub-token", "Hub token never leaves the hub", ["API2", "API8"], "ok", "Install files need a one-time code and carry a per-cluster credential; the join answer has no token (live test)."));
  }

  // 3 — Admin actions refuse a Viewer
  {
    const cases = [["POST", "/api/settings/llm"], ["GET", "/api/agent/yaml-cmd/x"], ["POST", "/api/agent/x/redeploy"], ["POST", "/api/security/clusters/x/mode"], ["POST", "/api/plans/x/approve"]];
    const allowed = cases.filter(([m, p]) => !auth.routeGuard(fakeReq(m), new URL(`http://hub${p}`), { quiet: true }));
    out.push(authMode === "none"
      ? check("admin", "Admin actions need the Admin role", ["API5"], "fail", "Login is off, so roles are not checked.")
      : allowed.length
        ? check("admin", "Admin actions need the Admin role", ["API5"], "fail", `A Viewer could call: ${allowed.map(([m, p]) => `${m} ${p}`).join(", ")}`)
        : check("admin", "Admin actions need the Admin role", ["API5"], "ok", `${cases.length} admin and approval actions refused a simulated Viewer.`));
  }

  // 4 — Agent-only endpoints
  {
    const cases = ["/api/db/query", "/api/llm/relay", "/api/spoke/register"];
    const allowed = cases.filter((p) => !auth.routeGuard(fakeReq("POST", "admin"), new URL(`http://hub${p}`), { quiet: true }));
    const scopeLeak = ["/api/chat", "/api/settings/llm", "/api/security/overview"].filter((p) => auth.inAgentScope(p));
    out.push(authMode !== "none" && !allowed.length && !scopeLeak.length
      ? check("agent-only", "Database and model relays are for cluster agents only", ["API5"], "ok", "People are refused; a cluster credential opens only the agent endpoints.")
      : check("agent-only", "Database and model relays are for cluster agents only", ["API5"], "fail", allowed.length ? `Open to a signed-in person: ${allowed.join(", ")}` : scopeLeak.length ? `A cluster credential would open: ${scopeLeak.join(", ")}` : "Login is off."));
  }

  // 5 — Model key stays on the hub
  {
    const sent = SEC.agentLLMConfig({ provider: "azure", apiUrl: "https://example.invalid", apiKey: "self-check-key-0000" });
    out.push(sent.apiKey === "hub-managed"
      ? check("model-key", "Model key stays on the hub", ["LLM02"], "ok", "Agents receive “hub-managed” in place of the key and call the model through the hub's relay.")
      : check("model-key", "Model key stays on the hub", ["LLM02"], "fail", "The model key would be sent to agents."));
  }

  // 6 — Configured model endpoints only
  {
    const llm = await import("../llm.js");
    const dash = await import("../dashboard-api.js").catch(() => null);
    const opts = { provider: "azure", apiUrl: "https://self-check.invalid/openai", apiKey: "****abcd" };
    if (dash?.resolveLLMOpts) await dash.resolveLLMOpts(opts, { quiet: true }).catch(() => {});
    const resolvedOk = !opts.apiUrl || !/self-check\.invalid/.test(opts.apiUrl);
    const gateOk = !llm.endpointConfigured("https://self-check.invalid/openai");
    out.push(resolvedOk && gateOk
      ? check("endpoints", "Model calls go to configured endpoints only", ["API7", "LLM02"], "ok", "A model URL sent with a request is ignored together with its key (tested now).")
      : check("endpoints", "Model calls go to configured endpoints only", ["API7", "LLM02"], "fail", "A caller-supplied model URL was accepted."));
  }

  // 7 — Agent login per cluster
  const recs = SEC.allClusterRecords().filter((r) => r.lastSeenAt || r.agent);
  {
    // Count every cluster the hub knows, the same set as the Cluster trust cards:
    // an agent that never sent a security report is an older agent, not "absent".
    const byName = new Map(recs.map((r) => [String(r.name).toLowerCase(), r]));
    for (const k of knownClusterList()) {
      const key = String(k.name).toLowerCase();
      if (!byName.has(key)) byName.set(key, SEC.clusterRecord(k.name) || { name: k.name });
    }
    const all = [...byName.values()];
    const capable = all.filter((r) => r.agent?.authCapable);
    const enforce = capable.filter((r) => r.agent?.mode === "enforce").length;
    const older = all.length - capable.length;
    const status = !all.length ? "info" : enforce === all.length ? "ok" : "warn";
    out.push(check("agent-login", "Cluster agents enforce login", ["API2"], status,
      !all.length ? "No cluster agent has reported yet." : `${enforce} of ${all.length} clusters enforce agent login${older ? `; ${older} run an older agent that cannot check credentials` : ""}.`,
      { value: `${enforce}/${all.length}` }));
  }

  // 8 — Own credentials
  {
    const shared = recs.filter((r) => r.lastKind === "shared").map((r) => r.name);
    out.push(check("own-credential", "Each cluster uses its own credential", ["API2"], !recs.length ? "info" : shared.length ? "warn" : "ok",
      shared.length ? `Still on the shared hub token: ${shared.join(", ")}. Use Cluster trust → Move to own credential.` : recs.length ? "No cluster uses the shared hub token." : "No cluster has reported yet."));
  }

  // 9 — TLS verification
  {
    const skip = recs.filter((r) => r.agent?.tlsSkipVerify).map((r) => r.name);
    const hubSkip = String(process.env.HUB_TLS_SKIP_VERIFY || process.env.FEDERATION_TLS_SKIP_VERIFY || "").toLowerCase() === "true";
    out.push(check("tls", "TLS certificates are verified between hub and agents", ["API8"], skip.length || hubSkip ? "warn" : recs.length ? "ok" : "info",
      skip.length || hubSkip ? `Verification is off${hubSkip ? " on the hub" : ""}${skip.length ? `${hubSkip ? " and" : ""} on ${skip.join(", ")}` : ""}. Trust the router CA instead (NODE_EXTRA_CA_CERTS).` : "No component skips certificate checks."));
  }

  // 10 — Hub token age
  {
    const ht = SEC.getState().hubToken;
    const days = ht?.firstSeen ? Math.floor((Date.now() - Date.parse(ht.firstSeen)) / DAY) : null;
    out.push(check("token-age", "Hub token rotated in the last 90 days", ["API2"], days == null ? "info" : days > 90 ? "warn" : "ok",
      days == null ? "No hub token is set." : `In use for ${days} day${days === 1 ? "" : "s"} (seen since ${ht.firstSeen.slice(0, 10)}).`));
  }

  // 11 — Older agent endpoints
  {
    const mode = SEC.legacyMode();
    const n = SEC.legacyUnauthCount24h();
    out.push(check("legacy", "Older agent endpoints closed", ["API9"], mode === "enforce" ? "ok" : n ? "warn" : "info",
      mode === "enforce" ? "Unsigned calls to the older /api/agent endpoints are refused." : n ? `${n} unsigned call${n === 1 ? "" : "s"} in 24 h: an older agent build is still reporting. Update it, then switch to Enforce.` : "Monitoring: nothing used them in 24 h. Safe to switch to Enforce."));
  }

  // 12 — Credential key
  {
    const src = SEC.keySource();
    out.push(check("cred-key", "Cluster credentials survive a restart", ["API8"], src === "env" || src === "stored" ? "ok" : "fail",
      src === "env" ? "Key from HUB_CREDENTIAL_KEY." : src === "stored" ? "Key kept in the hub's database." : "No durable key: per-cluster credentials are disabled. Set HUB_CREDENTIAL_KEY or the database."));
  }

  // 13 — Security events recorded, audit chain intact
  {
    let v = null;
    try { v = await (await import("../audit-log.js")).verifyAuditChain({ limit: 2000 }); } catch { v = null; }
    out.push(check("audit", "Audit trail is tamper-evident", ["API9"], v?.verified === true ? "ok" : v?.verified === false ? "fail" : "info", v?.reason || "Could not be checked."));
  }

  // 14 — Prisma AIRS runtime screening
  {
    const A = await import("./airs.js");
    const a = A.airsPublic();
    const errs = a.stats?.errors || 0;
    out.push(check("airs", "Prompts and answers screened (Prisma AIRS)", ["LLM01", "LLM02"], a.mode === "off" ? "info" : !a.configured ? "fail" : errs ? "warn" : "ok",
      a.mode === "off" ? "Off. Configure it under AI screening." : `${a.mode === "block" ? "Block" : "Monitor"} · ${a.stats?.scanned || 0} scanned, ${a.stats?.flagged || 0} flagged${errs ? `, ${errs} without an answer` : ""}.`));
  }

  return out;
}

export async function runSelfCheck({ port, by = null } = {}) {
  if (port) _port = port;
  if (_running) return _running;
  _running = (async () => {
    await SEC.initSecurity();
    const t0 = Date.now();
    let checks;
    try { checks = await runChecks(); } catch (e) { checks = [check("self-check", "Self-check", [], "fail", `The self-check itself failed: ${e.message}`)]; }
    const prev = new Map((_last?.checks || []).map((c) => [c.id, c.status]));
    for (const c of checks) {
      if (prev.get(c.id) === "ok" && c.status === "fail") {
        SEC.recordEvent({ type: "blocked", severity: "critical", title: `Self-check now failing · ${c.title}`, detail: c.detail });
      }
    }
    const summary = { ok: 0, warn: 0, fail: 0, info: 0 };
    for (const c of checks) summary[c.status] = (summary[c.status] || 0) + 1;
    _last = {
      ranAt: new Date(t0).toISOString(),
      durationMs: Date.now() - t0,
      nextRunAt: new Date(t0 + HOUR).toISOString(),
      by,
      summary,
      checks,
    };
    kvSet("security.selfcheck", _last).catch(() => {});
    return _last;
  })().finally(() => { _running = null; });
  return _running;
}

export function scheduleSelfCheck({ port, knownClusters } = {}) {
  if (port) _port = port;
  if (typeof knownClusters === "function") _knownClusters = knownClusters;
  if (_timer) return;
  kvGet("security.selfcheck").then((v) => { if (v && !_last) _last = v; }).catch(() => {});
  const first = setTimeout(() => runSelfCheck().catch(() => {}), 60_000);
  first.unref?.();
  _timer = setInterval(() => runSelfCheck().catch(() => {}), HOUR);
  _timer.unref?.();
}
