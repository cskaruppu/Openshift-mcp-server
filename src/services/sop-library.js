/**
 * SOP library: your runbooks, SOPs and architecture documents, read for every
 * incident.
 *
 *   parseDocument()  Markdown (with front matter), plain text, Word, PDF →
 *                    { meta, sections (numbered §n / §n.m), steps, chunks }
 *   sources          Git repository (via the existing GitHub / GitLab
 *                    connection — tokens stay in the cluster secret),
 *                    ServiceNow knowledge articles, uploads
 *   store            Postgres (sop_documents, sop_vectors), in memory without
 *                    a database. Embeddings come from the Private AI Factory
 *                    embedding model (bge-m3), so documents stay on your network.
 *
 * Secrets in documents are masked before anything is stored.
 */
import { cleanText, scanDocument, accessOf } from "./sop-guard.js";
import { DOC_EXT, IMG_EXT, MAX_IMAGE_BYTES, mimeOf, diagramLabels, sanitizeSvg, imagesFor, docxImages, diagramsSection } from "./sop-diagrams.js";
import yaml from "js-yaml";
import { createHash } from "node:crypto";
import { signaturesFromText } from "./log-templates.js";

const MAX_CHUNK = 1400;

/* ───────────── masking ───────────── */

/** Mask what must never be stored or sent: tokens, keys, passwords, IP addresses. */
export function maskSecrets(text = "") {
  return String(text)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "[ip]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[token]")
    .replace(/\b(sha256~[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g, "[token]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key]")
    .replace(/((?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*)(["']?)[^\s"']{4,}\2/gi, "$1[masked]");
}

/* ───────────── parsing ───────────── */

const slug = (s = "") => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const asList = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]).map(String);

/** Split front matter from the body. */
export function frontMatter(text = "") {
  const m = String(text).match(/^﻿?---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (!m) return { meta: {}, body: String(text) };
  let meta = {};
  try { meta = yaml.load(m[1], { schema: yaml.JSON_SCHEMA }) || {}; } catch { meta = {}; }
  return { meta: typeof meta === "object" ? meta : {}, body: String(text).slice(m[0].length) };
}

/** Numbered sections from Markdown headings: "## 3. Fix" → §3, "### 3.2 Size" → §3.2. */
export function sectionsOf(body = "") {
  const lines = String(body).split(/\r?\n/);
  const out = [];
  let cur = null, top = 0, sub = 0, inCode = false;
  const push = () => { if (cur) { cur.text = cur.lines.join("\n").trim(); delete cur.lines; if (cur.text || cur.heading) out.push(cur); } };
  for (const line of lines) {
    if (/^```/.test(line)) inCode = !inCode;
    const h = !inCode && line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const title = h[2].replace(/\s+#+\s*$/, "").trim();
      if (level === 1) { push(); cur = { id: "§0", level, heading: title, lines: [] }; continue; }
      const num = title.match(/^(\d+(?:\.\d+)*)[.)]?\s+(.*)$/);
      let id;
      if (num) { id = `§${num[1]}`; const p = num[1].split("."); top = Number(p[0]); sub = Number(p[1] || 0); }
      else if (level === 2) { top++; sub = 0; id = `§${top}`; }
      else { sub++; id = `§${top || 1}.${sub}`; }
      push();
      cur = { id, level, heading: num ? num[2] : title, lines: [] };
      continue;
    }
    if (!cur) cur = { id: "§0", level: 1, heading: "", lines: [] };
    cur.lines.push(line);
  }
  push();
  return out;
}

const FIX_RE = /\b(fix|steps?|procedure|resolution|remediation|recovery|actions?)\b/i;
const ROLLBACK_RE = /\b(rollback|roll back|undo|revert|back[- ]?out)\b/i;

/** Numbered steps of a section: "1. **Step:** …  **Command:** `…`  **Expect:** …" or a plain numbered list. */
export function stepsOf(section) {
  const items = [];
  let cur = null;
  for (const line of String(section.text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (m) { if (cur) items.push(cur); cur = { n: Number(m[1]), lines: [m[2]] }; }
    else if (cur && line.trim()) cur.lines.push(line.trim());
  }
  if (cur) items.push(cur);
  return items.map((it) => {
    const raw = it.lines.join("\n");
    // A label is "**Step:**" or "Step:" at the start of a line, not "step 3:" inside a sentence.
    const field = (k) => (raw.match(new RegExp(`(?:^|\\n)\\s*\\*{0,2}${k}\\b[^:*\\n]{0,24}:\\*{0,2}\\s*([^\\n]+)`, "i")) || [])[1]?.trim() || null;
    const codes = [...raw.matchAll(/`([^`\n]+)`/g)].map((x) => x[1]).filter((c) => /^(oc|kubectl|helm|argocd|curl|git)\b/.test(c));
    // Inline commands in a title become their first words ("oc set resources …"); the full command stays in .command.
    let title = (field("Step") || it.lines[0].replace(/\*\*[^*]+:\*\*\s*/g, "")).replace(/`([^`]+)`/g, (m, c) => `${c.split(/\s+/).slice(0, 3).join(" ")} …`).replace(/[*_]/g, "").replace(/\s*[—-]\s*$/, "").trim();
    title = title.charAt(0).toUpperCase() + title.slice(1);
    return {
      n: it.n, section: section.id, title: title.slice(0, 160) || `Step ${it.n}`,
      command: codes[0] || null, commands: codes.slice(0, 3),
      expect: field("Expect"), verify: field("Verify"), why: field("Why"),
      text: raw.replace(/\s+/g, " ").slice(0, 600),
    };
  });
}

/** Cut sections into retrieval chunks that keep their section number. */
export function chunksOf(docId, sections) {
  const out = [];
  for (const s of sections) {
    const head = s.heading ? `${s.heading}\n` : "";
    const paras = String(s.text || "").split(/\n{2,}/);
    let buf = "", part = 0;
    const flush = () => { if (buf.trim()) out.push({ id: `${docId}${s.id}#${part++}`, docId, section: s.id, heading: s.heading, text: (head + buf).trim() }); buf = ""; };
    for (const p of paras) { if ((buf + p).length > MAX_CHUNK) flush(); buf += (buf ? "\n\n" : "") + p; }
    flush();
  }
  return out;
}

/** What kind of document it is, from its header. */
export function kindOf(meta = {}) {
  if (["architecture", "service", "cluster"].includes(String(meta.type || "").toLowerCase())) return String(meta.type).toLowerCase();
  if (meta.service) return "service";
  if (meta.cluster) return "cluster";
  return "sop";
}

/**
 * Parse one document. format: md | txt | html (ServiceNow) — Word and PDF are
 * turned into text first (extractText).
 */
export function parseDocument({ name = "document", text = "", source = "upload", sourceRef = null, updatedAt = null, format = "md", diagrams = [] } = {}) {
  // Text people cannot see (invisible characters, HTML comments) is removed before anything else.
  const cleaned = cleanText(text);
  let body = maskSecrets(cleaned.text);
  if (format === "html") body = htmlToMarkdown(body);
  const { meta, body: rest } = frontMatter(body);
  const sections = sectionsOf(rest);
  // Diagrams (labels from SVG / draw.io, alt text, names) are searchable like any section.
  const dsec = diagramsSection(diagrams.map((d) => ({ ...d, alt: d.alt ? cleanText(d.alt).text : "", labels: (d.labels || []).map((l) => cleanText(l).text) })));
  if (dsec) sections.push({ id: "§D", heading: dsec.heading, level: 2, text: maskSecrets(dsec.text) });
  const h1 = sections.find((s) => s.level === 1 && s.heading)?.heading;
  const base = String(name).replace(/\.[a-z0-9]+$/i, "");
  const id = String(meta.id || meta.service || meta.cluster || base).trim().slice(0, 80) || slug(base);
  const fixSections = sections.filter((s) => FIX_RE.test(s.heading) && !ROLLBACK_RE.test(s.heading));
  const rollbackSections = sections.filter((s) => ROLLBACK_RE.test(s.heading));
  const doc = {
    id, kind: kindOf(meta),
    title: String(meta.title || meta.service || meta.cluster || h1 || base).slice(0, 200),
    owner: meta.owner ? String(meta.owner) : null,
    appliesTo: asList(meta.applies_to).map((x) => x.toLowerCase()),
    scope: { clusters: asList(meta.scope?.clusters), namespaces: asList(meta.scope?.namespaces), openshift: meta.scope?.openshift ? String(meta.scope.openshift) : null },
    risk: meta.risk || null, reversible: meta.reversible == null ? null : !!meta.reversible, gitops: meta.gitops || null,
    service: meta.service || null, tier: meta.tier ?? null,
    // Architecture documents list the workloads they describe, so an incident on any of them finds the document.
    services: asList(meta.services || meta.components).map((x) => x.toLowerCase()),
    lastReviewed: meta.last_reviewed ? String(meta.last_reviewed) : null, reviewEvery: meta.review_every ? String(meta.review_every) : null,
    related: asList(meta.related),
    source, sourceRef, updatedAt: updatedAt || (meta.last_reviewed ? String(meta.last_reviewed) : null),
    status: meta.status === "draft" ? "draft" : "current",
    sections: sections.map((s) => ({ id: s.id, heading: s.heading, level: s.level, text: s.text.slice(0, 8000) })),
    steps: fixSections.flatMap(stepsOf),
    rollback: rollbackSections.flatMap(stepsOf),
    chunks: chunksOf(id, sections),
    hash: createHash("sha256").update(text).update(diagrams.length ? JSON.stringify(diagrams.map((d) => [d.name, d.alt, d.sha || d.size || null])) : "").digest("hex").slice(0, 16),
    diagrams: diagrams.map((d) => ({ name: d.name, alt: d.alt || "", labels: (d.labels || []).length })),
    indexedAt: new Date().toISOString(),
    access: accessOf(meta),
    // Log signatures: log lines written in the Symptoms section, mined into templates (Drain).
    signatures: sections.filter((s) => /symptom|signs|error message|log/i.test(s.heading || "")).flatMap((s) => signaturesFromText(s.text)).slice(0, 20),
  };
  // Instructions aimed at an AI, hidden links, encoded payloads or dangerous commands:
  // the document waits for an admin's review and is not used until then.
  doc.safety = scanDocument(doc, cleaned.removed);
  if (doc.safety.verdict === "review" && doc.status !== "draft") doc.status = "quarantined";
  return doc;
}

/** ServiceNow article HTML → Markdown-ish text (headings kept for section numbers). */
export function htmlToMarkdown(html = "") {
  return String(html)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, l, t) => `\n${"#".repeat(Math.max(2, Number(l)))} ${t.replace(/<[^>]+>/g, "").trim()}\n`)
    .replace(/<li[^>]*>/gi, "\n1. ").replace(/<(?:br|\/p|\/div|\/tr)[^>]*>/gi, "\n")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n").trim();
}

/** Word / PDF / text bytes → text (Markdown headings for Word). */
export async function extractText(name, buffer) {
  const ext = (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (ext === "docx") {
    const { parseDocx, sectionsToMarkdown } = await import("./doc-parser.js");
    return { text: sectionsToMarkdown(await parseDocx(buffer)), format: "md" };
  }
  if (ext === "pdf") {
    const pdf = (await import("pdf-parse/lib/pdf-parse.js")).default;
    const r = await pdf(buffer);
    // PDF has no headings: numbered lines ("3.2 Size the limit") become headings.
    const text = String(r.text || "").replace(/^\s*((\d+(?:\.\d+)*)[.)]?\s+[A-Z][^\n]{2,80})$/gm, (m, t, n) => `${n.includes(".") ? "###" : "##"} ${t.trim()}`);
    return { text, format: "md" };
  }
  if (ext === "html" || ext === "htm") return { text: buffer.toString("utf8"), format: "html" };
  if (["md", "markdown", "txt", "text", "yaml", "yml"].includes(ext)) return { text: buffer.toString("utf8"), format: "md" };
  throw Object.assign(new Error(`Unsupported file type .${ext || "?"} — use Markdown, text, Word (.docx) or PDF`), { status: 400 });
}

/* ───────────── store ───────────── */

const _docs = new Map();     // id → document
const _vectors = new Map();  // chunkId → { model, vec }
let _ready = null, _hydrated = false, _version = 0;

async function db() {
  if (_ready !== null) return _ready;
  try {
    const { query, isEnabled } = await import("../utils/db.js");
    if (!(await isEnabled())) return (_ready = false);
    await query(`CREATE TABLE IF NOT EXISTS sop_documents (id TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`);
    await query(`CREATE TABLE IF NOT EXISTS sop_vectors (chunk_id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, model TEXT, vec REAL[])`);
    await query(`CREATE TABLE IF NOT EXISTS sop_eval (key TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`);
    return (_ready = query);
  } catch { return (_ready = false); }
}
async function hydrate() {
  if (_hydrated) return;
  _hydrated = true;
  const q = await db();
  if (!q) return;
  try {
    for (const r of (await q(`SELECT data FROM sop_documents`))?.rows || []) if (r.data?.id) _docs.set(r.data.id, r.data);
    for (const r of (await q(`SELECT chunk_id, model, vec FROM sop_vectors`))?.rows || []) _vectors.set(r.chunk_id, { model: r.model, vec: r.vec });
  } catch { /* memory only */ }
}
export function _resetSopLibrary() { _docs.clear(); _vectors.clear(); _eval.clear(); _assets.clear(); _assetsLoaded.clear(); _assetsReady = null; _hydrated = true; _ready = false; _version = 0; }

/* Retrieval quality test: admin cases ("cases") and past runs ("runs"). */
const _eval = new Map();
export async function getEval(key, fallback = null) {
  if (_eval.has(key)) return _eval.get(key);
  const q = await db();
  if (q) { try { const r = (await q(`SELECT data FROM sop_eval WHERE key = $1`, [key]))?.rows?.[0]; if (r) { _eval.set(key, r.data); return r.data; } } catch { /* memory */ } }
  return fallback;
}
export async function setEval(key, data) {
  _eval.set(key, data);
  const q = await db();
  if (q) { try { await q(`INSERT INTO sop_eval (key, data, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET data = $2, updated_at = NOW()`, [key, JSON.stringify(data)]); } catch { /* memory */ } }
  return data;
}
export const libraryVersion = () => _version;

/* ───────────── diagrams (images, SVG, draw.io) ───────────── */

const _assets = new Map(); // docId → [{ id, docId, name, mime, size, alt, labels, origin, data? }]
let _assetsReady = null;
async function assetDb() {
  const q = await db();
  if (!q) return null;
  if (!_assetsReady) _assetsReady = q(`CREATE TABLE IF NOT EXISTS sop_assets (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, meta JSONB NOT NULL, data BYTEA NOT NULL)`).then(() => true).catch(() => false);
  return (await _assetsReady) ? q : null;
}
const assetId = (docId, name, origin) => createHash("sha256").update(`${docId}|${origin}|${name}`).digest("hex").slice(0, 20);
/** Clean one diagram for storage: SVG sanitised, size capped. Returns null when not storable. */
export function prepareAsset(docId, { name, data, alt = "", origin = "upload", path = null, sha = null }) {
  const mime = mimeOf(name);
  if (!IMG_EXT.test(name) || !data?.length || data.length > MAX_IMAGE_BYTES) return null;
  const buf = mime === "image/svg+xml" ? Buffer.from(sanitizeSvg(data.toString("utf8")), "utf8") : data;
  return { id: assetId(docId, path || name, origin), docId, name: String(name).split("/").pop().slice(0, 120), mime, size: buf.length, alt: cleanText(String(alt || "")).text.slice(0, 200), labels: diagramLabels(name, data), origin, path, sha, data: buf, at: new Date().toISOString() };
}
/** Replace a document's diagrams from one origin (git | word | upload). */
export async function saveAssets(docId, assets = [], { origin = "upload", replace = true } = {}) {
  await hydrateAssets(docId);
  const keep = (_assets.get(docId) || []).filter((a) => (replace ? a.origin !== origin : true) && !assets.some((x) => x.id === a.id));
  _assets.set(docId, [...keep, ...assets].slice(0, 30));
  const q = await assetDb();
  if (q) {
    try {
      if (replace) await q(`DELETE FROM sop_assets WHERE doc_id = $1 AND meta->>'origin' = $2`, [docId, origin]);
      for (const a of assets) { const { data, ...meta } = a; await q(`INSERT INTO sop_assets (id, doc_id, meta, data) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET meta = $3, data = $4`, [a.id, docId, meta, data]); }
    } catch { /* memory */ }
  }
  return assets.length;
}
const _assetsLoaded = new Set();
async function hydrateAssets(docId) {
  if (_assetsLoaded.has(docId)) return;
  _assetsLoaded.add(docId);
  const q = await assetDb();
  if (!q) return;
  try { const rows = (await q(`SELECT meta FROM sop_assets WHERE doc_id = $1`, [docId]))?.rows || []; if (rows.length) _assets.set(docId, rows.map((r) => r.meta)); } catch { /* memory */ }
}
/** A document's diagrams, without the image data. */
export async function listAssets(docId) { await hydrateAssets(docId); return (_assets.get(docId) || []).map(({ data, ...m }) => m); }
/** One diagram with its data. */
export async function getAsset(docId, id) {
  await hydrateAssets(docId);
  const a = (_assets.get(docId) || []).find((x) => x.id === id);
  if (!a) return null;
  if (a.data) return a;
  const q = await assetDb();
  if (!q) return null;
  try { const r = (await q(`SELECT data FROM sop_assets WHERE id = $1`, [id]))?.rows?.[0]; return r ? { ...a, data: r.data } : null; } catch { return null; }
}
/**
 * Rebuild a document's searchable "Diagrams" section from all its diagrams
 * (after one is attached or removed), and scan it again.
 */
export async function refreshDiagrams(docId) {
  const d = await getDocument(docId);
  if (!d) return null;
  const list = await listAssets(docId);
  const sec = diagramsSection(list.map((a) => ({ name: a.name, alt: a.alt, labels: a.labels })));
  const sections = d.sections.filter((x) => x.id !== "§D");
  if (sec) sections.push({ id: "§D", heading: sec.heading, level: 2, text: maskSecrets(sec.text) });
  const next = { ...d, sections, chunks: chunksOf(d.id, sections), diagrams: list.map((a) => ({ name: a.name, alt: a.alt, labels: (a.labels || []).length })) };
  const safety = scanDocument(next);
  // A diagram whose labels carry instructions for an AI sends the document back to review.
  if (safety.verdict === "review" && next.status === "current") { next.status = "quarantined"; next.safety = { ...safety, approvedHash: null }; }
  _docs.set(docId, next); _version++;
  const q = await db();
  if (q) { try { await q(`UPDATE sop_documents SET data = $2, updated_at = NOW() WHERE id = $1`, [docId, next]); } catch { /* memory */ } }
  return next;
}
export async function deleteAsset(docId, id) {
  await hydrateAssets(docId);
  _assets.set(docId, (_assets.get(docId) || []).filter((a) => a.id !== id));
  const q = await assetDb();
  if (q) { try { await q(`DELETE FROM sop_assets WHERE id = $1`, [id]); } catch { /* memory */ } }
}

/** Update bookkeeping fields of a document (not its content): no re-index, no version change. */
async function touchDocument(id, patch) {
  const d = _docs.get(id);
  if (!d) return;
  const next = { ...d, ...patch };
  _docs.set(id, next);
  const q = await db();
  if (q) { try { await q(`UPDATE sop_documents SET data = $2 WHERE id = $1`, [id, next]); } catch { /* memory */ } }
}

/** Add or replace a document (and its vectors when an embedding model is configured). */
export async function saveDocument(doc, { embed = null } = {}) {
  await hydrate();
  const prev = _docs.get(doc.id);
  // Keep the approval trail of a draft; a re-sync of an unchanged file is a no-op.
  if (prev && prev.hash === doc.hash && prev.status === doc.status) return prev;
  // An admin approved this exact text after review: keep it approved across re-syncs.
  if (doc.status === "quarantined" && prev?.safety?.approvedHash === doc.hash) { doc.status = "current"; doc.safety = { ...doc.safety, approvedBy: prev.safety.approvedBy, approvedAt: prev.safety.approvedAt, approvedHash: doc.hash }; if (prev.status === "current" && prev.hash === doc.hash) return prev; }
  _docs.set(doc.id, doc);
  _version++;
  const q = await db();
  if (q) { try { await q(`INSERT INTO sop_documents (id, data, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (id) DO UPDATE SET data = $2, updated_at = NOW()`, [doc.id, doc]); } catch { /* memory */ } }
  if (embed) await embedDocument(doc, embed);
  return doc;
}
async function embedDocument(doc, embed) {
  for (const k of [..._vectors.keys()]) if (k.startsWith(`${doc.id}§`)) _vectors.delete(k);
  const q = await db();
  if (q) { try { await q(`DELETE FROM sop_vectors WHERE doc_id = $1`, [doc.id]); } catch { /* ignore */ } }
  const texts = doc.chunks.map((c) => `${doc.title}\n${c.text}`.slice(0, 2000));
  let vecs = null;
  try { vecs = await embed(texts); } catch { vecs = null; }
  if (!vecs) return;
  for (let i = 0; i < doc.chunks.length; i++) {
    if (!vecs[i]) continue;
    _vectors.set(doc.chunks[i].id, { model: embed.model || null, vec: vecs[i] });
    if (q) { try { await q(`INSERT INTO sop_vectors (chunk_id, doc_id, model, vec) VALUES ($1, $2, $3, $4) ON CONFLICT (chunk_id) DO UPDATE SET model = $3, vec = $4`, [doc.chunks[i].id, doc.id, embed.model || null, vecs[i]]); } catch { /* ignore */ } }
  }
}
export async function deleteDocument(id) {
  await hydrate();
  const had = _docs.delete(id);
  for (const k of [..._vectors.keys()]) if (k.startsWith(`${id}§`)) _vectors.delete(k);
  const q = await db();
  _assets.delete(id);
  if (q) { try { await q(`DELETE FROM sop_documents WHERE id = $1`, [id]); await q(`DELETE FROM sop_vectors WHERE doc_id = $1`, [id]); } catch { /* ignore */ } }
  const qa = await assetDb();
  if (qa) { try { await qa(`DELETE FROM sop_assets WHERE doc_id = $1`, [id]); } catch { /* ignore */ } }
  if (had) _version++;
  return had;
}
export async function listDocuments() { await hydrate(); return [..._docs.values()]; }
export async function getDocument(id) { await hydrate(); return _docs.get(id) || null; }
export async function vectorsOf() { await hydrate(); return _vectors; }
/** Mark a draft approved (it becomes a current SOP) or rejected (removed). */
export async function decideDraft(id, { approve, by }) {
  const d = await getDocument(id);
  if (!d || !["draft", "quarantined"].includes(d.status)) throw Object.assign(new Error("No draft or document waiting for review with this id"), { status: 404 });
  if (!approve) { await deleteDocument(id); return { removed: true }; }
  const at = new Date().toISOString();
  const next = d.status === "quarantined"
    ? { ...d, status: "current", safety: { ...d.safety, approvedBy: by, approvedAt: at, approvedHash: d.hash } }
    : { ...d, status: "current", approvedBy: by, approvedAt: at, hash: `${d.hash}-approved` };
  _docs.set(id, next); _version++;
  const q = await db();
  if (q) { try { await q(`UPDATE sop_documents SET data = $2, updated_at = NOW() WHERE id = $1`, [id, next]); } catch { /* memory */ } }
  return next;
}

/* ───────────── sources: Git, ServiceNow knowledge, uploads ───────────── */

const SRC_KEY = "sop_sources";
export async function listSources() {
  const { kvStore } = await import("../utils/kv-store.js");
  return (await kvStore.get(SRC_KEY).catch(() => null)) || [];
}
/** Save a source. Never stores a token: Git uses the existing GITHUB_TOKEN / GITLAB_TOKEN secret. */
export async function saveSource(src) {
  const kind = src.kind === "servicenow" ? "servicenow" : "git";
  const clean = kind === "git"
    ? { id: src.id || `git-${slug(src.repo)}`, kind, repo: String(src.repo || "").trim(), branch: String(src.branch || "").trim() || null, path: String(src.path || "").trim().replace(/^\/+/, ""), enabled: src.enabled !== false }
    : { id: src.id || `servicenow-${slug(src.query || "kb") || "kb"}`, kind, query: String(src.query || "workflow_state=published").slice(0, 300), limit: Math.min(500, Math.max(1, Number(src.limit) || 200)), enabled: src.enabled !== false };
  if (kind === "git" && !clean.repo) throw Object.assign(new Error("Repository URL is required"), { status: 400 });
  if (/token|password|@[^:]*:/.test(JSON.stringify(src.repo || ""))) throw Object.assign(new Error("Do not put credentials in the repository URL — the token comes from the cluster secret"), { status: 400 });
  const { kvStore } = await import("../utils/kv-store.js");
  const all = (await listSources()).filter((x) => x.id !== clean.id);
  all.push({ ...((await listSources()).find((x) => x.id === clean.id) || {}), ...clean });
  await kvStore.set(SRC_KEY, all);
  return clean;
}
export async function removeSource(id) {
  const { kvStore } = await import("../utils/kv-store.js");
  await kvStore.set(SRC_KEY, (await listSources()).filter((x) => x.id !== id));
  for (const d of await listDocuments()) if (d.sourceRef?.sourceId === id) await deleteDocument(d.id);
}
async function recordSync(id, patch) {
  const { kvStore } = await import("../utils/kv-store.js");
  const all = await listSources();
  const i = all.findIndex((x) => x.id === id);
  if (i >= 0) { all[i] = { ...all[i], ...patch }; await kvStore.set(SRC_KEY, all); }
}


/** Read one source and index what changed. deps: { git, snow, embed } (injectable for tests). */
// One sync per source at a time: Add source, Sync now and the 30-minute timer share a running sync.
const _syncing = new Map();
export function syncSource(src, opts = {}) {
  if (_syncing.has(src.id)) return _syncing.get(src.id);
  const p = syncSourceOnce(src, opts).finally(() => _syncing.delete(src.id));
  _syncing.set(src.id, p);
  return p;
}
async function syncSourceOnce(src, { git = null, snow = null, embed = null } = {}) {
  const started = Date.now();
  const seen = new Set();
  const failed = [];
  let added = 0, unchanged = 0;
  try {
    if (src.kind === "git") {
      const G = git || await import("./remediation/git-providers.js");
      const repo = G.parseRepoUrl(src.repo);
      if (!repo) throw new Error("Repository URL not recognised (GitHub or GitLab, https or git@)");
      if (!repo.configured) throw new Error(`No ${repo.provider === "github" ? "GitHub" : "GitLab"} token on the hub (${repo.tokenEnv}) — add it to the cluster secret`);
      const ref = src.branch || await G.defaultBranch(repo);
      // One listing gives every file's blob sha: unchanged documents (and their diagrams) are skipped
      // without downloading anything, so a normal sync is one or two requests.
      const listed = G.listFilesWithSha ? await G.listFilesWithSha(repo, ref, src.path || "") : (await G.listFiles(repo, ref, src.path || "")).map((p) => ({ path: p, sha: null }));
      const shaOf = new Map(listed.filter((x) => !/\/templates?\//i.test(x.path)).map((x) => [x.path, x.sha]));
      const all = [...shaOf.keys()];
      const files = all.filter((p) => DOC_EXT.test(p) && !/(^|\/)(README|CHANGELOG|LICENSE)\.md$/i.test(p)).slice(0, 1000);
      const images = all.filter((p) => IMG_EXT.test(p));
      const bytes = async (p) => (G.getFileBytes ? G.getFileBytes(repo, ref, p) : G.getFile(repo, ref, p).then((f) => (f ? { data: Buffer.from(f.content, "utf8"), sha: f.sha } : null)));
      const byPath = new Map((await listDocuments()).filter((d) => d.sourceRef?.sourceId === src.id).map((d) => [d.sourceRef.path, d]));
      for (const p of files) {
        const prev0 = byPath.get(p);
        const sha = shaOf.get(p);
        // Unchanged: same blob, and the same diagram files as last time.
        const sameImages = (prev0?.sourceRef?.images || []).every(([ip, is]) => shaOf.get(ip) === is) && imagesFor(p, images, "").every((im) => (prev0?.sourceRef?.images || []).some(([ip]) => ip === im.path));
        if (prev0 && sha && prev0.sourceRef?.sha === sha && Array.isArray(prev0.sourceRef.images) && sameImages) { seen.add(prev0.id); unchanged++; continue; }
        // A file that cannot be read this time keeps its previous version; the rest of the sync goes on.
        try {
          const f = await bytes(p);
          if (!f?.data) { if (prev0) seen.add(prev0.id); continue; }
          const name = p.split("/").pop();
          let text, format = "md";
          if (/\.(docx|pdf)$/i.test(p)) ({ text, format } = await extractText(name, f.data));
          else text = f.data.toString("utf8");
          const found = [];
          const mine = imagesFor(p, images, text);
          for (const im of mine) {
            const b = await bytes(im.path).catch(() => null);
            if (b?.data) found.push({ name: im.path.split("/").pop(), path: im.path, data: b.data, alt: im.alt, sha: b.sha, origin: "git" });
          }
          if (/\.docx$/i.test(p)) for (const w of await docxImages(f.data).catch(() => [])) found.push({ ...w, origin: "word" });
          const pre = found.map((x) => ({ ...x, labels: diagramLabels(x.name, x.data), size: x.data.length }));
          const imgRefs = mine.map((im) => [im.path, shaOf.get(im.path) || null]);
          const doc = parseDocument({ name, text, format, source: "git", sourceRef: { sourceId: src.id, repo: repo.webUrl, path: p, ref, sha: sha || f.sha, images: imgRefs, url: `${repo.webUrl}/blob/${ref}/${p}` }, diagrams: pre });
          seen.add(doc.id);
          const prev = await getDocument(doc.id);
          if (prev?.hash === doc.hash) {
            // Same content: remember the blob sha so the next sync skips it without downloading.
            if (prev.sourceRef?.sha !== doc.sourceRef.sha || JSON.stringify(prev.sourceRef?.images) !== JSON.stringify(imgRefs)) await touchDocument(prev.id, { sourceRef: { ...prev.sourceRef, sha: doc.sourceRef.sha, images: imgRefs } });
            unchanged++; continue;
          }
          await saveDocument(doc, { embed }); added++;
          for (const origin of ["git", "word"]) await saveAssets(doc.id, pre.filter((x) => x.origin === origin).map((x) => prepareAsset(doc.id, x)).filter(Boolean), { origin });
        } catch (e) {
          if (prev0) seen.add(prev0.id);
          failed.push({ path: p, message: String(e.message || e).slice(0, 200) });
        }
      }
    } else {
      const S = snow || await import("../utils/servicenow-client.js");
      const rows = await S.queryRecords("kb_knowledge", src.query || "workflow_state=published", src.limit || 200);
      for (const r of rows || []) {
        const name = `${r.number || r.sys_id}.html`;
        const doc = parseDocument({ name, text: `---\nid: ${r.number || r.sys_id}\ntitle: ${JSON.stringify(String(r.short_description || r.number || "Knowledge article"))}\n---\n${r.text || r.wiki || ""}`, source: "servicenow", sourceRef: { sourceId: src.id, number: r.number, sysId: r.sys_id }, updatedAt: r.sys_updated_on || null, format: "html" });
        seen.add(doc.id);
        const prev = await getDocument(doc.id);
        if (prev?.hash === doc.hash) { unchanged++; continue; }
        await saveDocument(doc, { embed }); added++;
      }
    }
    // Documents removed from the source leave the library.
    let removed = 0;
    for (const d of await listDocuments()) if (d.sourceRef?.sourceId === src.id && !seen.has(d.id) && d.status !== "draft") { await deleteDocument(d.id); removed++; }
    const out = { ok: !failed.length, added, unchanged, removed, docs: seen.size, failed: failed.length, failures: failed.slice(0, 10), ms: Date.now() - started, at: new Date().toISOString() };
    await recordSync(src.id, { lastSync: out, lastError: failed.length ? { at: out.at, partial: true, message: `${failed.length} file${failed.length === 1 ? "" : "s"} could not be read this time (kept their previous version): ${failed[0].path} — ${failed[0].message}` } : null });
    return out;
  } catch (e) {
    await recordSync(src.id, { lastError: { at: new Date().toISOString(), message: e.message } });
    throw e;
  }
}
