/**
 * Log template mining (the Drain algorithm, as in Drain3) — turns thousands of
 * log lines into a few dozen templates, with the variable parts (IPs, IDs,
 * numbers) replaced by <*>:
 *
 *   "GetCartAsync called with userId=8f1c…e2 failed after 5003 ms"
 *   → "GetCartAsync called with userId=<*> failed after <*> ms"
 *
 * Used three ways:
 *   1. root cause evidence — which templates are new or surging during an
 *      incident, compared with the workload's baseline, and in which order
 *      they started;
 *   2. SOP retrieval — a third ranking signal next to keywords and meaning:
 *      an SOP that lists the incident's template as a known log signature;
 *   3. SOP signatures — templates written in an SOP's Symptoms section, or
 *      learned from verified fixes (approved by a person before use).
 *
 * Privacy: variables are masked before anything is stored; only templates and
 * counts are sent to a model, never raw log lines.
 *
 * Drain: a fixed-depth parse tree (length → first tokens → clusters); a line
 * joins the most similar cluster above a similarity threshold, and positions
 * that differ become <*>. Defaults match Drain3 (depth 4, sim 0.4, 100 children).
 */
import { createHash } from "node:crypto";

export const WILD = "<*>";

/* ───────────── masking ───────────── */

const MASKS = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, WILD],             // ISO timestamps
  [/\b(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.,]\d+)?\b/g, WILD],                                           // clock times
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, WILD],                            // UUIDs
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, WILD],                             // JWTs
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, WILD],                                                                  // IPv4
  [/\b[0-9a-f:]{2,}:[0-9a-f:]{2,}:[0-9a-f]{1,4}\b/gi, WILD],                                              // IPv6-ish
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, WILD],                                                                 // emails
  [/\b(?:0x)?[0-9a-f]{12,}\b/gi, WILD],                                                                    // long hex ids / hashes
  [/(?<![A-Za-z])[-+]?\d+(?:\.\d+)?(?:ms|s|m|h|mi|gi|ki|b|kb|mb|gb|%)?(?![A-Za-z])/gi, WILD],              // numbers (with units)
];

/** Mask the variable parts of one line. */
export function maskLine(line = "") {
  let s = String(line);
  // key=value where the value carries digits (ids, pod names): keep the key, mask the value.
  s = s.replace(/([A-Za-z_][\w.-]*=)([A-Za-z0-9_.\/-]*\d[A-Za-z0-9_.\/-]*)/g, (_m, k) => `${k}${WILD}`);
  for (const [re, to] of MASKS) s = s.replace(re, to);
  // Placeholders left by secret masking (SOP text, redaction) are variables too.
  s = s.replace(/\[(?:ip|token|masked|private key|REDACTED)\]/gi, WILD);
  // A token made only of variables and separators ("<*>:<*>", "<*>/<*>") is one variable.
  s = s.split(/\s+/).map((t) => (/^(?:<\*>[:/._-]?)+$/.test(t) ? WILD : t)).join(" ");
  return s.replace(/(<\*>)(?:[\s,]*<\*>)+/g, WILD).replace(/\s+/g, " ").trim();
}

/** Split a Kubernetes log line ("<RFC3339> message" with timestamps=true) into time and message. */
export function splitTimestamp(line = "") {
  const m = String(line).match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/);
  return m ? { at: Date.parse(m[1]), msg: m[2] } : { at: null, msg: String(line) };
}

/* ───────────── Drain ───────────── */

const tokensOf = (s) => s.split(/\s+/).filter(Boolean);
const hasDigit = (t) => /\d/.test(t);

function similarity(tpl, toks) {
  let same = 0, params = 0;
  for (let i = 0; i < tpl.length; i++) {
    if (tpl[i] === WILD) { params++; continue; }
    if (tpl[i] === toks[i]) same++;
  }
  return { sim: same / tpl.length, params };
}

/**
 * A Drain miner. add(line) returns the cluster the line joined.
 * Options: depth (4), sim (0.4), maxChildren (100), maxClusters (1000).
 */
export function createMiner({ depth = 4, sim = 0.4, maxChildren = 100, maxClusters = 1000 } = {}) {
  const root = new Map();
  const clusters = [];
  const inner = Math.max(1, depth - 2);
  const leafFor = (toks, create) => {
    let node = root;
    const keys = [String(toks.length), ...toks.slice(0, inner).map((t) => (hasDigit(t) ? WILD : t))];
    for (const k of keys) {
      let next = node.get(k);
      if (!next) {
        if (!create) return node.get(WILD) || null;
        // Too many children: share a wildcard branch (Drain's guard against id-like first tokens).
        const key = node.size >= maxChildren && k !== WILD ? WILD : k;
        next = node.get(key);
        if (!next) { next = new Map(); node.set(key, next); }
      }
      node = next;
    }
    if (!node.has("__c")) node.set("__c", []);
    return node.get("__c");
  };
  return {
    add(rawMasked) {
      const toks = tokensOf(rawMasked);
      if (!toks.length) return null;
      const leaf = leafFor(toks, true);
      let best = null, bestSim = -1, bestParams = -1;
      for (const c of leaf) {
        const { sim: s, params } = similarity(c.tokens, toks);
        if (s > bestSim || (s === bestSim && params > bestParams)) { best = c; bestSim = s; bestParams = params; }
      }
      if (best && bestSim >= sim) {
        best.tokens = best.tokens.map((t, i) => (t === toks[i] ? t : WILD));
        best.size++;
        return best;
      }
      if (clusters.length >= maxClusters) return null;
      const c = { n: clusters.length + 1, tokens: toks, size: 1 };
      leaf.push(c); clusters.push(c);
      return c;
    },
    clusters,
  };
}

