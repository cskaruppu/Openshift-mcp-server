/**
 * Centralized LLM client.
 *
 * Supports three providers — openai, anthropic, ollama — plus a "none" mode
 * for built-in analysis. Exposes three flavors of call:
 *
 *   callLLM({messages, tools}) → {text, toolCalls}
 *   callLLMStream({messages, onDelta, onToolCall}) → {text, toolCalls}
 *   classifyJSON({prompt, schemaHint}) → parsed object | null
 *
 * Any provider can be selected per-request by passing an `opts` object so the
 * dashboard's provider dropdown still works.
 */

import { Agent, ProxyAgent, fetch as undiciFetch } from "undici";
import { withLanDns } from "../utils/lan-dns.js";
import { recordEgress } from "./agent-context.js";
import { redactIfEnabled } from "./redaction.js";

let DEFAULT_PROVIDER = process.env.LLM_PROVIDER || "none";
let DEFAULT_API_URL = process.env.LLM_API_URL || "http://localhost:11434";
let DEFAULT_API_KEY = process.env.LLM_API_KEY || "";
let DEFAULT_MODEL = process.env.LLM_MODEL || "gpt-4";
let DEFAULT_AZURE_DEPLOYMENT = process.env.AZURE_OPENAI_DEPLOYMENT || "";
let DEFAULT_AZURE_API_VERSION = process.env.AZURE_OPENAI_API_VERSION || "2024-12-01-preview";

/**
 * Hydrate runtime LLM defaults from stored settings (DB/file). The settings
 * store is the single source of truth — env vars are only the bootstrap.
 * Without this, background LLM calls (upgrade analysis, proactive insights)
 * used env defaults: LLM_PROVIDER=azure with no LLM_API_URL fell back to
 * http://localhost:11434 → ECONNREFUSED on every call.
 */
export function setLLMDefaults({ provider, apiUrl, apiKey, model, azureDeployment, azureApiVersion } = {}) {
  if (provider) DEFAULT_PROVIDER = provider;
  if (apiUrl) DEFAULT_API_URL = apiUrl;
  if (apiKey) DEFAULT_API_KEY = apiKey;
  if (model) DEFAULT_MODEL = model;
  if (azureDeployment) DEFAULT_AZURE_DEPLOYMENT = azureDeployment;
  if (azureApiVersion) DEFAULT_AZURE_API_VERSION = azureApiVersion;
  console.log(`[llm] Runtime defaults hydrated: provider=${DEFAULT_PROVIDER}, url=${DEFAULT_API_URL ? DEFAULT_API_URL.replace(/\/+$/, "") : "(unset)"}, model=${DEFAULT_AZURE_DEPLOYMENT || DEFAULT_MODEL}`);
}

// "Route platform AI to the on-prem models" (Settings → Private AI): when on and an
// on-prem model is connected, every call that does not name a provider — AI Chat,
// incident analysis, VM assessment, background insights — goes to Private AI.
let _privateDefault = () => false;
export function setPrivateDefault(fn) { _privateDefault = typeof fn === "function" ? fn : () => false; }
/** Whether platform AI currently defaults to the on-prem models. */
export function privateDefaultActive() { try { return !!_privateDefault(); } catch { return false; } }
function defaultProvider() { try { if (_privateDefault()) return "private"; } catch { /* fall back */ } return DEFAULT_PROVIDER; }

const AZURE_USE_MANAGED_IDENTITY = process.env.AZURE_USE_MANAGED_IDENTITY === "true";
const AZURE_TENANT_ID = process.env.AZURE_TENANT_ID || "";
const AZURE_CLIENT_ID = process.env.AZURE_CLIENT_ID || "";

let _activeProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY
  || process.env.https_proxy || process.env.http_proxy || "";

if (_activeProxy) {
  console.error(`[llm] Using proxy for external LLM calls: ${_activeProxy}`);
}

function makeDispatcher(proxyUri) {
  if (proxyUri) {
    return new ProxyAgent({ uri: proxyUri, requestTls: { rejectUnauthorized: false } });
  }
  return new Agent({
    // Lab names (on-prem models exposed on another cluster) also resolve via SPOKE_DNS_SERVER.
    connect: withLanDns({ rejectUnauthorized: false, timeout: 30_000 }),
    bodyTimeout: 120_000,
    headersTimeout: 90_000,
    keepAliveTimeout: 10_000,
    pipelining: 0,
  });
}

let llmDispatcher = makeDispatcher(_activeProxy);
// In-cluster and private-network endpoints (the on-prem models on OpenShift AI)
// are never sent through the egress proxy: the proxy is for reaching cloud AI,
// and a proxy that sees an in-cluster URL either fails or hairpins the call.
const directDispatcher = makeDispatcher("");

/** True for hosts that must be reached directly: in-cluster names, private and loopback IPs, and NO_PROXY entries. */
export function bypassesProxy(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, ""); } catch { return false; }
  if (host === "localhost" || host === "::1" || /\.(svc|svc\.cluster\.local|cluster\.local|local)$/.test(host) || !host.includes(".")) return true;
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return true;
  }
  const np = (process.env.NO_PROXY || process.env.no_proxy || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return np.some((e) => e === "*" || host === e.replace(/^\./, "") || host.endsWith(e.startsWith(".") ? e : `.${e}`));
}

/**
 * Update the LLM egress proxy at runtime (e.g. from hub heartbeat).
 * Recreates the HTTP dispatcher so subsequent LLM calls route through
 * the new proxy.
 */
export function setLLMProxy(proxyUri) {
  if (!proxyUri || proxyUri === _activeProxy) return;
  _activeProxy = proxyUri;
  llmDispatcher = makeDispatcher(proxyUri);
  console.log(`[llm] Proxy updated at runtime: ${proxyUri}`);
}

export function getActiveProxy() {
  return _activeProxy;
}

let _relayUrl = "";

/**
 * Route all LLM calls through a hub relay endpoint instead of calling the
 * LLM provider directly. Spoke pods use this so they never need direct
 * network access to Azure/OpenAI — the hub (which has working egress)
 * makes the actual provider call.
 */
export function setLLMRelay(url) {
  if (!url) return;
  _relayUrl = url.replace(/\/+$/, "");
  console.log(`[llm] Relay mode enabled — LLM calls will route through: ${_relayUrl}`);
}

export function getLLMRelayUrl() {
  return _relayUrl;
}

const DNS_RETRY_CODES = new Set(["EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"]);
const MAX_RETRIES = 2;

