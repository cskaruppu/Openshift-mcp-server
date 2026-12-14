/**
 * Log signatures of SOPs: log templates that identify the problem an SOP fixes.
 *
 *   written  — mined from the SOP's Symptoms section on sync (doc.signatures)
 *   learned  — proposed after a verified fix of this SOP showed a new template;
 *              a person approves before it is used for matching
 *
 * Learned signatures, decisions and match counts are kept with the SOP library's
 * other records (sop_eval: "signatures", "signature_hits"), so they survive
 * re-syncs of the document. Only active signatures are used for retrieval.
 */
import * as LIB from "./sop-library.js";
import { SAME_TEMPLATE, templateSimilarity } from "./log-templates.js";

const KEY = "signatures", HITS = "signature_hits";
const nowIso = () => new Date().toISOString();

async function load() { return (await LIB.getEval(KEY, {})) || {}; }
async function save(m) { await LIB.setEval(KEY, m); }
async function hits() { return (await LIB.getEval(HITS, {})) || {}; }

/** All signatures of a document, written and learned, with their state and match counts. */
export function effective(doc, learned = {}, hitMap = {}) {
  const own = (learned[doc.id] || []);
  const out = [];
  for (const s of doc.signatures || []) {
    const o = own.find((x) => x.id === s.id);
    out.push({ ...s, source: "sop", state: o?.state === "removed" ? "removed" : "active", decidedBy: o?.decidedBy || null, decidedAt: o?.decidedAt || null });
  }
  for (const s of own) if (s.source !== "sop" && !out.some((x) => x.id === s.id)) out.push({ ...s });
  return out.map((s) => {
    const h = hitMap[`${doc.id}|${s.id}`] || null;
    return { ...s, matched: h?.count || 0, lastMatched: h?.last || null, incidents: h?.incidents || s.incidents || [] };
  });
}

/** Documents with their signatures attached (active only unless all = true). */
export async function withSignatures(docs = [], { all = false } = {}) {
  const [l, h] = await Promise.all([load(), hits()]);
  return docs.map((d) => {
    const sig = effective(d, l, h);
    return { ...d, signatures: all ? sig : sig.filter((s) => s.state === "active") };
  });
}

export async function signaturesOf(doc) { return effective(doc, await load(), await hits()); }

/** Count a match (the template signal chose this SOP for an incident). */
export async function recordMatch(docId, sigId, incident = null) {
  const h = await hits();
  const k = `${docId}|${sigId}`;
  const cur = h[k] || { count: 0, last: null, incidents: [] };
  if (incident && cur.incidents.includes(incident)) return cur;
  cur.count++; cur.last = nowIso();
  if (incident) cur.incidents = [...cur.incidents, incident].slice(-10);
  h[k] = cur;
  await LIB.setEval(HITS, h);
  return cur;
}

/**
 * Propose new templates of a verified incident as learned signatures of the SOP that fixed it.
 * Skipped: common templates (seen in many healthy workloads), ones the SOP already has, and
 * ones a person rejected before.
 */
export async function propose(doc, templates = [], { incident = null, common = new Set(), max = 3 } = {}) {
  if (!doc) return [];
  const l = await load();
  const mine = l[doc.id] || [];
  const existing = [...(doc.signatures || []), ...mine];
  const added = [];
  for (const t of templates.filter((x) => x.status === "new" && !common.has(x.id))) {
    if (existing.some((s) => s.id === t.id || templateSimilarity(s.template, t.template) >= SAME_TEMPLATE)) continue;
    const rec = { id: t.id, template: t.template, source: "learned", state: "proposed", proposedFrom: incident, proposedAt: nowIso(), incidents: incident ? [incident] : [] };
    mine.push(rec); existing.push(rec); added.push(rec);
    if (added.length >= max) break;
  }
  if (added.length) { l[doc.id] = mine.slice(-50); await save(l); }
  return added;
}

/** approve | reject a proposed one; remove (disable) an active one; written ones are disabled, not deleted. */
export async function decide(doc, sigId, { action, by = "operator" } = {}) {
  const l = await load();
  const mine = l[doc.id] || [];
  let rec = mine.find((x) => x.id === sigId);
  const written = (doc.signatures || []).find((s) => s.id === sigId);
  if (!rec && !written) throw Object.assign(new Error("Signature not found"), { status: 404 });
  if (!rec) { rec = { id: sigId, template: written.template, source: "sop", state: "active" }; mine.push(rec); }
  if (action === "approve") { if (rec.state !== "proposed") throw Object.assign(new Error("Only a proposed signature can be approved"), { status: 409 }); rec.state = "active"; }
  else if (action === "reject") { if (rec.state !== "proposed") throw Object.assign(new Error("Only a proposed signature can be rejected"), { status: 409 }); rec.state = "rejected"; }
  else if (action === "remove") rec.state = "removed";
  else if (action === "restore") rec.state = "active";
  else throw Object.assign(new Error("action must be approve, reject, remove or restore"), { status: 400 });
  rec.decidedBy = by; rec.decidedAt = nowIso();
  l[doc.id] = mine;
  await save(l);
  return rec;
}
