/**
 * Prisma AIRS runtime screening (optional, off by default).
 *
 * Every model call the hub makes passes through llm.js, including calls the
 * cluster agents send through the hub's relay, so screening at that one point
 * covers the whole platform. The prompt is checked before the model sees it
 * and the answer after it comes back, using Prisma AIRS AI Runtime API
 * Intercept (POST <endpoint>/v1/scan/sync/request, header x-pan-token).
 *
 *   off      — nothing is sent to Prisma AIRS
 *   monitor  — every verdict is recorded; nothing is stopped
 *   block    — a prompt flagged "block" never reaches the model; a flagged
 *              answer is replaced (streamed answers are already on screen, so
 *              they are recorded and any tool calls in them are dropped)
 *
 * If Prisma AIRS does not answer in time, failMode decides: "allow" (default)
 * lets the call go on and records it; "block" stops it (Block mode only).
 */
import { randomUUID } from "node:crypto";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { kvGet, kvSet } from "../../utils/kv-store.js";
import { IS_HUB, recordEvent } from "./core.js";

export const BLOCK_NOTICE = "This request was stopped by the AI security policy (Prisma AIRS). Rephrase it, or ask an administrator to review the security event.";
const UNREACHABLE_NOTICE = "This request was stopped because the AI security service (Prisma AIRS) could not check it in time. Try again shortly.";

let _cfg = { mode: "off", endpoint: "", apiKey: "", profile: "", failMode: "allow", timeoutMs: 2000, appName: "tcs-agentic-ai" };
let _loaded = false;
const _stats = { scanned: 0, flagged: 0, blocked: 0, errors: 0, lastError: null, lastScanAt: null, lastVerdict: null };
let _dispatcher;

export async function loadAirs() {
  if (!IS_HUB || _loaded) return;
  try { const s = await kvGet("security.airs"); if (s && typeof s === "object") _cfg = { ..._cfg, ...s }; } catch { /* defaults */ }
  _loaded = true;
}

const configured = () => !!(_cfg.endpoint && _cfg.apiKey && _cfg.profile);
export function airsActive() { return IS_HUB && _loaded && _cfg.mode !== "off" && configured(); }

export function airsPublic() {
  return {
    mode: _cfg.mode, endpoint: _cfg.endpoint, profile: _cfg.profile, failMode: _cfg.failMode, timeoutMs: _cfg.timeoutMs,
    apiKey: _cfg.apiKey ? `••••••••${_cfg.apiKey.slice(-4)}` : "",
    configured: configured(), active: airsActive(), stats: { ..._stats },
  };
}

const masked = (k) => !k || /^[•*]{2,}/.test(k);

export async function saveAirs(body = {}, by = null) {
  const next = { ..._cfg };
  if (body.mode !== undefined) {
    if (!["off", "monitor", "block"].includes(body.mode)) throw Object.assign(new Error("mode must be off, monitor or block"), { status: 400 });
    next.mode = body.mode;
  }
  if (body.failMode !== undefined) {
    if (!["allow", "block"].includes(body.failMode)) throw Object.assign(new Error("failMode must be allow or block"), { status: 400 });
    next.failMode = body.failMode;
  }
  if (body.endpoint !== undefined) {
    const e = String(body.endpoint || "").trim().replace(/\/+$/, "");
    if (e && !/^https:\/\/[^\s/]+/i.test(e)) throw Object.assign(new Error("The endpoint must be an https:// URL"), { status: 400 });
    // A stored key is never sent to a new address without being entered again.
    if (e !== _cfg.endpoint && _cfg.apiKey && masked(body.apiKey)) throw Object.assign(new Error("Re-enter the API key when changing the endpoint"), { status: 400 });
    next.endpoint = e;
  }
  if (body.apiKey !== undefined && !masked(body.apiKey)) next.apiKey = String(body.apiKey).trim();
  if (body.profile !== undefined) next.profile = String(body.profile || "").trim().slice(0, 120);
  if (body.timeoutMs !== undefined) next.timeoutMs = Math.min(10_000, Math.max(500, Number(body.timeoutMs) || 2000));
  if (next.mode !== "off" && !(next.endpoint && next.apiKey && next.profile)) throw Object.assign(new Error("Endpoint, API key and AI security profile are needed before Monitor or Block"), { status: 400 });
  const modeChanged = next.mode !== _cfg.mode;
  _cfg = next;
  await kvSet("security.airs", _cfg);
  recordEvent({ type: "config", severity: _cfg.mode === "off" && modeChanged ? "warn" : "info", title: `Prisma AIRS screening ${modeChanged ? `set to ${_cfg.mode}` : "settings saved"}`, user: by });
  return airsPublic();
}

function scanUrl() {
  const e = _cfg.endpoint.replace(/\/+$/, "");
  return /\/v1\/scan\/sync\/request$/.test(e) ? e : `${e}/v1/scan/sync/request`;
}
function dispatcher() {
  if (_dispatcher !== undefined) return _dispatcher;
  const p = process.env.HTTPS_PROXY || process.env.https_proxy || "";
  _dispatcher = p ? new ProxyAgent(p) : null;
  return _dispatcher;
}