async function llmFetch(url, opts, retries = MAX_RETRIES) {
  // The model endpoint is egress like any other, and the one every agent uses.
  // An agent whose manifest declares no model host and which is calling one is
  // worth knowing about. No-op outside an agent context.
  recordEgress(url);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await undiciFetch(url, { ...opts, dispatcher: bypassesProxy(url) ? directDispatcher : llmDispatcher });
    } catch (err) {
      const code = err.cause?.code || err.code || "";
      if (attempt < retries && DNS_RETRY_CODES.has(code)) {
        const delay = Math.min(2000 * Math.pow(2, attempt) + Math.random() * 1000, 15000);
        console.error(`[llm] Network error (${code}), retry ${attempt + 1}/${retries} in ${Math.round(delay)}ms`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
  }
}

export function llmEnabled(opts = {}) {
  const p = opts.provider || defaultProvider();
  return p && p !== "none";
}

export function getSupportedProviders() {
  return ["private", "openai", "azure", "anthropic", "ollama", "none"];
}

// ---------------------------------------------------------------------------
// Configured model endpoints only (OWASP API7 SSRF, LLM02). A model URL that
// arrives with a request is used only when it is one the hub has configured
// (Settings → LLM, the deployment's env, or a public provider endpoint).
// Anything else is ignored together with the key that came with it, so the
// stored key can never be sent to a server a caller picked.
// ---------------------------------------------------------------------------
const normEndpoint = (u) => String(u || "").trim().replace(/\/+$/, "").toLowerCase();
const _envEndpoints = new Set([
  process.env.LLM_API_URL, process.env.CHAT_DEEP_API_URL, process.env.PRIVATE_AI_LARGE_URL, process.env.PRIVATE_AI_SMALL_URL,
  process.env.AZURE_OPENAI_ENDPOINT, "https://api.openai.com", "https://api.openai.com/v1", "https://api.anthropic.com",
].filter(Boolean).map(normEndpoint));
let _storedEndpoints = new Set();
/** Called whenever the stored model settings are read or saved. */
export function setConfiguredEndpoints(urls = []) {
  _storedEndpoints = new Set(urls.filter(Boolean).map(normEndpoint));
}
export function endpointConfigured(u) {
  const n = normEndpoint(u);
  if (!n) return true;
  return n === normEndpoint(DEFAULT_API_URL) || _envEndpoints.has(n) || _storedEndpoints.has(n);
}
function noteIgnoredEndpoint(u) {
  let host = "";
  try { host = new URL(u).host; } catch { host = String(u).slice(0, 60); }
  console.warn(`[llm] Ignored a model endpoint that is not configured: ${host}`);
  import("./security/core.js").then((S) => S.recordEvent({ type: "ignored", severity: "warn", title: "Ignored · model endpoint that is not configured", detail: `${host} — the configured endpoint and key were used instead` })).catch(() => {});
}

function resolveOpts(opts = {}) {
  if (opts.apiUrl && !_relayUrl && !endpointConfigured(opts.apiUrl)) {
    noteIgnoredEndpoint(opts.apiUrl);
    opts = { ...opts, apiUrl: undefined, apiKey: undefined };
  }
  const resolved = {
    provider: opts.provider || defaultProvider(),
    apiUrl: opts.apiUrl || DEFAULT_API_URL,
    apiKey: opts.apiKey || DEFAULT_API_KEY,
    model: opts.model || DEFAULT_MODEL,
    maxTokens: opts.maxTokens || 2000,
    temperature: opts.temperature ?? 0.3,
    system: opts.system || null,
    tools: opts.tools || null,
    azureDeployment: opts.azureDeployment || opts.deployment || DEFAULT_AZURE_DEPLOYMENT,
    azureApiVersion: opts.azureApiVersion || opts.apiVersion || DEFAULT_AZURE_API_VERSION,
    maxRetries: opts.maxRetries ?? MAX_RETRIES,
    // Vision: [{ mediaType: "image/png", base64: "..." }] attached to the last user message.
    images: Array.isArray(opts.images) ? opts.images : null,
  };
  const urlSrc = opts.apiUrl ? "request" : "default";
  const keySrc = opts.apiKey ? "request" : "default";
  const keyOk = resolved.apiKey && !/^\*{2,}/.test(resolved.apiKey) && resolved.apiKey !== "configured";
  console.log(`[llm] resolveOpts: provider=${resolved.provider}, url=${resolved.apiUrl ? "✓" : "✗"}(${urlSrc}), key=${keyOk ? "✓" : "✗"}(${keySrc}), model=${resolved.azureDeployment || resolved.model}`);
  return resolved;
}

// ---------------------------------------------------------------------------
// Fail-fast config validation — runs BEFORE any network call.
//
// Without this, a provider with missing credentials silently falls back to
// the hardcoded Ollama dev default (http://localhost:11434) and dies ~30s
// later with a misleading ECONNREFUSED after 5 pointless retries. A config
// gap must surface instantly as a config error, never as a network error.
// ---------------------------------------------------------------------------
export class LLMConfigError extends Error {
  constructor(provider, missing) {
    super(`LLM provider "${provider}" is not configured — missing: ${missing.join(", ")}`);
    this.name = "LLMConfigError";
    this.llmConfigError = true;
    this.provider = provider;
    this.missing = missing;
  }
}

// The hardcoded dev fallback is an Ollama address. For cloud providers it can
// never be a real endpoint, so treat it the same as "no URL configured".
function isOllamaDefaultUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1):11434\/?$/.test((url || "").trim());
}

/**
 * Validate resolved opts for the selected provider. Throws LLMConfigError
 * listing every missing field. For openai/anthropic, an unset URL is healed
 * to the well-known public endpoint instead of failing.
 */
export function validateLLMConfig(o) {
  const missing = [];
  const url = (o.apiUrl || "").trim();
  switch (o.provider) {
    case "azure":
      if (!url || isOllamaDefaultUrl(url)) missing.push("endpoint URL");
      if (!o.apiKey && !AZURE_USE_MANAGED_IDENTITY && !o.azureManagedIdentity) missing.push("API key");
      if (!o.azureDeployment && !o.model) missing.push("deployment name");
      break;
    case "openai":
      if (!o.apiKey) missing.push("API key");
      if (!url || isOllamaDefaultUrl(url)) o.apiUrl = "https://api.openai.com";
      break;
    case "anthropic":
      if (!o.apiKey) missing.push("API key");
      if (!url || isOllamaDefaultUrl(url)) o.apiUrl = "https://api.anthropic.com";
      break;
    case "ollama":
      if (!url) missing.push("server URL");
      break;
    default:
      return o; // "none" / unknown — nothing to validate
  }
  if (missing.length) throw new LLMConfigError(o.provider, missing);
  return o;
}

// ---------------------------------------------------------------------------
// Hub relay — spoke pods call the hub's /api/llm/relay instead of Azure
// directly, because the hub has network egress and the spoke may not.
// ---------------------------------------------------------------------------
const _relayDispatcher = new Agent({
  connect: { rejectUnauthorized: false, timeout: 30_000 },
  bodyTimeout: 180_000,
  headersTimeout: 90_000,
});

