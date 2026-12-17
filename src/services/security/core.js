/**
 * Platform security core (hub side).
 *
 * Holds the pieces every other security feature leans on:
 *
 *  - Per-cluster credentials. Each cluster's agent gets a credential of its own
 *    instead of the hub's master token. A credential is derived, not stored:
 *    HMAC(key, cluster, generation), so the hub can both check one an agent
 *    presents and present one to that agent, and only the generation number is
 *    kept. Rotation bumps the generation; the previous one stays valid until the
 *    cluster is seen using the new one (the "no cut-off" rule).
 *  - One-time codes. Short-lived (15 min), single-use, bound to one cluster:
 *    they let `curl … | oc apply` fetch an install file, or let `oc set data`
 *    fetch a credential, without a login and without the master token.
 *  - Agent login policy per cluster (off / monitor / enforce), with the
 *    readiness gate for Enforce and the automatic fall-back to Monitor.
 *  - Security events: a ring kept in memory and in the key/value store, the
 *    important ones also written to the tamper-evident Audit trail.
 *
 * Everything here fails safe for the clusters already connected: nothing in
 * this module can stop an agent that connects with the shared hub token.
 */
import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { kvGet, kvSet } from "../../utils/kv-store.js";

export const MODE = (process.env.MCP_MODE || "hub").toLowerCase();
export const IS_HUB = MODE !== "spoke";
const GATE_HOURS = Math.max(1, Number(process.env.SECURITY_ENFORCE_GATE_HOURS) || 24);
const CODE_TTL_MS = Math.max(60_000, (Number(process.env.SECURITY_CODE_TTL_MINUTES) || 15) * 60_000);
const EVENT_MAX = 400;
const AGG_WINDOW_MS = 10 * 60_000;

export const CREDENTIAL_PREFIX = "tcsc_";
export const AGENT_MODES = ["off", "monitor", "enforce"];

let _key = null;              // Buffer — derives every cluster credential
let _keySource = "none";      // env | stored | memory | none
let _loaded = false;
let _loading = null;
let _state = { clusters: {}, legacy: { mode: "monitor", since: null }, hubToken: null };
let _events = [];
const _codes = new Map();     // sha256(code) -> record
const _codeFailures = new Map(); // client -> { n, until }
let _saveStateTimer = null;
let _saveEventsTimer = null;

const now = () => Date.now();
const iso = (t = now()) => new Date(t).toISOString();
// Same normalisation as the agent install file uses for CLUSTER_NAME.
const lower = (s) => String(s || "").trim().replace(/[^a-z0-9-]/gi, "-").toLowerCase();
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

export function apiToken() { return process.env.MCP_API_TOKEN || ""; }
export function gateHours() { return GATE_HOURS; }

// ─── Load / save ─────────────────────────────────────────────────────────────

export async function initSecurity() {
  if (!IS_HUB) return;
  if (_loaded) return;
  if (_loading) return _loading;
  _loading = (async () => {
    await loadKey();
    try {
      const s = await kvGet("security.state");
      if (s && typeof s === "object") _state = { ..._state, ...s, clusters: s.clusters || {}, legacy: { ..._state.legacy, ...(s.legacy || {}) } };
    } catch { /* first start */ }
    try {
      const e = await kvGet("security.events");
      if (Array.isArray(e)) _events = e.slice(-EVENT_MAX);
    } catch { /* none yet */ }
    try {
      const c = await kvGet("security.codes");
      if (c && typeof c === "object") for (const [h, r] of Object.entries(c)) if (r && r.expiresAt > now()) _codes.set(h, r);
    } catch { /* none */ }
    _loaded = true;
    // Hub token age: remembered by fingerprint, never by value.
    const tok = apiToken();
    if (tok) {
      const fp = sha(tok).slice(0, 16);
      if (!_state.hubToken || _state.hubToken.fp !== fp) {
        const first = !_state.hubToken;
        _state.hubToken = { fp, firstSeen: iso() };
        if (!first) recordEvent({ type: "credential", severity: "info", title: "Hub token changed", detail: "A new hub token was detected at start-up." });
        saveState();
      }
    }
    if (!_state.legacy.since) { _state.legacy.since = iso(); saveState(); }
  })().finally(() => { _loading = null; });
  return _loading;
}