async function scan({ prompt, response, model, user }) {
  const content = {};
  if (prompt) content.prompt = String(prompt).slice(0, 60_000);
  if (response) content.response = String(response).slice(0, 60_000);
  const body = {
    tr_id: randomUUID(),
    ai_profile: { profile_name: _cfg.profile },
    metadata: { app_name: _cfg.appName, app_user: String(user || "agentic-ai").slice(0, 100), ai_model: String(model || "unknown").slice(0, 100) },
    contents: [content],
  };
  const opts = {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-pan-token": _cfg.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(_cfg.timeoutMs || 2000),
  };
  const d = dispatcher();
  if (d) opts.dispatcher = d;
  const r = await undiciFetch(scanUrl(), opts);
  const text = await r.text();
  if (!r.ok) throw new Error(`Prisma AIRS answered HTTP ${r.status}${text ? `: ${text.slice(0, 160)}` : ""}`);
  let j = {};
  try { j = JSON.parse(text); } catch { throw new Error("Prisma AIRS returned a non-JSON answer"); }
  _stats.scanned++;
  _stats.lastScanAt = new Date().toISOString();
  const v = { action: j.action || "allow", category: j.category || null, promptDetected: j.prompt_detected || null, responseDetected: j.response_detected || null, reportId: j.report_id || null, scanId: j.scan_id || null };
  _stats.lastVerdict = { action: v.action, category: v.category, at: _stats.lastScanAt };
  return v;
}

const detected = (o) => (o && typeof o === "object" ? Object.entries(o).filter(([, x]) => x === true).map(([k]) => k) : []);

function lastUserText(messages) {
  for (let i = (messages?.length || 0) - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) return m.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n");
  }
  return "";
}

async function verdict(kind, args, meta) {
  try {
    const v = await scan(args);
    if (v.action !== "block") return { block: false };
    _stats.flagged++;
    const block = _cfg.mode === "block";
    if (block) _stats.blocked++;
    const what = detected(kind === "prompt" ? v.promptDetected : v.responseDetected);
    recordEvent({
      type: block ? "blocked" : "logged", severity: "warn",
      title: `${block ? "Blocked" : "Flagged"} by Prisma AIRS · ${kind === "prompt" ? "prompt" : "model answer"}`,
      detail: `${what.length ? `Detected: ${what.join(", ")}. ` : ""}${v.category ? `Category ${v.category}. ` : ""}${v.reportId ? `Report ${v.reportId}. ` : ""}${meta?.where || ""}`.trim(),
      user: meta?.user || null,
    });
    return { block, notice: BLOCK_NOTICE };
  } catch (err) {
    _stats.errors++;
    _stats.lastError = { message: err.message, at: new Date().toISOString() };
    const block = _cfg.mode === "block" && _cfg.failMode === "block";
    recordEvent({ type: block ? "blocked" : "logged", severity: "warn", title: `Prisma AIRS did not answer · ${block ? "call stopped" : "call allowed"}`, detail: err.message, user: meta?.user || null });
    return { block, notice: UNREACHABLE_NOTICE };
  }
}

const textOf = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p?.text || (typeof p?.content === "string" ? p.content : ""))).join("\n") : "";
/**
 * What goes to the scan: the user's latest message plus every tool result the
 * model is about to read after it. Pod logs, events and ConfigMaps are written
 * by workloads, so planted text there is an indirect prompt injection
 * (OWASP LLM01, MITRE ATLAS AML.T0051.001) and is screened like the prompt.
 */
function promptForScan(messages) {
  const list = Array.isArray(messages) ? messages : [];
  // Anthropic-style tool results arrive as "user" turns made only of tool_result blocks.
  const onlyToolResults = (m) => Array.isArray(m?.content) && m.content.length > 0 && m.content.every((b) => b?.type === "tool_result");
  let i = list.length - 1;
  while (i >= 0 && (list[i]?.role !== "user" || onlyToolResults(list[i]))) i--;
  const parts = [i >= 0 ? textOf(list[i].content) : ""];
  for (let j = Math.max(i + 1, 0); j < list.length; j++) {
    const m = list[j];
    if (m?.role === "tool" || m?.role === "function") parts.push(textOf(m.content));
    else if (Array.isArray(m?.content)) for (const b of m.content) if (b?.type === "tool_result") parts.push(textOf(b.content));
  }
  return parts.filter(Boolean).join("\n\n--- tool result ---\n").slice(0, 60_000);
}

export async function screenPrompt(messages, meta = {}) {
  if (!airsActive()) return { block: false };
  const prompt = promptForScan(messages);
  if (!prompt) return { block: false };
  return verdict("prompt", { prompt, model: meta.model, user: meta.user }, meta);
}

export async function screenResponse(messages, responseText, meta = {}) {
  if (!airsActive() || !responseText) return { block: false };
  return verdict("response", { prompt: lastUserText(messages), response: responseText, model: meta.model, user: meta.user }, meta);
}

/** Settings → Test connection: one harmless prompt. */
export async function testAirs() {
  if (!configured()) throw Object.assign(new Error("Enter the endpoint, API key and AI security profile first"), { status: 400 });
  const t0 = Date.now();
  const v = await scan({ prompt: "Connection test from TCS Agentic AI: list the namespaces on this cluster.", model: "connection-test", user: "connection-test" });
  return { ok: true, ms: Date.now() - t0, action: v.action, category: v.category };
}