async function callViaRelay(messages, opts) {
  const payload = {
    messages,
    provider: opts.provider,
    apiUrl: opts.apiUrl,
    apiKey: opts.apiKey,
    model: opts.model,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
    system: opts.system,
    azureDeployment: opts.azureDeployment,
    azureApiVersion: opts.azureApiVersion,
  };
  if (opts.tools && opts.tools.length) payload.tools = opts.tools;
  if (opts.images && opts.images.length) payload.images = opts.images;
  if (opts.conversationId) payload.conversationId = opts.conversationId;
  if (opts.metadata) payload.metadata = opts.metadata;
  if (opts.userId) payload.userId = opts.userId;
  if (opts.tier) payload.tier = opts.tier;
  const hubToken = process.env.HUB_API_TOKEN || process.env.MCP_API_TOKEN || "";
  const headers = { "Content-Type": "application/json" };
  if (hubToken) headers["Authorization"] = `Bearer ${hubToken}`;
  const t0 = Date.now();
  console.log(`[llm] Relay call → ${_relayUrl} (provider=${opts.provider}, model=${opts.azureDeployment || opts.model})`);
  let resp;
  try {
    resp = await undiciFetch(_relayUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      dispatcher: _relayDispatcher,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    const detail = err.cause?.code || err.cause?.message || err.message;
    console.error(`[llm] Relay call FAILED after ${Date.now() - t0}ms: ${detail}`);
    throw new Error(`LLM relay network error: ${detail} (relay: ${_relayUrl})`);
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    console.error(`[llm] Relay returned HTTP ${resp.status} in ${Date.now() - t0}ms: ${errText.slice(0, 200)}`);
    throw new Error(`LLM relay error: HTTP ${resp.status} ${errText.slice(0, 300)}`);
  }
  const json = await resp.json();
  console.log(`[llm] Relay response OK in ${Date.now() - t0}ms (${json.text ? json.text.length + " chars" : "no text"})`);
  return json;
}

// ---------------------------------------------------------------------------
/**
 * Token usage, in one shape, from any provider.
 *
 * This exists because the number was being fetched correctly and thrown away.
 * Providers return their response body as `raw`, and usage lives INSIDE it —
 * but both readers looked for `result.usage` at the top level, so every token
 * count in this product has been null since the day it was added. The console
 * rendered "2 calls" with no tokens beside it and looked like a provider
 * problem; it was a shape mismatch one level up.
 *
 * The second trap, which is why this is a function and not two lines: the
 * providers do not agree on field names. OpenAI and Azure report
 * prompt/completion/total; Anthropic reports input/output and no total at all.
 * Reading only the OpenAI shape would fix this for some deployments and leave
 * it silently broken for others — the worse outcome, because it would then
 * look fixed.
 *
 * Returns nulls rather than zeros when a provider reports nothing. A cost of
 * "0 tokens" is a claim; "not reported" is the truth, and the provenance
 * summary already distinguishes them.
 */
export function normaliseUsage(raw) {
  const u = raw?.usage || raw?.response?.usage || null;
  if (!u) return { promptTokens: null, completionTokens: null, totalTokens: null };

  // OpenAI / Azure / most OpenAI-compatible gateways.
  if (u.total_tokens != null || u.prompt_tokens != null) {
    const p = u.prompt_tokens ?? null, c = u.completion_tokens ?? null;
    return {
      promptTokens: p, completionTokens: c,
      totalTokens: u.total_tokens ?? (p != null && c != null ? p + c : null),
    };
  }
  // Anthropic — different names, and no total, so it is computed.
  if (u.input_tokens != null || u.output_tokens != null) {
    const p = u.input_tokens ?? null, c = u.output_tokens ?? null;
    return { promptTokens: p, completionTokens: c, totalTokens: p != null && c != null ? p + c : null };
  }
  return { promptTokens: null, completionTokens: null, totalTokens: null };
}

/**
 * Why the model stopped — and specifically, whether it was cut off.
 *
 * A truncated answer reads as a WRONG answer. It stops mid-command, somebody
 * copies half a manifest, and the conclusion is that the assistant is
 * unreliable rather than that the ceiling was too low. Nothing recorded this,
 * so there was no way to know how often it happened: the only symptom is a user
 * who quietly stops trusting the chat.
 *
 * The providers disagree on both the field and the vocabulary. OpenAI and Azure
 * put `finish_reason` on the choice ("stop" | "length" | "tool_calls" |
 * "content_filter"); Anthropic puts `stop_reason` on the message ("end_turn" |
 * "max_tokens" | "tool_use" | "stop_sequence"). Mapped here, once, so callers
 * ask one question.
 */
export function normaliseStopReason(raw) {
  const fr = raw?.choices?.[0]?.finish_reason || raw?.finish_reason || null;
  const sr = raw?.stop_reason || raw?.response?.stop_reason || null;
  const reason = fr || sr || null;
  if (!reason) return { reason: null, truncated: null, filtered: null };
  return {
    reason,
    // The one that matters. Null when unknown — an unrecorded stop reason is
    // not evidence that the answer was complete.
    truncated: reason === "length" || reason === "max_tokens",
    filtered: reason === "content_filter",
  };
}

/**
 * What a call cost, in money rather than tokens.
 *
 * Tokens are an engineering unit. A change board and a budget holder think in
 * currency, and "8,412 tokens" answers a question nobody asked. Prices move,
 * so they are configuration: MODEL_PRICING as JSON, keyed by a substring of the
 * model name, in units of currency per million tokens.
 *
 * An unpriced model returns null rather than zero — a cost of nothing is a
 * claim, and quietly pricing an unknown model at zero is how a spend report
 * ends up wrong in the safe-looking direction.
 */
export function modelPricing() {
  try {
    const raw = process.env.MODEL_PRICING;
    if (raw) {
      const t = JSON.parse(raw);
      // A configured table is the organisation's own rate card, which is the
      // only one that can be right — list price ignores enterprise agreements,
      // committed-use discounts and Azure PTU billing entirely.
      return { table: t, source: "configured", asOf: process.env.MODEL_PRICING_AS_OF || null };
    }
  } catch { /* a malformed override falls back to the defaults below */ }
  return {
    // Per MILLION tokens, in USD. Deliberately a small list rather than an
    // exhaustive one that rots — anything unlisted reports NO cost.
    table: {
      "gpt-4o-mini": { in: 0.15, out: 0.60 },
      "gpt-4o": { in: 2.50, out: 10.00 },
      "gpt-4.1-mini": { in: 0.40, out: 1.60 },
      "gpt-4.1": { in: 2.00, out: 8.00 },
      "claude-haiku": { in: 0.80, out: 4.00 },
      "claude-sonnet": { in: 3.00, out: 15.00 },
      "claude-opus": { in: 15.00, out: 75.00 },
    },
    source: "list-price",
    asOf: "2026-09-01",
  };
}

/**
 * What a call cost, WITH THE ARITHMETIC THAT PRODUCED IT.
 *
 * A number on a screen invites the question "how did you get that?", and a
 * cost figure that cannot answer it is worse than no cost figure — someone
 * will quote it in a budget conversation and be unable to defend it.
 *
 * So this returns the working, not just the total: which price entry matched,
 * the two rates, the two token counts, when the rates were last checked, and
 * whether they are the organisation's own rate card or published list price.
 * The console shows the total and can show the rest on demand.
 *
 * The honest caveats, stated rather than implied:
 *
 *   LIST PRICE IS NOT YOUR PRICE. Enterprise agreements, committed-use
 *   discounts and Azure provisioned throughput all change it, and this cannot
 *   see any of them. Set MODEL_PRICING to your own rate card and the label
 *   changes from "list price" to "your configured rates".
 *
 *   AN UNMATCHED MODEL COSTS NOTHING KNOWN, not nothing. A deployment named
 *   "prod-deployment-01" matches no entry, so it returns null and the console
 *   shows tokens without a figure — rather than a confident $0.00.
 */
export function estimateCost(model, promptTokens, completionTokens, prices = null) {
  if (!model || promptTokens == null || completionTokens == null) return null;
  const cfg = prices
    ? { table: prices, source: "supplied", asOf: null }
    : modelPricing();
  const key = Object.keys(cfg.table).find((k) => String(model).toLowerCase().includes(k.toLowerCase()));
  if (!key) return null;
  const p = cfg.table[key];
  const inUsd = (promptTokens / 1e6) * p.in;
  const outUsd = (completionTokens / 1e6) * p.out;
  const usd = Math.round((inUsd + outUsd) * 1e6) / 1e6;
  const money = (n) => `$${n < 0.01 ? n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") : n.toFixed(2)}`;
  return {
    usd, currency: "USD", model: key, matchedFrom: model,
    rateIn: p.in, rateOut: p.out,
    promptTokens, completionTokens,
    source: cfg.source, asOf: cfg.asOf,
    // The sentence someone reads when they ask where the number came from.
    basis: `${promptTokens.toLocaleString()} prompt tokens x $${p.in}/M + ${completionTokens.toLocaleString()} completion tokens x $${p.out}/M = ${money(usd)}`,
    caveat: cfg.source === "configured"
      ? `Priced with your configured rates for ${key}${cfg.asOf ? `, as of ${cfg.asOf}` : ""}.`
      : cfg.source === "list-price"
        ? `Priced at published list price for ${key} as of ${cfg.asOf}. It does not reflect any enterprise agreement, committed-use discount or provisioned-throughput billing — set MODEL_PRICING to your own rate card for an exact figure.`
        : `Priced with supplied rates for ${key}.`,
  };
}

// ---------------------------------------------------------------------------
// Private AI — LLM_PROVIDER=private routes each call to a model on the
// cluster's own GPUs (services/private-ai/router.js). The decision is made on
// the ORIGINAL text, so a secret is recognised before redaction masks it.
// ---------------------------------------------------------------------------
let _router = null;
async function routePrivate(o, original, messages, opts) {
  _router = _router || await import("./private-ai/router.js");
  const r = await _router.route(o, original, { useCase: opts?.metadata?.useCase || opts?.agentId || null, conversationId: opts?.conversationId || null,
    user: opts?.userId || opts?.metadata?.user || null });
  if (r.cleaned != null) {
    const idx = messages.map((m) => m.role).lastIndexOf("user");
    if (idx >= 0) messages = messages.map((m, i) => (i === idx ? { ...m, content: redactIfEnabled(r.cleaned) } : m));
  }
  return { o: r.o, routed: r.decision, messages };
}
function completePrivate(decision, info) {
  try { _router?.complete(decision, info); } catch { /* the call's own result is what matters */ }
}

// Non-streaming call — returns { text, toolCalls }
// ---------------------------------------------------------------------------
/**
 * The "deep" model for hard questions (root cause, upgrades, capacity), set on
 * the hub: CHAT_DEEP_PROVIDER, CHAT_DEEP_MODEL or CHAT_DEEP_AZURE_DEPLOYMENT,
 * CHAT_DEEP_API_URL, CHAT_DEEP_API_KEY (from a Secret). Null when not set, and
 * then deep questions use the normal model.
 */
export function deepTier(env = process.env) {
  if (!env.CHAT_DEEP_PROVIDER && !env.CHAT_DEEP_MODEL && !env.CHAT_DEEP_AZURE_DEPLOYMENT) return null;
  const o = {};
  if (env.CHAT_DEEP_PROVIDER) o.provider = env.CHAT_DEEP_PROVIDER;
  if (env.CHAT_DEEP_MODEL) o.model = env.CHAT_DEEP_MODEL;
  if (env.CHAT_DEEP_AZURE_DEPLOYMENT) o.azureDeployment = env.CHAT_DEEP_AZURE_DEPLOYMENT;
  if (env.CHAT_DEEP_API_URL) o.apiUrl = env.CHAT_DEEP_API_URL;
  if (env.CHAT_DEEP_API_KEY) o.apiKey = env.CHAT_DEEP_API_KEY;
  if (env.CHAT_DEEP_AZURE_API_VERSION) o.azureApiVersion = env.CHAT_DEEP_AZURE_API_VERSION;
  return o;
}
/** Behind a relay the hub picks the deep model; here it is applied in-process. */
function applyTier(opts) {
  if (opts.tier !== "deep" || _relayUrl) return opts;
  const d = deepTier();
  return d ? { ...opts, ...d } : opts;
}

let _airsMod = null;
/** The Prisma AIRS module when screening is on for this process (the hub), else null. */
async function airsFor() {
  if (_relayUrl) return null; // agents: the hub screens the relayed call
  try {
    _airsMod = _airsMod || await import("./security/airs.js");
    return _airsMod.airsActive() ? _airsMod : null;
  } catch { return null; }
}

export async function callLLM({ messages, ...opts }) {
  opts = applyTier(opts);
  const original = messages;
  messages = messages.map(m => ({ ...m, content: typeof m.content === "string" ? redactIfEnabled(m.content) : m.content }));
  let o = resolveOpts(opts);
  let routed = null;
  // Behind a hub relay, Private AI is routed by the hub (it has the models and keeps the
  // records); here it is only forwarded. Elsewhere it is routed in this process.
  const relayPrivate = !!_relayUrl && o.provider === "private";
  if (relayPrivate) o = { ...o, images: opts.images || o.images, conversationId: opts.conversationId, metadata: opts.metadata, userId: opts.userId };
  else if (o.provider === "private") ({ o, routed, messages } = await routePrivate(o, original, messages, opts));
  if (!relayPrivate) validateLLMConfig(o);
  let provider = o.provider;
  let model = o.azureDeployment || o.model || null;
  // Prisma AIRS runtime screening (hub only, when switched on in Settings → Security).
  const airs = await airsFor();
  const screenMeta = { model, user: opts.userId || null, where: opts.agentId ? `Agent ${opts.agentId}` : "" };
  if (airs) {
    const v = await airs.screenPrompt(messages, screenMeta);
    if (v.block) return { text: v.notice, toolCalls: [], blocked: true, servedModel: null, tier: opts.tier || "default" };
  }
  const t0 = Date.now();
  try {
    let result;
    if (_relayUrl) {
      result = await callViaRelay(messages, o);
    } else if (o.provider === "azure") result = await callAzureOpenAI(messages, o, false);
    else if (o.provider === "openai") result = await callOpenAI(messages, o, false);
    else if (o.provider === "anthropic") result = await callAnthropic(messages, o, false);
    else if (o.provider === "ollama") result = await callOllama(messages, o, false);
    else result = { text: "", toolCalls: [] };
    // Usage lives inside the provider's raw body, not beside it.
    _recordTelemetry({ provider, model, durationMs: Date.now() - t0, success: true, usage: normaliseUsage(result?.raw), stop: normaliseStopReason(result?.raw), conversationId: opts.conversationId, agentId: opts.agentId, agentVersion: opts.agentVersion });
    if (routed) completePrivate(routed, { ms: Date.now() - t0, ok: true, usage: normaliseUsage(result?.raw), toolCalls: result?.toolCalls, text: result?.text });
    if (airs && result?.text) {
      const v = await airs.screenResponse(messages, result.text, screenMeta);
      if (v.block) result = { ...result, text: v.notice, toolCalls: [], blocked: true };
    }
    if (result && typeof result === "object" && !result.servedModel) { result.servedModel = model; result.tier = opts.tier || "default"; }
    return result;
  } catch (err) {
    _recordTelemetry({ provider, model, durationMs: Date.now() - t0, success: false, errorClass: _classifyErr(err), conversationId: opts.conversationId, agentId: opts.agentId, agentVersion: opts.agentVersion, errMsg: err?.message });
    if (routed) completePrivate(routed, { ms: Date.now() - t0, ok: false, error: err?.message });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Streaming call — invokes `onDelta(text)` for each token chunk and
// `onToolCall(tc)` for tool-use blocks. Returns final aggregated result.
// When relay is active, streaming falls back to non-streaming via relay.
// ---------------------------------------------------------------------------
export async function callLLMStream({ messages, onDelta, onToolCall, ...opts }) {
  opts = applyTier(opts);
  const original = messages;
  messages = messages.map(m => ({ ...m, content: typeof m.content === "string" ? redactIfEnabled(m.content) : m.content }));
  let o = resolveOpts(opts);
  let routed = null;
  // Behind a hub relay, Private AI is routed by the hub (it has the models and keeps the
  // records); here it is only forwarded. Elsewhere it is routed in this process.
  const relayPrivate = !!_relayUrl && o.provider === "private";
  if (relayPrivate) o = { ...o, images: opts.images || o.images, conversationId: opts.conversationId, metadata: opts.metadata, userId: opts.userId };
  else if (o.provider === "private") ({ o, routed, messages } = await routePrivate(o, original, messages, opts));
  if (!relayPrivate) validateLLMConfig(o);
  const airs = await airsFor();
  const screenMeta = { model: o.azureDeployment || o.model || null, user: opts.userId || null, where: opts.agentId ? `Agent ${opts.agentId}` : "" };
  if (airs) {
    const v = await airs.screenPrompt(messages, screenMeta);
    if (v.block) {
      if (onDelta) onDelta(v.notice);
      return { text: v.notice, toolCalls: [], blocked: true, servedModel: null, tier: opts.tier || "default" };
    }
  }
  const t0 = Date.now();
  let firstTokenMs = null;
  const hooks = { onDelta: onDelta ? (d) => { if (firstTokenMs == null) firstTokenMs = Date.now() - t0; return onDelta(d); } : onDelta, onToolCall };
  let provider = o.provider;
  let model = o.azureDeployment || o.model || null;
  try {
    let result;
    if (_relayUrl) {
      result = await callViaRelay(messages, o);
      if (onDelta && result.text) onDelta(result.text);
    } else if (o.provider === "azure") result = await callAzureOpenAI(messages, o, true, hooks);
    else if (o.provider === "openai") result = await callOpenAI(messages, o, true, hooks);
    else if (o.provider === "anthropic") result = await callAnthropic(messages, o, true, hooks);
    else if (o.provider === "ollama") result = await callOllama(messages, o, true, hooks);
    else result = { text: "", toolCalls: [] };
    _recordTelemetry({ provider, model, durationMs: Date.now() - t0, success: true, usage: normaliseUsage(result?.raw), stop: normaliseStopReason(result?.raw), conversationId: opts.conversationId, agentId: opts.agentId, agentVersion: opts.agentVersion, streaming: true });
    if (routed) completePrivate(routed, { ms: Date.now() - t0, ok: true, usage: normaliseUsage(result?.raw), firstTokenMs, toolCalls: result?.toolCalls, text: result?.text });
    if (airs && result?.text) {
      // The text has already streamed; in Block mode the answer's tool calls are
      // dropped (nothing runs on its say-so) and a notice closes the answer.
      const v = await airs.screenResponse(messages, result.text, screenMeta);
      if (v.block) {
        if (onDelta) onDelta(`\n\n${v.notice}`);
        result = { ...result, toolCalls: [], blocked: true };
      }
    }
    if (result && typeof result === "object" && !result.servedModel) { result.servedModel = model; result.tier = opts.tier || "default"; }
    return result;
  } catch (err) {
    _recordTelemetry({ provider, model, durationMs: Date.now() - t0, success: false, errorClass: _classifyErr(err), conversationId: opts.conversationId, agentId: opts.agentId, agentVersion: opts.agentVersion, errMsg: err?.message, streaming: true });
    if (routed) completePrivate(routed, { ms: Date.now() - t0, ok: false, error: err?.message });
    throw err;
  }
}

// Lightweight telemetry hook — best-effort, never throws.
async function _recordTelemetry(params) {
  try {
    const ff = await import("./feature-flags.js");
    if (!ff.flags.pillar6Telemetry()) return;
    const tel = await import("./telemetry.js");
    // Read once, here, at the only boundary that records usage.
    let ambient = { agentId: null, agentVersion: null };
    try {
      const { currentAgent } = await import("./agent-context.js");
      ambient = currentAgent();
    } catch { /* no context — the call is recorded unattributed */ }
    tel.recordLLMCall({
      provider: params.provider,
      model: params.model,
      conversationId: params.conversationId,
      // Spend lands on the agent that caused it. An explicit agentId from the
      // caller wins; otherwise the ambient context set by whichever route is
      // being served supplies it, so a call site never has to know. Absent from
      // both means absent — recorded as NULL and reported as "not attributed",
      // never spread across the agents that did identify themselves, and never
      // guessed from whichever agent happens to be nearby.
      agentId: params.agentId || ambient.agentId,
      agentVersion: params.agentVersion || ambient.agentVersion,
      durationMs: params.durationMs,
      success: params.success,
      // recordLLMCall's documented contract is snake_case; normaliseUsage
      // speaks camelCase because that is what the AI-provenance metadata uses.
      // Mapped here, at the one boundary between them — passing the camelCase
      // object straight through recorded null tokens on every call, which is
      // why the audit trail's token column has always read "—".
      usage: params.usage ? {
        prompt_tokens: params.usage.promptTokens ?? null,
        completion_tokens: params.usage.completionTokens ?? null,
        total_tokens: params.usage.totalTokens ?? null,
      } : null,
      errorClass: params.errorClass,
      // Why it stopped, kept beside the call it describes. `truncated` is the
      // one worth counting: a cut-off answer reads as a wrong answer, and
      // nothing recorded it, so nobody could say how often it happened.
      metadata: (() => {
        const m = {};
        if (params.errMsg) m.error = String(params.errMsg).slice(0, 200);
        if (params.streaming) m.streaming = true;
        if (params.stop?.reason) {
          m.stop_reason = params.stop.reason;
          if (params.stop.truncated) m.truncated = true;
          if (params.stop.filtered) m.filtered = true;
        }
        return Object.keys(m).length ? m : null;
      })(),
    }).catch(() => {});
  } catch { /* telemetry unavailable */ }
}

function _classifyErr(err) {
  if (err?.llmConfigError) return "config";
  const msg = String(err?.message || err).toLowerCase();
  if (msg.includes("timeout") || msg.includes("etimedout")) return "timeout";
  if (msg.includes("rate") || msg.includes("429")) return "rate_limit";
  if (msg.includes("auth") || msg.includes("401") || msg.includes("403")) return "auth";
  if (msg.includes("network") || msg.includes("econnref") || msg.includes("enotfound")) return "network";
  if (msg.includes("500") || msg.includes("502") || msg.includes("503")) return "server";
  return "other";
}

// ---------------------------------------------------------------------------
// JSON classification helper — used by NLU→LLM fallback.
// ---------------------------------------------------------------------------
/**
 * classifyJSON, plus what the call actually cost.
 *
 * Callers that need to REPORT their AI usage — a migration assessment whose
 * evidence pack and change record must state which model was consulted and
 * what it cost — need more than the parsed object. This returns both.
 *
 * classifyJSON() below is this function with the metadata dropped, so there is
 * one parser and the two cannot drift.
 *
 * @returns {{data: object|null, meta: object}}
 *   meta: { ok, provider, model, promptTokens, completionTokens, totalTokens,
 *           durationMs, error }
 */
export async function classifyJSONWithMeta({ prompt, system, ...opts }) {
  const t0 = Date.now();
  // Resolved the same way callLLM resolves it, so the metadata names the model
  // that was actually used rather than the one that was asked for.
  const o = resolveOpts(opts);
  const base = {
    provider: o.provider || null,
    model: o.azureDeployment || o.model || null,
  };
  try {
    const r = await callLLM({
      messages: [{ role: "user", content: prompt }],
      system: system || "Respond ONLY with a JSON object. No prose.",
      temperature: 0,
      maxTokens: 400,
      ...opts,
    });
    const usage = normaliseUsage(r?.raw);
    const meta = {
      ok: true, ...base,
      ...usage,
      cost: estimateCost(base.model, usage.promptTokens, usage.completionTokens),
      durationMs: Date.now() - t0,
      error: null,
    };
    const text = (r.text || "").trim();
    // Strip ```json fences if present
    const unfenced = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    // A call that succeeded but returned unparseable text still COST something,
    // so the metadata is returned either way.
    if (start < 0 || end < 0) return { data: null, meta: { ...meta, error: "no JSON object in response" } };
    try {
      return { data: JSON.parse(unfenced.slice(start, end + 1)), meta };
    } catch (e) {
      return { data: null, meta: { ...meta, error: `unparseable JSON: ${e.message}` } };
    }
  } catch (err) {
    return {
      data: null,
      meta: { ok: false, ...base, promptTokens: null, completionTokens: null, totalTokens: null,
        durationMs: Date.now() - t0, error: _classifyErr(err) },
    };
  }
}

/** The parsed object, or null. The long-standing shape — unchanged. */
export async function classifyJSON(args) {
  return (await classifyJSONWithMeta(args)).data;
}

// ===========================================================================
// OpenAI (OpenAI + Azure + any OpenAI-compatible endpoint)
// ===========================================================================
// Attach vision images to the last user message in each provider's format.
function withImagesOpenAI(messages, images) {
  if (!images || !images.length) return messages;
  const copy = messages.slice();
  for (let i = copy.length - 1; i >= 0; i--) {
    if (copy[i].role === "user") {
      const text = typeof copy[i].content === "string" ? copy[i].content : "";
      copy[i] = { ...copy[i], content: [
        ...(text ? [{ type: "text", text }] : []),
        ...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mediaType};base64,${im.base64}` } })),
      ] };
      break;
    }
  }
  return copy;
}
function withImagesAnthropic(messages, images) {
  if (!images || !images.length) return messages;
  const copy = messages.slice();
  for (let i = copy.length - 1; i >= 0; i--) {
    if (copy[i].role === "user") {
      const text = typeof copy[i].content === "string" ? copy[i].content : "";
      copy[i] = { ...copy[i], content: [
        ...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.base64 } })),
        ...(text ? [{ type: "text", text }] : []),
      ] };
      break;
    }
  }
  return copy;
}

async function callOpenAI(messages, o, stream, hooks = {}) {
  const url = `${o.apiUrl.replace(/\/$/, "") || "https://api.openai.com"}/v1/chat/completions`;
  messages = withImagesOpenAI(messages, o.images);
  const body = {
    model: o.model,
    messages: o.system
      ? [{ role: "system", content: o.system }, ...messages]
      : messages,
    max_tokens: o.maxTokens,
    temperature: o.temperature,
    stream: !!stream,
  };
  // A streamed response carries no usage unless it is asked for, and without it
  // every streamed call recorded NULL tokens — which is nearly all of them,
  // because the chat UI streams. See the note on readUsageChunk().
  if (stream) body.stream_options = { include_usage: true };
  if (o.tools && o.tools.length) {
    body.tools = o.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    }));
  }
  let resp;
  try {
    resp = await llmFetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${o.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, o.maxRetries);
  } catch (fetchErr) {
    const cause = fetchErr.cause || {};
    const detail = cause.code || cause.message || fetchErr.message;
    throw new Error(`OpenAI network error: ${detail}`);
  }
  const contentType = resp.headers.get("content-type") || "";
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`OpenAI ${resp.status}: ${err.substring(0, 500)}`);
  }
  if (!stream && !contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
    const body = await resp.text();
    throw new Error(`OpenAI returned non-JSON (${contentType}). Response: ${body.substring(0, 300)}`);
  }
  if (!stream) {
    const data = await resp.json();
    const choice = data.choices?.[0];
    const text = choice?.message?.content || "";
    const toolCalls = (choice?.message?.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      arguments: safeJSON(tc.function?.arguments),
    }));
    return { text, toolCalls, raw: data };
  }
  // Streaming — parse SSE lines
  let text = "";
  const toolCalls = [];
  let usage = null;
  let finishReason = null;
  await readSSE(resp.body, (evt) => {
    if (evt === "[DONE]") return;
    let chunk;
    try { chunk = JSON.parse(evt); } catch { return; }
    if (chunk.usage) usage = chunk.usage;
    // Arrives on the last content chunk, before the usage chunk.
    if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    if (delta.content) {
      text += delta.content;
      hooks.onDelta?.(delta.content);
    }
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id, name: "", arguments: "" };
        if (tc.id) toolCalls[idx].id = tc.id;
        if (tc.function?.name) toolCalls[idx].name += tc.function.name;
        if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments;
      }
    }
  });
  const parsedCalls = toolCalls.filter(Boolean).map((tc) => ({
    id: tc.id,
    name: tc.name,
    arguments: safeJSON(tc.arguments),
  }));
  for (const tc of parsedCalls) hooks.onToolCall?.(tc);
  // `raw` is where normaliseUsage() looks, so shape it like the non-streaming
  // body and one extractor serves both paths.
  return { text, toolCalls: parsedCalls, raw: (usage || finishReason) ? { usage, finish_reason: finishReason } : null };
}

// ===========================================================================
// Azure Managed Identity token helper
// ===========================================================================
let _azureTokenCache = { token: null, expiresAt: 0 };

async function getAzureToken() {
  if (_azureTokenCache.token && Date.now() < _azureTokenCache.expiresAt - 60000) {
    return _azureTokenCache.token;
  }
  const scope = "https://cognitiveservices.azure.com/.default";
  const url = AZURE_CLIENT_ID
    ? `http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${encodeURIComponent(scope)}&client_id=${AZURE_CLIENT_ID}`
    : `http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${encodeURIComponent(scope)}`;

  const resp = await undiciFetch(url, {
    headers: { "Metadata": "true" },
    dispatcher: new Agent({ connect: { timeout: 5000 } }),
  });
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Azure managed identity token error ${resp.status}: ${err.substring(0, 200)}`);
  }
  const data = await resp.json();
  _azureTokenCache = {
    token: data.access_token,
    expiresAt: parseInt(data.expires_on, 10) * 1000,
  };
  return data.access_token;
}

// ===========================================================================
// Azure OpenAI
// ===========================================================================
async function callAzureOpenAI(messages, o, stream, hooks = {}) {
  const baseUrl = (o.apiUrl || "").replace(/\/$/, "");
  const deployment = o.azureDeployment || o.model || "gpt-4";
  const apiVersion = o.azureApiVersion || DEFAULT_AZURE_API_VERSION;
  const url = `${baseUrl}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
  messages = withImagesOpenAI(messages, o.images);

  const body = {
    messages: o.system
      ? [{ role: "system", content: o.system }, ...messages]
      : messages,
    max_tokens: o.maxTokens,
    temperature: o.temperature,
    stream: !!stream,
    // Stable seed helps Azure's automatic prompt caching match prefixes
    seed: 42,
  };
  // Same as OpenAI: a streamed response carries no usage unless asked.
  if (stream) body.stream_options = { include_usage: true };
  if (o.tools && o.tools.length) {
    body.tools = o.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    }));
  }
  let authHeaders;
  if (AZURE_USE_MANAGED_IDENTITY || o.azureManagedIdentity) {
    const token = await getAzureToken();
    authHeaders = { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" };
  } else {
    authHeaders = { "api-key": o.apiKey, "Content-Type": "application/json" };
  }

  let resp;
  try {
    resp = await llmFetch(url, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(body),
    }, o.maxRetries);
  } catch (fetchErr) {
    const cause = fetchErr.cause || {};
    const detail = cause.code || cause.message || fetchErr.message;
    throw new Error(`Azure OpenAI network error: ${detail} (URL: ${baseUrl})`);
  }
  const contentType = resp.headers.get("content-type") || "";
  if (resp.status === 429) {
    const retryAfter = resp.headers.get("retry-after") || "10";
    const delay = parseInt(retryAfter, 10) * 1000;
    console.warn(`[llm] Azure rate limited, retry after ${retryAfter}s`);
    await new Promise(r => setTimeout(r, delay));
    // Retry once
    return callAzureOpenAI(messages, { ...o, maxRetries: 0 }, stream, hooks);
  }
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Azure OpenAI ${resp.status}: ${err.substring(0, 500)} (URL: ${url})`);
  }
  if (!stream && !contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
    const body = await resp.text();
    throw new Error(`Azure OpenAI returned non-JSON (${contentType}). A proxy may be intercepting requests. Response: ${body.substring(0, 300)} (URL: ${url})`);
  }
  if (!stream) {
    const data = await resp.json();
    const choice = data.choices?.[0];
    const text = choice?.message?.content || "";
    const toolCalls = (choice?.message?.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      arguments: safeJSON(tc.function?.arguments),
    }));
    // Check Azure content safety filters
    const filterResults = data.choices?.[0]?.content_filter_results;
    if (filterResults) {
      const blocked = Object.entries(filterResults).filter(([_, v]) => v.filtered);
      if (blocked.length > 0) {
        console.warn(`[llm] Azure content filter blocked: ${blocked.map(([k]) => k).join(", ")}`);
        return { text: "I cannot provide that response due to content safety policies. Please rephrase your question.", toolCalls: [], filtered: true };
      }
    }
    return { text, toolCalls, raw: data };
  }
  // Streaming — Azure uses same SSE format as OpenAI
  let text = "";
  const toolCalls = [];
  let usage = null;
  let finishReason = null;
  await readSSE(resp.body, (evt) => {
    if (evt === "[DONE]") return;
    let chunk;
    try { chunk = JSON.parse(evt); } catch { return; }
    // The usage chunk arrives with an EMPTY choices array, so it has to be
    // read before the `!delta` guard below discards it.
    if (chunk.usage) usage = chunk.usage;
    // Arrives on the last content chunk, before the usage chunk.
    if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    if (delta.content) {
      text += delta.content;
      hooks.onDelta?.(delta.content);
    }
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id, name: "", arguments: "" };
        if (tc.id) toolCalls[idx].id = tc.id;
        if (tc.function?.name) toolCalls[idx].name += tc.function.name;
        if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments;
      }
    }
  });
  const parsedCalls = toolCalls.filter(Boolean).map((tc) => ({
    id: tc.id,
    name: tc.name,
    arguments: safeJSON(tc.arguments),
  }));
  for (const tc of parsedCalls) hooks.onToolCall?.(tc);
  return { text, toolCalls: parsedCalls, raw: (usage || finishReason) ? { usage, finish_reason: finishReason } : null };
}

