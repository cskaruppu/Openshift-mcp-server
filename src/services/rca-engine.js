/**
 * Root cause engine: which model works out an incident's root cause, per cluster.
 *
 *   auto    (default) Private AI Factory first; Azure OpenAI when the private
 *           model is unavailable, fails, or its RCA scores below 80
 *   azure   Azure OpenAI (the deep deployment when CHAT_DEEP_* is Azure)
 *   private the models on your own GPUs (Private AI Factory)
 *
 * Evidence is collected and checked the same way whichever model answers.
 * PCI / restricted namespaces never leave the network (private only), and
 * anything sent to Azure has secrets, tokens and IP addresses masked.
 */
import { clusterKey } from "../utils/cluster-id.js";

export const ENGINES = ["auto", "azure", "private"];
export const DEFAULTS = Object.freeze({ engine: "auto", restrictedPrivate: true, secondOpinion: true, deepForSev1: false, autoThreshold: 80 });
const KEY = "rca_engine";
let _store = null, _mem = null;
export function configureRcaEngine({ store } = {}) { _store = store || null; _mem = null; }
export function _resetRcaEngine() { _store = null; _mem = null; }

async function all() {
  if (_mem) return _mem;
  try { _mem = (await _store?.get(KEY)) || {}; } catch { _mem = {}; }
  return _mem;
}
export async function getSettings(cluster = "local") { return { ...DEFAULTS, ...((await all())[clusterKey(cluster)] || {}) }; }
export async function saveSettings(cluster, patch = {}) {
  const cur = await getSettings(cluster);
  const next = { ...cur };
  if (patch.engine != null) { if (!ENGINES.includes(patch.engine)) throw Object.assign(new Error(`engine must be one of ${ENGINES.join(", ")}`), { status: 400 }); next.engine = patch.engine; }
  for (const k of ["restrictedPrivate", "secondOpinion", "deepForSev1"]) if (patch[k] != null) next[k] = !!patch[k];
  if (patch.autoThreshold != null) next.autoThreshold = Math.max(50, Math.min(95, Number(patch.autoThreshold) || 80));
  const m = await all(); m[clusterKey(cluster)] = next; _mem = m;
  try { await _store?.set(KEY, m); } catch { /* memory only */ }
  return next;
}

/* ───────── which models are there ───────── */

let _azure = async () => null, _private = () => [];
/** index.js tells us how to reach Azure OpenAI and the private models. */
export function setProviders({ azure, privateModels } = {}) { if (azure) _azure = azure; if (privateModels) _private = privateModels; }

/** { azure: {ok, model}, private: {ok, model, count} } */
export async function availability() {
  let az = null;
  try { az = await _azure(); } catch { az = null; }
  let pm = [];
  try { pm = (await _private()) || []; } catch { pm = []; }
  const large = pm.find((m) => m.role === "large") || pm[0];
  return {
    azure: { ok: !!az, model: az ? (az.azureDeployment || az.model || "Azure OpenAI") : null },
    private: { ok: pm.length > 0, model: large ? (large.model || large.label) : null, count: pm.length },
  };
}

/** LLM options for an engine (passed to classifyJSON). Null when not available. */
export async function optsFor(engine) {
  if (engine === "private") return (await availability()).private.ok ? { provider: "private" } : null;
  if (engine === "azure") { const az = await _azure(); return az ? { ...az, provider: "azure", tier: undefined } : null; }
  return null;
}

/**
 * The engines to try, in order, for one incident.
 * restricted: the namespace holds PCI / restricted data → private only.
 */
export function plan(settings, { restricted = false, severity = null, avail = { azure: { ok: true }, private: { ok: true } } } = {}) {
  const s = { ...DEFAULTS, ...settings };
  let order;
  if (restricted && s.restrictedPrivate) order = ["private"];
  else if (s.engine === "azure") order = ["azure"];
  else if (s.engine === "private") order = ["private"];
  else order = s.deepForSev1 && severity === "SEV-1" ? ["azure", "private"] : ["private", "azure"];
  const usable = order.filter((e) => avail[e]?.ok);
  return { order: usable, wanted: order, restricted: !!(restricted && s.restrictedPrivate), threshold: s.autoThreshold, auto: s.engine === "auto", secondOpinion: s.secondOpinion };
}

/** Mask what must not leave the network: secrets/tokens (redaction rules) and IP addresses. */
export function maskForExternal(text, redact = (t) => t) {
  return redact(String(text || ""))
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "[ip]")
    .replace(/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/g, "[token]")
    .replace(/\b(sha256~[A-Za-z0-9_-]{20,})\b/g, "[token]");
}

/** Do two root causes say the same thing? (same category, or most of the same key words) */
export function agree(a, b) {
  if (!a || !b) return true;
  if (a.category && b.category && a.category === b.category) return true;
  const words = (t) => new Set(String(t || "").toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || []);
  const x = words(a.rootCause), y = words(b.rootCause);
  if (!x.size || !y.size) return true;
  let common = 0; for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size) >= 0.4;
}