async function loadKey() {
  const env = process.env.HUB_CREDENTIAL_KEY || "";
  if (env.length >= 32) {
    _key = createHash("sha256").update(env).digest();
    _keySource = "env";
    return;
  }
  try {
    const stored = await kvGet("security.credential-key");
    if (stored?.k && /^[a-f0-9]{64}$/.test(stored.k)) { _key = Buffer.from(stored.k, "hex"); _keySource = "stored"; return; }
  } catch { /* fall through */ }
  const k = randomBytes(32).toString("hex");
  await kvSet("security.credential-key", { k, createdAt: iso() }).catch(() => {});
  const back = await kvGet("security.credential-key").catch(() => null);
  _key = Buffer.from(k, "hex");
  _keySource = back?.k === k ? "stored" : "memory";
  if (_keySource === "memory") console.warn("[security] Credential key could not be stored (no database or writable /data). Per-cluster credentials are disabled until HUB_CREDENTIAL_KEY is set.");
}

/** Per-cluster credentials need a key that survives a restart. */
export function canIssueCredentials() { return !!_key && _keySource !== "memory"; }
export function keySource() { return _keySource; }

function saveState() {
  // Never write before the stored state is loaded: that would replace it.
  if (!IS_HUB || !_loaded) return;
  clearTimeout(_saveStateTimer);
  _saveStateTimer = setTimeout(() => { kvSet("security.state", _state).catch(() => {}); }, 800);
  _saveStateTimer.unref?.();
}
function saveEvents() {
  if (!IS_HUB || !_loaded) return;
  clearTimeout(_saveEventsTimer);
  _saveEventsTimer = setTimeout(() => { kvSet("security.events", _events.slice(-EVENT_MAX)).catch(() => {}); }, 4000);
  _saveEventsTimer.unref?.();
}
function saveCodes() {
  const out = {};
  for (const [h, r] of _codes) if (r.expiresAt > now()) out[h] = r;
  kvSet("security.codes", out).catch(() => {});
}

export function getState() { return _state; }

// ─── Events ──────────────────────────────────────────────────────────────────

const AUDIT_TYPES = { blocked: "policy_violation", credential: "config_change", mode: "config_change", fallback: "policy_violation", config: "config_change", join: "config_change" };

/**
 * type: blocked | ignored | logged | credential | mode | join | fallback | check | config
 * Repeats of the same thing from the same client within ten minutes are
 * counted on one event instead of flooding the list.
 */
export function recordEvent(ev) {
  const e = {
    type: ev.type || "logged",
    severity: ev.severity || (ev.type === "blocked" ? "warn" : "info"),
    title: String(ev.title || "").slice(0, 200),
    detail: ev.detail ? String(ev.detail).slice(0, 400) : "",
    cluster: ev.cluster || null,
    path: ev.path || null,
    client: ev.client || null,
    user: ev.user || null,
  };
  const t = now();
  const aggKey = `${e.type}|${e.title}|${e.path}|${e.client}|${e.cluster}`;
  for (let i = _events.length - 1; i >= 0 && i >= _events.length - 60; i--) {
    const x = _events[i];
    if (x.aggKey === aggKey && t - Date.parse(x.lastAt || x.at) < AGG_WINDOW_MS) {
      x.count = (x.count || 1) + 1;
      x.lastAt = iso(t);
      saveEvents();
      return x;
    }
  }
  const row = { id: `${t.toString(36)}${randomBytes(3).toString("hex")}`, at: iso(t), lastAt: iso(t), count: 1, aggKey, ...e };
  _events.push(row);
  if (_events.length > EVENT_MAX) _events = _events.slice(-EVENT_MAX);
  saveEvents();
  const auditType = AUDIT_TYPES[e.type];
  if (auditType && IS_HUB) {
    import("../audit-log.js").then((A) => A.logAuditEvent({
      type: auditType,
      severity: e.severity === "critical" ? "critical" : e.severity === "warn" ? "warn" : "info",
      title: `Security: ${e.title}`,
      details: { detail: e.detail, cluster: e.cluster, path: e.path, client: e.client },
      username: e.user || null,
      source: "platform-security",
    })).catch(() => {});
  }
  if (e.severity === "critical" || e.type === "blocked") console.warn(`[security] ${e.type}: ${e.title}${e.detail ? ` — ${e.detail}` : ""}`);
  return row;
}

