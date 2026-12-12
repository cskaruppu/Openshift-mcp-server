/**
 * Retrieval quality test for the SOP library: does the right SOP come back for
 * an incident, and does the search say "no SOP" when none fits?
 *
 *   golden cases  an incident and the SOP that should answer it (or "none").
 *                 Three sources: the sample set shipped with the product, cases
 *                 an admin adds, and cases learned from this installation's own
 *                 verified fixes (the SOP a fix came from, and the fix held).
 *   metrics       top-1 (the SOP the plan would use), top-5, MRR, fix section
 *                 found, correct "no SOP", and confidently wrong (a wrong SOP
 *                 used without a weak-match warning — the dangerous one).
 *
 * Same search as production (retrieve), so the numbers are what users get.
 */
import { retrieve } from "./sop-rag.js";

/** The SOPs in the order the plan would consider them (one entry per document). */
export function sopOrder(hits = []) {
  const out = [];
  for (const h of hits) if (h.kind === "sop" && !out.includes(h.docId)) out.push(h.docId);
  return out;
}

/** Score one case against a retrieval result. */
export function scoreCase(c, r) {
  const order = sopOrder(r.hits);
  const chosen = r.weak ? null : order[0] || null;
  if (c.expect?.none) {
    const ok = !chosen;
    return { id: c.id, group: c.group, expect: "none", chosen, weak: !!r.weak, ok, top1: ok, top5: ok, rr: ok ? 1 : 0, abstain: true, confidentlyWrong: !ok, method: r.method };
  }
  const want = c.expect?.doc;
  const rank = order.indexOf(want) + 1;
  const fix = c.expect?.section || "§3";
  const fixFound = r.hits.some((h) => h.docId === want && String(h.section || "").startsWith(fix));
  return {
    id: c.id, group: c.group, expect: want, chosen, weak: !!r.weak, rank: rank || null,
    ok: chosen === want, top1: chosen === want, top5: rank > 0 && rank <= 5, rr: rank ? 1 / rank : 0,
    fixFound, abstain: false, confidentlyWrong: !!chosen && chosen !== want, method: r.method,
  };
}

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

/** Totals for a list of scored cases. */
export function summarise(scored = []) {
  const pos = scored.filter((x) => !x.abstain), neg = scored.filter((x) => x.abstain);
  return {
    cases: scored.length,
    top1: pct(pos.filter((x) => x.top1).length, pos.length),
    top5: pct(pos.filter((x) => x.top5).length, pos.length),
    mrr: pos.length ? Math.round((pos.reduce((a, x) => a + x.rr, 0) / pos.length) * 1000) / 1000 : null,
    fixSection: pct(pos.filter((x) => x.fixFound).length, pos.length),
    noSop: neg.length ? { cases: neg.length, correct: pct(neg.filter((x) => x.ok).length, neg.length) } : null,
    confidentlyWrong: pct(scored.filter((x) => x.confidentlyWrong).length, scored.length),
    passed: scored.filter((x) => x.ok).length,
  };
}

/**
 * Run every case. deps are the same as retrieve() (docs, vectors, embed, rerank).
 * graphOf(incident) may return { names } for the knowledge-graph boost.
 */
export async function runEval(cases = [], deps = {}, { cluster = null, version = null, graphOf = null } = {}) {
  const t0 = Date.now();
  const scored = [];
  for (const c of cases) {
    const inc = { cluster: c.incident?.cluster || cluster, ...c.incident };
    inc.signature = inc.signature || `${inc.rule || inc.signal || "x"}:${inc.namespace || "-"}:${inc.target || "-"}`;
    const graph = graphOf ? await graphOf(inc).catch(() => null) : null;
    const r = await retrieve(inc, { ...deps, graph, cluster: inc.cluster, version });
    scored.push({ ...scoreCase(c, r), title: inc.title || inc.signal || c.id, source: c.source || "sample" });
  }
  const groups = [...new Set(scored.map((x) => x.group))];
  return {
    at: new Date().toISOString(),
    ms: Date.now() - t0,
    method: [...new Set(scored.map((x) => x.method))].join(", "),
    overall: summarise(scored),
    byGroup: Object.fromEntries(groups.map((g) => [g, summarise(scored.filter((x) => x.group === g))])),
    failures: scored.filter((x) => !x.ok).map((x) => ({ id: x.id, group: x.group, title: x.title, expect: x.expect, chosen: x.chosen, rank: x.rank, weak: x.weak })),
    results: scored,
  };
}

/**
 * Golden cases learned from this installation: incidents whose fix came from an
 * SOP and held (verified, not rolled back, not self-healed). Real proof, from
 * the customer's own incidents.
 */