// ===========================================================================
// Anthropic Claude
// ===========================================================================
async function callAnthropic(messages, o, stream, hooks = {}) {
  const url = `${o.apiUrl.replace(/\/$/, "") || "https://api.anthropic.com"}/v1/messages`;
  // Anthropic expects system separate and only user/assistant messages
  const amsgs = withImagesAnthropic(messages.filter((m) => m.role === "user" || m.role === "assistant"), o.images);

  // Use structured system format with cache_control for prompt caching.
  // Anthropic caches the system prompt prefix for 5 min, reducing input
  // token cost and first-token latency on subsequent requests.
  let systemPayload;
  if (o.system) {
    systemPayload = [{
      type: "text",
      text: o.system,
      cache_control: { type: "ephemeral" },
    }];
  }

  const body = {
    model: o.model && o.model !== "gpt-4" ? o.model : "claude-opus-4-7",
    system: systemPayload || undefined,
    messages: amsgs,
    max_tokens: o.maxTokens,
    temperature: o.temperature,
    stream: !!stream,
  };
  if (o.tools && o.tools.length) {
    body.tools = o.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema,
    }));
  }
  let resp;
  try {
    resp = await llmFetch(url, {
      method: "POST",
      headers: {
        "x-api-key": o.apiKey,
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    }, o.maxRetries);
  } catch (fetchErr) {
    const cause = fetchErr.cause || {};
    const detail = cause.code || cause.message || fetchErr.message;
    throw new Error(`Anthropic network error: ${detail}`);
  }
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Anthropic ${resp.status}: ${err.substring(0, 500)}`);
  }
  if (!stream) {
    const data = await resp.json();
    let text = "";
    const toolCalls = [];
    for (const block of data.content || []) {
      if (block.type === "text") text += block.text;
      if (block.type === "tool_use") {
        toolCalls.push({ id: block.id, name: block.name, arguments: block.input });
      }
    }
    return { text, toolCalls, raw: data };
  }
  // Streaming
  let text = "";
  const toolCalls = [];
  let currentTool = null;
  let currentToolJson = "";
  // Anthropic splits usage across two events and never repeats it: input_tokens
  // arrive on message_start, output_tokens on message_delta. Taking either one
  // alone would record half the call, so both are merged.
  const usage = {};
  let stopReason = null;
  await readSSE(resp.body, (evt) => {
    let chunk;
    try { chunk = JSON.parse(evt); } catch { return; }
    if (chunk.type === "message_start" && chunk.message?.usage) Object.assign(usage, chunk.message.usage);
    if (chunk.type === "message_delta" && chunk.usage) Object.assign(usage, chunk.usage);
    // Anthropic reports why it stopped on the same message_delta event.
    if (chunk.type === "message_delta" && chunk.delta?.stop_reason) stopReason = chunk.delta.stop_reason;
    if (chunk.type === "content_block_start" && chunk.content_block?.type === "tool_use") {
      currentTool = { id: chunk.content_block.id, name: chunk.content_block.name, arguments: null };
      currentToolJson = "";
    }
    if (chunk.type === "content_block_delta") {
      if (chunk.delta?.type === "text_delta") {
        text += chunk.delta.text;
        hooks.onDelta?.(chunk.delta.text);
      }
      if (chunk.delta?.type === "input_json_delta") {
        currentToolJson += chunk.delta.partial_json || "";
      }
    }
    if (chunk.type === "content_block_stop" && currentTool) {
      currentTool.arguments = safeJSON(currentToolJson);
      toolCalls.push(currentTool);
      hooks.onToolCall?.(currentTool);
      currentTool = null;
    }
  });
  return {
    text, toolCalls,
    raw: (Object.keys(usage).length || stopReason) ? { usage, stop_reason: stopReason } : null,
  };
}

// ===========================================================================
// Ollama (local)
// ===========================================================================
async function callOllama(messages, o, stream, hooks = {}) {
  const url = `${o.apiUrl.replace(/\/$/, "") || "http://localhost:11434"}/api/chat`;
  const body = {
    model: o.model && o.model !== "gpt-4" ? o.model : "llama3",
    messages: o.system
      ? [{ role: "system", content: o.system }, ...messages]
      : messages,
    stream: !!stream,
    options: { temperature: o.temperature },
  };
  if (o.tools && o.tools.length) {
    body.tools = o.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    }));
  }
  let resp;
  try {
    resp = await llmFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, o.maxRetries);
  } catch (fetchErr) {
    const cause = fetchErr.cause || {};
    const detail = cause.code || cause.message || fetchErr.message;
    throw new Error(`Ollama network error: ${detail}`);
  }
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Ollama ${resp.status}: ${err.substring(0, 500)}`);
  }
  if (!stream) {
    const data = await resp.json();
    const text = data.message?.content || "";
    const toolCalls = (data.message?.tool_calls || []).map((tc) => ({
      id: tc.id || `ollama-${Math.random().toString(36).slice(2, 8)}`,
      name: tc.function?.name,
      arguments: tc.function?.arguments,
    }));
    return { text, toolCalls, raw: data };
  }
  // Streaming — Ollama emits NDJSON
  let text = "";
  const toolCalls = [];
  // Ollama reports counts on its final chunk under its own names. Mapped to
  // the OpenAI shape here so normaliseUsage() needs no third branch.
  let usage = null;
  let doneReason = null;
  await readNDJSON(resp.body, (chunk) => {
    if (chunk.done && chunk.done_reason) doneReason = chunk.done_reason;
    if (chunk.done && (chunk.prompt_eval_count != null || chunk.eval_count != null)) {
      const p = chunk.prompt_eval_count ?? null, c = chunk.eval_count ?? null;
      usage = { prompt_tokens: p, completion_tokens: c, total_tokens: p != null && c != null ? p + c : null };
    }
    if (chunk.message?.content) {
      text += chunk.message.content;
      hooks.onDelta?.(chunk.message.content);
    }
    if (chunk.message?.tool_calls) {
      for (const tc of chunk.message.tool_calls) {
        toolCalls.push({
          id: tc.id || `ollama-${Math.random().toString(36).slice(2, 8)}`,
          name: tc.function?.name,
          arguments: tc.function?.arguments,
        });
        hooks.onToolCall?.(toolCalls[toolCalls.length - 1]);
      }
    }
  });
  // Ollama says "length" as `done_reason: "length"` too, so it maps straight on.
  return { text, toolCalls, raw: (usage || doneReason) ? { usage, finish_reason: doneReason } : null };
}