export function listEvents({ type, limit = 100 } = {}) {
  let rows = _events.slice().reverse();
  if (type === "blocked") rows = rows.filter((e) => e.type === "blocked" || e.type === "fallback");
  else if (type === "credentials") rows = rows.filter((e) => e.type === "credential" || e.type === "join");
  else if (type === "modes") rows = rows.filter((e) => e.type === "mode" || e.type === "fallback" || e.type === "config");
  return rows.slice(0, limit).map(({ aggKey, ...e }) => e);
}

export function countEvents(types, sinceMs) {
  const since = now() - sinceMs;
  let n = 0;
  for (const e of _events) if (types.includes(e.type) && Date.parse(e.lastAt || e.at) >= since) n += e.count || 1;
  return n;
}

export function clientOf(req) {
  const xf = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req?.socket?.remoteAddress || "unknown";
}

// ─── Cluster records and credentials ─────────────────────────────────────────

function rec(name, create = false) {
  const k = lower(name);
  if (!k) return null;
  let r = _state.clusters[k];
  if (!r && create) {
    r = _state.clusters[k] = { name: String(name).trim(), createdAt: iso(), credential: null, desiredMode: "monitor", hub: { credCalls: 0, refused: 0 }, agent: null };
    saveState();
  }
  return r || null;
}
export function clusterRecord(name) { return rec(name); }
export function allClusterRecords() { return Object.values(_state.clusters); }

function mac(nameLower, gen) {
  return createHmac("sha256", _key).update(`v1|${nameLower}|${gen}`).digest("base64url");
}
function credentialString(name, gen) {
  return `${CREDENTIAL_PREFIX}${b64u(lower(name))}.${gen}.${mac(lower(name), gen)}`;
}

/** Make sure a cluster has its own credential; returns the credential text. */
export function issueCredential(name, by = null) {
  if (!canIssueCredentials()) throw Object.assign(new Error("Per-cluster credentials need the database or HUB_CREDENTIAL_KEY"), { status: 503 });
  const r = rec(name, true);
  if (!r.credential || r.credential.revoked) {
    const gen = (r.credential?.gen || 0) + 1;
    r.credential = { gen, issuedAt: iso(), by, prevGen: null, prevRetired: true, revoked: false };
    saveState();
    recordEvent({ type: "credential", title: `Own credential issued · ${r.name}`, detail: by ? `By ${by}` : "", cluster: r.name, user: by });
  }
  return credentialString(r.name, r.credential.gen);
}

/** New generation; the previous one keeps working until the cluster uses the new one. */
export function rotateCredential(name, by = null) {
  const r = rec(name);
  if (!r?.credential || r.credential.revoked) return issueCredential(name, by);
  r.credential.prevGen = r.credential.gen;
  r.credential.prevRetired = false;
  r.credential.gen += 1;
  r.credential.rotatedAt = iso();
  r.credential.by = by;
  saveState();
  recordEvent({ type: "credential", title: `Credential rotated · ${r.name}`, detail: "The previous credential stays valid until the cluster is seen using the new one.", cluster: r.name, user: by });
  return credentialString(r.name, r.credential.gen);
}