/** Stable id of a template text. */
export const templateId = (template) => `T${createHash("sha1").update(template).digest("hex").slice(0, 10)}`;

/** Do two templates describe the same log line? Same length; every non-<*> token equal where both are fixed. */
export function templateSimilarity(a = "", b = "") {
  const x = tokensOf(a), y = tokensOf(b);
  if (!x.length || !y.length) return 0;
  if (x.length !== y.length) {
    // Allow a short tail difference (a trailing <*> collapsed on one side).
    if (Math.abs(x.length - y.length) > 1) return 0;
  }
  const n = Math.min(x.length, y.length);
  let same = 0, fixed = 0;
  for (let i = 0; i < n; i++) {
    if (x[i] === WILD || y[i] === WILD) continue;
    fixed++;
    if (x[i] === y[i]) same++;
  }
  if (!fixed) return 0;
  return Math.round((same / fixed) * (n / Math.max(x.length, y.length)) * 100) / 100;
}
export const SAME_TEMPLATE = 0.9;

/**
 * Mine lines into templates. lines: strings (optionally "<RFC3339> msg"), or {at, msg, pod}.
 * Returns templates sorted by first appearance:
 *   { id, template, count, firstAt, lastAt, example, pods, buckets[8] } within [from, to].
 */
export function mine(lines = [], { from = null, to = null, buckets = 8, example = (s) => s, ...opts } = {}) {
  const miner = createMiner(opts);
  const meta = new Map();
  const items = lines.map((l) => (typeof l === "string" ? { ...splitTimestamp(l), pod: null } : { at: l.at ?? null, msg: String(l.msg ?? ""), pod: l.pod ?? null }));
  const times = items.map((i) => i.at).filter((t) => t != null);
  const lo = from ?? (times.length ? Math.min(...times) : 0), hi = to ?? (times.length ? Math.max(...times) : 0);
  const span = Math.max(1, hi - lo);
  for (const it of items) {
    if (!it.msg.trim()) continue;
    const c = miner.add(maskLine(it.msg));
    if (!c) continue;
    let m = meta.get(c);
    if (!m) { m = { count: 0, firstAt: null, lastAt: null, example: example(it.msg.trim().slice(0, 300)), pods: new Set(), buckets: new Array(buckets).fill(0) }; meta.set(c, m); }
    m.count++;
    if (it.pod) m.pods.add(it.pod);
    if (it.at != null) {
      m.firstAt = m.firstAt == null ? it.at : Math.min(m.firstAt, it.at);
      m.lastAt = m.lastAt == null ? it.at : Math.max(m.lastAt, it.at);
      m.buckets[Math.min(buckets - 1, Math.max(0, Math.floor(((it.at - lo) / span) * buckets)))]++;
    }
  }
  return [...meta.entries()].map(([c, m]) => {
    const template = c.tokens.join(" ");
    return { id: templateId(template), template, count: m.count, firstAt: m.firstAt, lastAt: m.lastAt, example: m.example, pods: [...m.pods], buckets: m.buckets };
  }).sort((a, b) => (a.firstAt ?? Infinity) - (b.firstAt ?? Infinity) || b.count - a.count);
}

/* ───────────── comparison with the baseline ───────────── */

const DAY = 86400_000;
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * Which templates changed during an incident.
 *   current  — mine() over the window
 *   before   — mine() over the same logs before the incident started (healthy part)
 *   baseline — stored history { templates: [{ id, template, days: {YYYY-MM-DD: count}, firstSeen, lastSeen }] }
 * Status: new (not in the baseline nor before the incident) · surging (rate ≥ `surge`× the usual,
 * at least `minCount`) · unchanged. Rates are per minute.
 */