// ---------------------------------------------------------------------------
// Fallback chain — tries providers in order until one succeeds
// ---------------------------------------------------------------------------
const LLM_SETTINGS_PATH = process.env.LLM_SETTINGS_PATH || "/data/mcp-llm-settings.json";

async function loadFallbackChain() {
  try {
    const { loadState } = await import("../utils/state-store.js");
    const settings = await loadState("llm_settings", LLM_SETTINGS_PATH);
    return settings?.fallbackChain || null;
  } catch {
    return null;
  }
}

async function loadProviderSettings() {
  try {
    const { loadState } = await import("../utils/state-store.js");
    const settings = await loadState("llm_settings", LLM_SETTINGS_PATH);
    return settings?.providers || {};
  } catch {
    return {};
  }
}

/**
 * Call LLM with automatic fallback through a chain of providers.
 *
 * Tries the primary provider first, then falls back through the configured
 * chain (from /tmp/mcp-llm-settings.json) on network/auth/rate-limit errors.
 *
 * @param {object} opts - Same opts as callLLM, plus `messages`
 * @returns {{ text, toolCalls, provider: string, fallback: boolean }}
 */
export async function callLLMWithFallback({ messages, ...opts }) {
  const o = resolveOpts(opts);
  const chain = await loadFallbackChain() || [o.provider, "none"];
  const providerSettings = await loadProviderSettings();

  // Ensure primary provider is first
  const orderedChain = [o.provider, ...chain.filter((p) => p !== o.provider)];
  // Deduplicate
  const seen = new Set();
  const uniqueChain = orderedChain.filter((p) => {
    if (seen.has(p)) return false;
    seen.add(p);
    return true;
  });

  let lastError = null;
  for (let i = 0; i < uniqueChain.length; i++) {
    const provider = uniqueChain[i];
    if (provider === "none") {
      return { text: "", toolCalls: [], provider: "none", fallback: i > 0 };
    }

    // Build opts for this provider from saved settings or request opts
    const pSettings = providerSettings[provider] || {};
    const callOpts = {
      ...opts,
      provider,
      apiKey: i === 0 ? (opts.apiKey || pSettings.apiKey || "") : (pSettings.apiKey || ""),
      apiUrl: i === 0 ? (opts.apiUrl || pSettings.apiUrl || "") : (pSettings.apiUrl || ""),
      model: i === 0 ? (opts.model || pSettings.model || "") : (pSettings.model || ""),
    };

    try {
      console.error(`[llm-fallback] Trying provider: ${provider}${i > 0 ? " (fallback)" : ""}`);
      const result = await callLLM({ messages, ...callOpts });
      return { ...result, provider, fallback: i > 0 };
    } catch (err) {
      lastError = err;
      console.error(`[llm-fallback] Provider ${provider} failed: ${err.message}`);
      // Only fallback on network, auth, or rate-limit errors
      const status = err.message?.match(/\b(401|403|429|500|502|503|504|ECONNREFUSED|ENOTFOUND|ETIMEDOUT)\b/);
      if (!status && i === 0) {
        // Not a fallback-worthy error on primary — rethrow
        throw err;
      }
    }
  }

  throw lastError || new Error("All LLM providers in fallback chain failed");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function safeJSON(s) {
  if (typeof s !== "string") return s;
  try { return JSON.parse(s); } catch { return s; }
}

async function readSSE(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const CHUNK_TIMEOUT_MS = 90_000;
  while (true) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("LLM stream stalled — no data received for 90s")), CHUNK_TIMEOUT_MS);
    });
    let result;
    try {
      result = await Promise.race([reader.read(), timeout]);
    } finally {
      clearTimeout(timer);
    }
    const { value, done } = result;
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const lines = block.split("\n");
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const payload = line.slice(6).trim();
          if (payload) onEvent(payload);
        }
      }
    }
  }
}

async function readNDJSON(body, onChunk) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try { onChunk(JSON.parse(line)); } catch {}
    }
  }
}