export function revokeCredential(name, by = null) {
  const r = rec(name);
  if (!r?.credential) return false;
  r.credential.revoked = true;
  r.credential.revokedAt = iso();
  if (r.desiredMode === "enforce") r.desiredMode = "monitor";
  saveState();
  recordEvent({ type: "credential", severity: "warn", title: `Credential revoked · ${r.name}`, detail: "The cluster can reconnect only with the shared token or a new credential.", cluster: r.name, user: by });
  return true;
}

/** Connect New Cluster created an install code; the cluster has not connected yet. */
export function markPendingJoin(name, platform = null) {
  const r = rec(name, true);
  if (!r) return;
  if (!r.lastSeenAt) r.pendingJoin = true;
  if (platform) r.platform = platform;
  saveState();
}

/**
 * The model settings an agent receives. Agents call the model through the
 * hub's relay, which uses the key stored on the hub; the key itself never
 * leaves the hub. A placeholder keeps older agents' "key present" checks happy.
 */
export function agentLLMConfig(cfg) {
  if (!cfg || !cfg.apiKey) return cfg;
  return { ...cfg, apiKey: "hub-managed" };
}

/** Remove a record that never connected (an abandoned Connect New Cluster). */
export function forgetCluster(name) {
  const k = lower(name);
  if (_state.clusters[k]) { delete _state.clusters[k]; saveState(); return true; }
  return false;
}

/** Credential the hub should present when it calls this cluster's agent. */
export function hubCredentialFor(name) {
  const r = rec(name);
  // Older agents cannot check a credential: they keep getting what they got before.
  if (!r?.agent?.authCapable) return null;
  if (r.lastKind === "own" && r.credential && !r.credential.revoked && _key) {
    const gen = r.ownSeenGen || r.credential.gen;
    return credentialString(r.name, gen);
  }
  // The shared token goes only to an agent that itself signed in with it.
  if (r.lastKind === "shared") return apiToken() || null;
  return null;
}
/** The other credential worth one retry when an agent refuses the first. */
export function alternateCredentialFor(name, tried) {
  const r = rec(name);
  if (!r) return null;
  const options = [];
  if (r.credential && !r.credential.revoked && _key) {
    options.push(credentialString(r.name, r.credential.gen));
    if (r.credential.prevGen && !r.credential.prevRetired) options.push(credentialString(r.name, r.credential.prevGen));
  }
  if (apiToken() && r.sharedSeenAt) options.push(apiToken());
  if (!r.agent?.authCapable) return null;
  return options.find((c) => c !== tried) || null;
}