export function compare(current = [], { before = [], baseline = null, windowMin = 30, beforeMin = 0, surge = 5, minCount = 20, now = Date.now() } = {}) {
  const base = (baseline?.templates || []).filter((t) => Object.keys(t.days || {}).some((d) => now - Date.parse(d) <= 7 * DAY));
  const baseDays = new Set(base.flatMap((t) => Object.keys(t.days || {}))).size;
  const find = (list, t) => list.find((x) => x.id === t.id || templateSimilarity(x.template, t.template) >= SAME_TEMPLATE) || null;
  const out = current.map((t) => {
    const b = find(base, t), pre = find(before, t);
    const rate = t.count / Math.max(1, windowMin);
    let usual = null;
    if (pre && beforeMin > 0) usual = pre.count / beforeMin;
    else if (b) { const days = Object.values(b.days || {}); const tot = days.reduce((a, n) => a + n, 0); usual = tot / Math.max(1, days.length) / (24 * 60); }
    let status = "unchanged", basis = null;
    if (!b && !pre) { status = "new"; basis = baseDays ? `not seen in the last ${Math.min(7, baseDays)} day${baseDays === 1 ? "" : "s"}` : "not seen before the incident in these logs"; }
    else if (t.count >= minCount && usual != null && rate >= surge * Math.max(usual, 1 / Math.max(1, windowMin))) { status = "surging"; basis = `×${Math.round(rate / Math.max(usual, 1e-6))} the usual rate`; }
    return { ...t, status, basis, usualPer30Min: usual == null ? null : Math.round(usual * 30 * 10) / 10 };
  });
  const changed = out.filter((t) => t.status !== "unchanged");
  return { templates: out, changed, unchanged: out.length - changed.length, baselineDays: baseDays };
}

/** Merge mined templates into a stored baseline (per day counts, last 7 days kept, 300 templates max). */
export function updateBaseline(baseline = null, templates = [], { now = Date.now(), max = 300 } = {}) {
  const list = [...(baseline?.templates || [])];
  const today = dayKey(now);
  for (const t of templates) {
    let b = list.find((x) => x.id === t.id || templateSimilarity(x.template, t.template) >= SAME_TEMPLATE);
    if (!b) { b = { id: t.id, template: t.template, days: {}, firstSeen: new Date(t.firstAt ?? now).toISOString(), lastSeen: null }; list.push(b); }
    b.days[today] = (b.days[today] || 0) + t.count;
    b.lastSeen = new Date(t.lastAt ?? now).toISOString();
  }
  for (const b of list) for (const d of Object.keys(b.days)) if (now - Date.parse(d) > 7 * DAY) delete b.days[d];
  const kept = list.filter((b) => Object.keys(b.days).length).sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen))).slice(0, max);
  return { templates: kept, updatedAt: new Date(now).toISOString() };
}

/* ───────────── signatures (SOPs) ───────────── */

/** Templates written in an SOP's Symptoms section: code blocks and quoted log lines. */
export function signaturesFromText(text = "") {
  const lines = [];
  for (const m of String(text).matchAll(/```[a-z]*\n([\s\S]*?)```/gi)) lines.push(...m[1].split("\n"));
  for (const m of String(text).matchAll(/^\s*(?:>\s+|-\s+`|`)(.+?)`?\s*$/gm)) lines.push(m[1]);
  const clean = lines.map((l) => l.replace(/^\s*\$\s+/, "").trim()).filter((l) => l.length >= 12 && /[A-Za-z]{3,}/.test(l) && !/^(oc|kubectl|curl|helm)\s/.test(l));
  const seen = new Map();
  for (const l of clean) {
    const t = maskLine(splitTimestamp(l).msg);
    if (tokensOf(t).length < 3) continue;
    const id = templateId(t);
    if (!seen.has(id)) seen.set(id, { id, template: t });
  }
  return [...seen.values()].slice(0, 20);
}

/**
 * Score SOP documents by log signature: for each document, the best similarity
 * between one of its active signatures and one of the incident's changed templates.
 * Common templates (seen across many healthy workloads) are ignored.
 * Returns Map docId → { score, signature, template, exact }.
 */
export function signatureScores(docs = [], templates = [], { common = new Set(), min = 0.8 } = {}) {
  const out = new Map();
  const tpls = templates.filter((t) => !common.has(t.id));
  for (const d of docs) {
    for (const s of d.signatures || []) {
      if (s.state && s.state !== "active") continue;
      if (common.has(s.id)) continue;
      for (const t of tpls) {
        const sc = s.id === t.id ? 1 : templateSimilarity(s.template, t.template);
        if (sc >= min && sc > (out.get(d.id)?.score || 0)) out.set(d.id, { score: Math.min(0.99, sc), signature: s, template: t, exact: sc >= SAME_TEMPLATE });
      }
    }
  }
  return out;
}

/** Evidence text for a changed template (what the root cause engine and the model see). */
export function evidenceText(t) {
  const when = t.firstAt ? new Date(t.firstAt).toISOString().slice(11, 19) : null;
  const what = t.status === "new" ? `New log pattern (${t.basis})` : `Log pattern surging (${t.basis})`;
  return `${what}, ${t.count}× in the window${when ? `, first at ${when}` : ""}: ${t.template}`.slice(0, 300);
}