export function casesFromIncidents(sessions = [], { max = 200 } = {}) {
  const seen = new Set(), out = [];
  for (const s of sessions) {
    const doc = (s.sopPlan?.sources || []).find((x) => x.kind === "sop")?.docId;
    if (!doc || !s.sopPlan?.checks?.documented?.ok || !s.verification?.ok || s.selfHealed) continue;
    if ((s.history || []).some((h) => h.to === "rolled_back" || h.to === "failed")) continue;
    const key = `${s.rule || s.signal}|${doc}|${s.namespace || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `real-${s.id}`, group: "real", source: "incident", incident: { rule: s.rule, signal: s.signal, signature: s.signature, namespace: s.namespace, target: s.target, title: s.title, cluster: s.cluster }, expect: { doc } });
    if (out.length >= max) break;
  }
  return out;
}

/** Is a case well-formed? Used when an admin adds one. */
export function validCase(c = {}) {
  if (!c || typeof c !== "object") return "case must be an object";
  if (!c.incident || !(c.incident.title || c.incident.rule || c.incident.signal)) return "incident needs a title, rule or signal";
  if (!c.expect || !(c.expect.doc || c.expect.none)) return "expect needs doc (an SOP id) or none: true";
  return null;
}

/**
 * The cases to run on an installation: sample cases whose SOP is in this
 * library (and the sample "no SOP" cases once most samples are loaded), the
 * admin's own cases, and cases learned from verified fixes.
 */
export function assembleCases({ docs = [], sample = [], admin = [], sessions = [] } = {}) {
  const ids = new Set(docs.filter((d) => d.status !== "draft").map((d) => d.id));
  const sampleDocs = new Set(sample.filter((c) => c.expect?.doc).map((c) => c.expect.doc));
  const loaded = [...sampleDocs].filter((x) => ids.has(x)).length;
  const fromSample = sample.filter((c) => (c.expect?.doc ? ids.has(c.expect.doc) : loaded >= sampleDocs.size * 0.5)).map((c) => ({ ...c, source: "sample" }));
  const fromAdmin = admin.filter((c) => !validCase(c) && (!c.expect.doc || ids.has(c.expect.doc))).map((c) => ({ ...c, group: c.group || "yours", source: "admin" }));
  const learned = casesFromIncidents(sessions).filter((c) => ids.has(c.expect.doc));
  return { cases: [...fromSample, ...fromAdmin, ...learned], counts: { sample: fromSample.length, admin: fromAdmin.length, learned: learned.length, adminSkipped: admin.length - fromAdmin.length } };
}

/** A report a customer can read: what was tested, the results, and every miss. */
export function reportMarkdown(r, { title = "SOP retrieval quality report", library = null } = {}) {
  const o = r.overall || {};
  const v = (x, unit = "%") => (x == null ? "—" : `${x}${unit}`);
  const rows = Object.entries(r.byGroup || {}).map(([g, s]) => `| ${GROUP_LABEL[g] || g} | ${s.cases} | ${v(s.top1)} | ${v(s.top5)} | ${s.noSop ? v(s.noSop.correct) : "—"} | ${v(s.confidentlyWrong)} |`);
  return `# ${title}

Run ${String(r.at).slice(0, 16).replace("T", " ")} UTC · ${o.cases} cases · search: ${r.method}${library ? ` · ${library.docs} documents (${library.sops} SOPs)` : ""}

## Results

| Measure | Result | What it means |
|---|---|---|
| Right SOP first | ${v(o.top1)} | The SOP the fix plan uses is the one that should answer the incident |
| Right SOP in top 5 | ${v(o.top5)} | The right SOP is among the passages the AI reads |
| Mean reciprocal rank | ${v(o.mrr, "")} | 1.0 = always first |
| Fix section found | ${v(o.fixSection)} | The SOP's fix steps reach the AI, not only its symptoms |
| Correct "no SOP" | ${o.noSop ? v(o.noSop.correct) : "—"} | When nothing fits, it says so instead of stretching a weak match |
| Confidently wrong | ${v(o.confidentlyWrong)} | A wrong SOP used without a weak-match warning (lower is better) |

## By kind of incident

| Kind | Cases | Right first | Top 5 | Correct "no SOP" | Confidently wrong |
|---|---|---|---|---|---|
${rows.join("\n")}

## Misses

${r.failures?.length ? r.failures.map((f) => `- **${f.id}** (${GROUP_LABEL[f.group] || f.group}) — ${f.title}: expected ${f.expect}, got ${f.chosen || (f.weak ? "no SOP (weak match)" : "no SOP")}${f.weak && f.rank === 1 ? "; it was the closest match, but too weak to use" : f.rank ? `; the right SOP ranked ${f.rank}` : ""}`).join("\n") : "None."}

## How this is measured

Each case is an incident and the SOP that should answer it, or "none" when nothing in the library covers it. The test runs the same search the product uses for every incident (keyword + meaning search, knowledge-graph boost, optional re-ranker). Cases come from the sample set, from cases your team adds, and from your own incidents whose SOP-based fix was verified and held.
`;
}
export const GROUP_LABEL = { detector: "Detected by the product", alert: "Prometheus alerts", ticket: "Tickets and questions", none: "Nothing covers it", yours: "Your cases", real: "Your verified fixes" };