/** Check a bearer value that looks like a per-cluster credential. */
export function verifyCredential(token) {
  if (!token || !token.startsWith(CREDENTIAL_PREFIX) || !_key) return null;
  const parts = token.slice(CREDENTIAL_PREFIX.length).split(".");
  if (parts.length !== 3) return null;
  let nameLower;
  try { nameLower = Buffer.from(parts[0], "base64url").toString("utf8"); } catch { return null; }
  const gen = parseInt(parts[1], 10);
  if (!nameLower || !Number.isInteger(gen) || gen < 1) return null;
  const r = _state.clusters[nameLower];
  if (!r?.credential || r.credential.revoked) return null;
  const okGen = gen === r.credential.gen || (gen === r.credential.prevGen && !r.credential.prevRetired);
  if (!okGen) return null;
  const want = Buffer.from(mac(nameLower, gen));
  const got = Buffer.from(parts[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { cluster: r.name, gen };
}

/**
 * Called on agent register/heartbeat. Returns an error string when the
 * credential belongs to another cluster; otherwise records which kind of
 * credential the cluster uses (own or shared) for the Cluster trust view.
 */
export function noteAgentCredential(user, clusterName) {
  if (!IS_HUB || !clusterName) return null;
  if (user?.method === "cluster-credential") {
    if (lower(user.cluster) !== lower(clusterName)) {
      recordEvent({ type: "blocked", severity: "critical", title: "Credential used for another cluster", detail: `${user.cluster}'s credential presented as ${clusterName}`, cluster: clusterName });
      return `This credential belongs to ${user.cluster}, not ${clusterName}`;
    }
    const r = rec(clusterName, true);
    const first = r.lastKind !== "own";
    r.lastKind = "own";
    r.ownSeenAt = iso();
    r.ownSeenGen = user.gen;
    r.lastSeenAt = iso();
    r.pendingJoin = false;
    if (r.credential && user.gen === r.credential.gen && r.credential.prevGen && !r.credential.prevRetired) {
      r.credential.prevRetired = true;
      recordEvent({ type: "credential", title: `Previous credential retired · ${r.name}`, detail: "The cluster is using its new credential.", cluster: r.name });
    }
    if (first) recordEvent({ type: "credential", title: `Using its own credential · ${r.name}`, cluster: r.name });
    saveState();
    return null;
  }
  if (user?.method === "token" || !user) {
    const r = rec(clusterName, true);
    if (r.lastKind === "own" && r.credential && !r.credential.revoked) {
      recordEvent({ type: "credential", severity: "warn", title: `Back on the shared token · ${r.name}`, detail: "The agent's secret was probably reset (for example by re-running deploy.sh). Move it to its own credential again.", cluster: r.name });
    }
    r.lastKind = user ? "shared" : (r.lastKind || "none");
    r.sharedSeenAt = user ? iso() : r.sharedSeenAt;
    r.lastSeenAt = iso();
    saveState();
  }
  return null;
}

// ─── Agent login policy (Monitor → Enforce) ─────────────────────────────────

/** Store what the agent reported; answer with the policy it should apply. */
export function onAgentReport(clusterName, report) {
  if (!IS_HUB || !clusterName) return null;
  const r = rec(clusterName, true);
  const prevMode = r.agent?.mode;
  if (report && typeof report === "object") {
    r.agent = {
      authCapable: !!report.authCapable,
      mode: AGENT_MODES.includes(report.mode) ? report.mode : null,
      pinned: !!report.pinned,
      tlsSkipVerify: report.tlsSkipVerify === true,
      credentialKind: report.credentialKind || null,
      counters: report.counters && typeof report.counters === "object" ? report.counters : {},
      version: report.version || null,
      reportedAt: iso(),
    };
    // The clean-run clock starts when the agent is monitoring AND the hub can
    // present this cluster's own credential; any refusal of a hub call resets it.
    const monitoring = r.agent.mode === "monitor" && r.agent.authCapable && r.lastKind === "own";
    if (monitoring && !r.monitorSince) r.monitorSince = iso();
    if (!monitoring && r.agent.mode !== "enforce") r.monitorSince = null;
    if ((r.agent.counters.hubBad || 0) > 0 && r.monitorSince) {
      r.monitorSince = iso();
      if (!r.hubBadNotedAt || now() - Date.parse(r.hubBadNotedAt) > 3600_000) {
        r.hubBadNotedAt = iso();
        recordEvent({ type: "logged", severity: "warn", title: `Hub calls without a valid credential · ${r.name}`, detail: `${r.agent.counters.hubBad} in the last 24 h; the Enforce clock was restarted.`, cluster: r.name });
      }
    }
    if (prevMode && r.agent.mode && prevMode !== r.agent.mode) {
      recordEvent({ type: "mode", title: `Agent login now ${r.agent.mode} · ${r.name}`, detail: r.agent.pinned ? "Set on the cluster (AGENT_AUTH)" : "", cluster: r.name });
    }
    saveState();
  }
  return { agentAuth: AGENT_MODES.includes(r.desiredMode) ? r.desiredMode : "monitor", gateHours: GATE_HOURS };
}

export function readiness(name) {
  const r = rec(name);
  if (!r) return { ready: false, reason: "Not connected yet" };
  if (!r.agent?.authCapable) return { ready: false, reason: "Update the agent first: this version cannot check credentials" };
  if (r.lastKind !== "own") return { ready: false, reason: "Move the cluster to its own credential first" };
  if (r.agent.pinned) return { ready: false, reason: "AGENT_AUTH is set on the cluster; remove it to manage the mode here" };
  if ((r.hub?.credCalls || 0) < 1) return { ready: false, reason: "Waiting for the hub to call this agent" };
  if (!r.monitorSince) return { ready: false, reason: "Set the agent to Monitor first" };
  const hours = (now() - Date.parse(r.monitorSince)) / 3600_000;
  if (hours < GATE_HOURS) return { ready: false, reason: `Unlocks after ${GATE_HOURS} h clean in Monitor`, hours: Math.floor(hours * 10) / 10, remainingHours: Math.ceil(GATE_HOURS - hours) };
  return { ready: true, hours: Math.floor(hours) };
}

export function setDesiredMode(name, mode, by = null) {
  if (!AGENT_MODES.includes(mode)) throw Object.assign(new Error("mode must be off, monitor or enforce"), { status: 400 });
  const r = rec(name);
  if (!r) throw Object.assign(new Error("Unknown cluster"), { status: 404 });
  if (mode === "enforce") {
    const g = readiness(name);
    if (!g.ready) throw Object.assign(new Error(g.reason), { status: 409 });
  }
  const prev = r.desiredMode;
  r.desiredMode = mode;
  r.modeChangedAt = iso();
  r.modeBy = by;
  if (mode !== "enforce" && prev === "enforce") r.fallbackAt = null;
  saveState();
  recordEvent({ type: "mode", severity: mode === "off" ? "warn" : "info", title: `Agent login set to ${mode} · ${r.name}`, detail: mode === "enforce" ? `Gate passed: ${GATE_HOURS} h, no hub call refused` : "", cluster: r.name, user: by });
  return r;
}

/** Hub counted a credentialed call to this agent. */
export function noteHubCall(name) {
  const r = rec(name);
  if (!r) return;
  r.hub = r.hub || { credCalls: 0, refused: 0 };
  r.hub.credCalls = (r.hub.credCalls || 0) + 1;
  r.hub.lastCallAt = iso();
  if (r.hub.credCalls % 50 === 1) saveState();
}

/** An enforcing agent refused the hub even after a retry: fall back to Monitor. */
export function onHubCallRefused(name, path) {
  const r = rec(name);
  if (!r) return;
  r.hub = r.hub || { credCalls: 0, refused: 0 };
  r.hub.refused = (r.hub.refused || 0) + 1;
  r.hub.lastRefusedAt = iso();
  if (r.desiredMode === "enforce") {
    r.desiredMode = "monitor";
    r.fallbackAt = iso();
    r.monitorSince = null;
    recordEvent({ type: "fallback", severity: "critical", title: `Automatic fallback to Monitor · ${r.name}`, detail: `The agent refused the hub's call to ${path || "an endpoint"}. Nothing is blocked while this is looked at.`, cluster: r.name });
  }
  saveState();
}

// ─── Legacy agent endpoints (/api/agent/register, heartbeat, report …) ──────

export function legacyMode() { return _state.legacy?.mode === "enforce" ? "enforce" : "monitor"; }
export function setLegacyMode(mode, by = null) {
  if (!["monitor", "enforce"].includes(mode)) throw Object.assign(new Error("mode must be monitor or enforce"), { status: 400 });
  _state.legacy = { ...(_state.legacy || {}), mode, changedAt: iso(), by };
  saveState();
  recordEvent({ type: "mode", title: `Old agent endpoints set to ${mode}`, user: by });
}
export function noteLegacyUnauthenticated(path, client) {
  _state.legacy.lastUnauthAt = iso();
  recordEvent({ type: mode2type(), severity: legacyMode() === "enforce" ? "warn" : "info", title: legacyMode() === "enforce" ? "Blocked · old agent endpoint without a credential" : "Logged · old agent endpoint used without a credential", path, client });
  saveState();
}
function mode2type() { return legacyMode() === "enforce" ? "blocked" : "logged"; }
export function legacyUnauthCount24h() {
  const since = now() - 86400_000;
  let n = 0;
  for (const e of _events) if (e.title?.includes("old agent endpoint") && Date.parse(e.lastAt || e.at) >= since) n += e.count || 1;
  return n;
}

// ─── One-time codes ──────────────────────────────────────────────────────────

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I, L, O, U, 0, 1
function newCode() {
  const bytes = randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const normCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** kind: "join" (install file) or "credential" (raw credential for oc set data). */
export function createCode({ kind, cluster, platform = null, allowActions = false, apiUrl = "", by = null }) {
  if (!["join", "credential"].includes(kind)) throw new Error("bad code kind");
  if (!cluster) throw Object.assign(new Error("clusterName required"), { status: 400 });
  for (const [h, r] of _codes) if (r.expiresAt <= now()) _codes.delete(h);
  const code = newCode();
  const record = { kind, cluster: String(cluster).trim(), platform, allowActions: !!allowActions, apiUrl: String(apiUrl || ""), by, createdAt: now(), expiresAt: now() + CODE_TTL_MS };
  _codes.set(sha(normCode(code)), record);
  saveCodes();
  recordEvent({ type: "join", title: `${kind === "join" ? "Join" : "Credential"} code created · ${record.cluster}`, detail: `Valid ${Math.round(CODE_TTL_MS / 60000)} min, single use`, cluster: record.cluster, user: by });
  return { code, expiresAt: iso(record.expiresAt), ttlSeconds: Math.round(CODE_TTL_MS / 1000) };
}

/** Too many wrong codes from one client: refuse for a while. */
export function codeAttemptsBlocked(client) {
  const f = _codeFailures.get(client);
  return !!(f && f.until > now());
}

export function consumeCode(code, kind, cluster, client = "unknown") {
  const h = sha(normCode(code));
  const r = _codes.get(h);
  const ok = r && r.kind === kind && r.expiresAt > now() && lower(r.cluster) === lower(cluster);
  if (!ok) {
    const f = _codeFailures.get(client) || { n: 0, until: 0, first: now() };
    if (now() - f.first > 600_000) { f.n = 0; f.first = now(); }
    f.n += 1;
    if (f.n >= 20) f.until = now() + 600_000;
    _codeFailures.set(client, f);
    return null;
  }
  _codes.delete(h);
  saveCodes();
  recordEvent({ type: "join", title: `${kind === "join" ? "Join" : "Credential"} code used · ${r.cluster}`, detail: r.by ? `Created by ${r.by}` : "", cluster: r.cluster, client });
  return r;
}

// ─── Summary for the console ─────────────────────────────────────────────────

export function publicClusterView(r, extra = {}) {
  const g = readiness(r.name);
  return {
    name: r.name,
    createdAt: r.createdAt,
    pendingJoin: !!r.pendingJoin && !r.lastSeenAt,
    credential: r.credential ? { gen: r.credential.gen, issuedAt: r.credential.issuedAt, rotatedAt: r.credential.rotatedAt || null, revoked: !!r.credential.revoked, rotating: !!(r.credential.prevGen && !r.credential.prevRetired) } : null,
    credentialInUse: r.lastKind || "none",
    ownSeenAt: r.ownSeenAt || null,
    lastSeenAt: r.lastSeenAt || null,
    desiredMode: r.desiredMode || "monitor",
    modeChangedAt: r.modeChangedAt || null,
    fallbackAt: r.fallbackAt || null,
    monitorSince: r.monitorSince || null,
    agent: r.agent || null,
    hub: { credCalls: r.hub?.credCalls || 0, refused: r.hub?.refused || 0, lastRefusedAt: r.hub?.lastRefusedAt || null },
    readiness: g,
    gateHours: GATE_HOURS,
    ...extra,
  };
}

// test hook
export function _resetForTests(state = null, key = null) {
  _state = state || { clusters: {}, legacy: { mode: "monitor", since: iso() }, hubToken: null };
  _events = [];
  _codes.clear();
  _codeFailures.clear();
  if (key) { _key = key; _keySource = "env"; }
  _loaded = true;
}
