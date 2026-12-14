/**
 * RAG over the SOP library, for one incident.
 *
 *   retrieve()   hybrid search: keyword (BM25) + meaning (bge-m3 embeddings on
 *                the Private AI Factory) + optional re-ranker (bge-reranker),
 *                filtered by each SOP's header (applies_to, scope, OpenShift
 *                version) and boosted by the knowledge graph (the workload,
 *                its service card, what it calls and what calls it).
 *   planFix()    the fix in plain words, each step quoting the section it came
 *                from, checked three ways (documented · proven · applies now)
 *                with a confidence built from parts — not the model's guess.
 *   validateAiPlan() keeps an AI-written plan only where it cites retrieved
 *                sections; uncited steps are marked "not in any document".
 *   driftCheck() an SOP read against the live cluster: renamed workloads,
 *                missing namespaces, removed flags, overdue reviews.
 *   draftFromFix() a new SOP drafted from a verified fix no document covered.
 */

import { usableFor, fence, FENCE_RULE, checkAiText } from "./sop-guard.js";
import { signatureScores } from "./log-templates.js";

const STOP = new Set("a an the and or of to in on for is are was be by with as at it this that from if not no do does can will its into your you we our".split(" "));
export const tokens = (t = "") => String(t).toLowerCase().replace(/[^a-z0-9.\-_/]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));

/* ───────────── scope filters ───────────── */

const glob = (pat, v) => new RegExp(`^${String(pat).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(String(v || ""));
/** Does a list like ["*", "!openshift-*"] allow value v? Empty list = everywhere. */
export function allows(list = [], v) {
  if (!list.length) return true;
  const deny = list.filter((x) => x.startsWith("!")).map((x) => x.slice(1));
  const allow = list.filter((x) => !x.startsWith("!"));
  if (deny.some((p) => glob(p, v))) return false;
  return !allow.length || allow.some((p) => glob(p, v));
}
const ver = (s) => String(s || "").match(/(\d+)\.(\d+)(?:\.(\d+))?/)?.slice(1, 4).map((x) => Number(x || 0)) || null;
const cmp = (a, b) => { for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0); return 0; };
/** ">=4.14", "<4.18", "4.16" against "4.16.8". Unknown version = allowed. */
export function versionOk(spec, current) {
  if (!spec || !current) return true;
  const c = ver(current);
  if (!c) return true;
  return String(spec).split(/[ ,]+/).filter(Boolean).every((part) => {
    const m = part.match(/^(>=|<=|>|<|=)?\s*(.+)$/);
    const v = ver(m[2]); if (!v) return true;
    const d = cmp(c, v), op = m[1] || "=";
    return op === ">=" ? d >= 0 : op === "<=" ? d <= 0 : op === ">" ? d > 0 : op === "<" ? d < 0 : (v[2] ? d === 0 : c[0] === v[0] && c[1] === v[1]);
  });
}

/** Signals an incident is known by, for matching applies_to. */
export function incidentKeys(s = {}) {
  return [s.rule, s.signal, ...(s.signals || []), String(s.signature || "").split(":")[0]].filter(Boolean).map((x) => String(x).toLowerCase());
}

/**
 * May this document be used for this incident? Returns { ok, why }.
 * strict: an SOP whose applies_to names other alerts is left out. Off when no
 * SOP in the library declares this alert (an alert name or a ticket we have
 * no declaration for): then every SOP competes on its content.
 */
export function docApplies(doc, s, { cluster = null, version = null, strict = true } = {}) {
  if (doc.status === "draft") return { ok: false, why: "draft" };
  if (doc.status === "quarantined") return { ok: false, why: "waiting for review (possible prompt injection or dangerous command)" };
  if (!usableFor(doc, s.namespace)) return { ok: false, why: "restricted to other namespaces" };
  if (strict && doc.kind === "sop" && doc.appliesTo.length && !doc.appliesTo.some((a) => incidentKeys(s).includes(a))) return { ok: false, why: "covers other problems" };
  if (!allows(doc.scope?.clusters, cluster || s.cluster || "local")) return { ok: false, why: "not for this cluster" };
  if (s.namespace && !allows(doc.scope?.namespaces, s.namespace)) return { ok: false, why: "not for this namespace" };
  if (!versionOk(doc.scope?.openshift, version)) return { ok: false, why: `written for OpenShift ${doc.scope.openshift}` };
  return { ok: true };
}

/* ───────────── retrieval ───────────── */

/** What to search for, from the incident. */
export function queryOf(s = {}) {
  const r = s.rca || {};
  return [s.title, s.signal, s.rule, r.rootCause, r.impact, s.remediation?.description, s.remediation?.action, s.namespace, s.target].filter(Boolean).join(" ").slice(0, 1200);
}

/** The incident's own evidence (events, log lines, exit codes), for a second search. */
export function evidenceOf(s = {}) {
  const bits = [s.evidence, s.rca?.evidence, ...(s.affected || []).flatMap((a) => [a.evidence, a.reason, a.message]), ...(s.symptoms || []).map((x) => x.evidence || x)];
  return [...new Set(bits.filter((x) => typeof x === "string" && x.trim()))].join(" ").slice(0, 800);
}

/**
 * Operations vocabulary: how people describe a problem → the words SOPs use.
 * Query expansion only (it adds words, never removes them). Add your own
 * terms in the same shape.
 */
export const OPS_TERMS = [
  [/\b137\b|out of memory|\boom\b|memory limit/i, "oomkilled memory limit"],
  [/no space left|disk (is )?full|volume (is )?full|filling up/i, "volume full storage pvc"],
  [/x509|certificate|\btls\b|\bssl\b/i, "certificate expired tls"],
  [/permission denied|security context|\bscc\b|runasuser/i, "scc permission denied security context constraint"],
  [/cron ?job|nightly job|batch job|backofflimit/i, "job cronjob failed"],
  [/\b50[234]\b|service unavailable|no endpoints|bad gateway/i, "service route unavailable endpoints"],
  [/resolve|\bdns\b|nxdomain|connection timed out|network ?polic|egress|can'?t connect/i, "dns networkpolicy egress reach"],
  [/evict|memorypressure|diskpressure|pidpressure/i, "node pressure eviction"],
  [/errimagepull|imagepull|manifest unknown|pull access denied/i, "image pull imagepullbackoff"],
  [/insufficient (cpu|memory)|unschedulable|didn'?t match|taint/i, "pending unschedulable scheduling"],
  [/readiness|liveness|probe failed|not ?ready/i, "readiness probe not ready"],
  [/rollout|progressdeadline|replicas? (mismatch|unavailable)/i, "rollout stuck replicas"],
  [/quota|limitrange|exceeded quota/i, "quota exceeded limitrange namespace"],
  [/namespace .*terminating|terminating namespace/i, "namespace stuck terminating finalizers"],
  [/mountvolume|failedmount|failedattach|multi-attach|already attached/i, "volume mount attach containercreating"],
  [/secret .*not found|configmap .*not found|couldn'?t find key/i, "secret configmap createcontainerconfigerror"],
  [/restarting|crash ?loop|back-off restarting|exit code [1-9]/i, "crashloopbackoff restarting"],
];
export function expandQuery(q = "") {
  const add = OPS_TERMS.filter(([re]) => re.test(q)).map(([, w]) => w);
  return add.length ? `${q} ${add.join(" ")}` : q;
}

/** How well the best SOP matches: the share of the problem's distinctive words it contains. */
const MATCH_MIN = 0.35;
// Words that describe time, people or grammar, not the problem: left out of the match share.
const GENERIC = new Set("has have been longer than for minutes minute hours hour days day two three last night after before since keeps keep still again our users customers page get gets got won't can't cannot didn't doesn't when while state using being more less".split(" "));

/**
 * Hybrid search over the library, with a second, corrective search when the
 * first match is weak, and an honest "no SOP covers this" when both are.
 * deps: { docs, vectors (Map chunkId→{vec}), embed?(texts)→vecs, rerank?(query, texts)→scores, graph?: { names: [...] } }
 * Returns { query, hits, method, considered, match: { strength, coverage, sop }, weak }.
 */
export async function retrieve(s, opts = {}) {
  const first = await search(s, queryOf(s), opts);
  if (!first.weak || opts.requery === false) return first;
  const ev = evidenceOf(s);
  if (!ev) return first;
  const second = await search(s, `${queryOf(s)} ${ev}`, opts);
  const better = (second.match.coverage || 0) > (first.match.coverage || 0) ? second : first;
  return { ...better, method: `${better.method}+requery`, requeried: true };
}

async function search(s, rawQuery, { docs = [], vectors = new Map(), embed = null, rerank = null, graph = null, cluster = null, version = null, k = 8, templates = [], common = new Set() } = {}) {
  const q = expandQuery(rawQuery);
  const keys = incidentKeys(s);
  const live = docs.filter((d) => d.status !== "draft" && d.status !== "quarantined");
  const declared = live.some((d) => d.kind === "sop" && d.appliesTo.some((a) => keys.includes(a)));
  const usable = docs.filter((d) => docApplies(d, s, { cluster, version, strict: declared }).ok);
  const chunks = usable.flatMap((d) => d.chunks.map((c) => ({ ...c, doc: d })));
  const none = { strength: "none", coverage: 0, sop: null };
  if (!chunks.length) return { query: q, hits: [], method: "none", considered: docs.length, match: none, weak: true };
  // Names (workload, namespace, neighbours) steer ranking but say nothing about the problem.
  const names = new Set([s.target, s.namespace, s.cluster, s.node, ...(graph?.names || [])].filter(Boolean).map((x) => String(x).toLowerCase()));
  const nameTok = new Set([...names].flatMap((n) => tokens(n)));
  const qt = tokens(q);
  // BM25
  const N = chunks.length;
  const df = new Map();
  const toks = chunks.map((c) => { const t = tokens(`${c.doc.title} ${c.heading || ""} ${c.text}`); for (const w of new Set(t)) df.set(w, (df.get(w) || 0) + 1); return t; });
  const avg = toks.reduce((a, t) => a + t.length, 0) / N || 1;
  const bm = chunks.map((c, i) => {
    const tf = new Map(); for (const w of toks[i]) tf.set(w, (tf.get(w) || 0) + 1);
    let sc = 0;
    for (const w of new Set(qt)) { const f = tf.get(w); if (!f) continue; const idf = Math.log(1 + (N - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5)); sc += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * toks[i].length / avg)); }
    return sc;
  });
  const bmMax = Math.max(...bm, 1e-9);
  // Meaning (embeddings)
  let dense = null, method = "keyword";
  if (embed && vectors.size) {
    try {
      const [qv] = (await embed([q])) || [];
      if (qv) {
        const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; };
        dense = chunks.map((c) => (vectors.get(c.id)?.vec ? cos(qv, vectors.get(c.id).vec) : null));
        if (dense.some((x) => x != null)) method = "hybrid"; else dense = null;
      }
    } catch { dense = null; }
  }
  // Log template (Drain): an SOP whose log signature matches a template that is new
  // or surging in this incident. Document-level: every chunk of that SOP carries it.
  const sig = templates.length ? signatureScores(usable.filter((d) => d.kind === "sop"), templates, { common }) : new Map();
  const tpl = sig.size ? chunks.map((c) => sig.get(c.doc.id)?.score ?? null) : null;
  if (tpl) method = method === "hybrid" ? "hybrid+template" : "keyword+template";
  // Fusion. Hybrid: Reciprocal Rank Fusion (rank-based, so keyword, meaning and
  // log-template scores need no tuning against each other), scaled to 0..1.
  let base = bm.map((x) => x / bmMax);
  if (dense || tpl) {
    const rankOf = (vals) => { const r = new Array(vals.length).fill(null); vals.map((v, i) => [v, i]).filter(([v]) => v != null && v > 0).sort((a, b) => b[0] - a[0]).forEach(([, i], n) => { r[i] = n + 1; }); return r; };
    const rb = rankOf(bm), rd = dense ? rankOf(dense) : [], rt = tpl ? rankOf(tpl) : [], K = 60;
    const rrf = chunks.map((_, i) => (rb[i] ? 1 / (K + rb[i]) : 0) + (rd[i] ? 1 / (K + rd[i]) : 0) + (rt[i] ? 1 / (K + rt[i]) : 0));
    const hi = Math.max(...rrf), lo = Math.min(...rrf);
    base = rrf.map((x) => (hi > lo ? (x - lo) / (hi - lo) : 0));
  }
  const scored = chunks.map((c, i) => {
    let sc = base[i];
    const why = [];
    if (c.doc.kind === "sop" && c.doc.appliesTo.some((a) => keys.includes(a))) { sc += 0.6; why.push("covers this alert"); }
    const sm = sig.get(c.doc.id);
    if (sm) { sc += sm.exact ? 0.45 : 0.25; why.push(sm.exact ? "log signature matched" : "log signature similar"); }
    const low = `${c.doc.title} ${c.text}`.toLowerCase();
    const hitNames = [...names].filter((n) => n.length > 2 && low.includes(n));
    if (c.doc.service && names.has(String(c.doc.service).toLowerCase())) { sc += 0.2; why.push("service card of this workload"); }
    else if (c.doc.kind === "architecture" && (c.doc.services || []).some((x) => names.has(x))) { sc += 0.25; why.push("architecture of this application"); }
    else if (hitNames.length) { sc += Math.min(0.25, 0.1 * hitNames.length); why.push(`mentions ${hitNames.slice(0, 2).join(", ")}`); }
    if (/^§3|fix|steps|procedure|resolution/i.test(`${c.section} ${c.heading || ""}`) && c.doc.kind === "sop") sc += 0.05;
    return { chunk: c, score: sc, why, dense: dense ? dense[i] : null };
  }).sort((a, b) => b.score - a.score);
  let top = scored.slice(0, Math.max(k * 3, 12));
  if (rerank) {
    try {
      const r = await rerank(q, top.map((x) => x.chunk.text));
      if (Array.isArray(r) && r.length === top.length) { top = top.map((x, i) => ({ ...x, score: 0.5 * x.score + 0.5 * r[i] })).sort((a, b) => b.score - a.score); method += "+rerank"; }
    } catch { /* keep the hybrid order */ }
  }

  // How strong is the best SOP? Declared (applies_to) beats everything; otherwise
  // the share of the problem's distinctive words (not names) the SOP contains,
  // or a close meaning match. Below that, no SOP is used.
  const bestSop = top.find((x) => x.chunk.doc.kind === "sop")?.chunk.doc || null;
  const match = { ...none };
  if (bestSop) {
    match.sop = bestSop.id;
    if (bestSop.appliesTo.some((a) => keys.includes(a))) { match.strength = "declared"; match.coverage = 1; }
    else {
      const sopDocs = usable.filter((d) => d.kind === "sop");
      const docTok = new Map(sopDocs.map((d) => [d.id, new Set(tokens(`${d.title} ${d.sections.map((x) => `${x.heading} ${x.text}`).join(" ")}`))]));
      const terms = [...new Set(tokens(q))].filter((w) => !nameTok.has(w) && !GENERIC.has(w) && !/^\d{1,2}$/.test(w));
      const idf = (w) => { const n = [...docTok.values()].filter((t) => t.has(w)).length; return Math.log(1 + (sopDocs.length + 1) / (n + 0.5)); };
      const mine = docTok.get(bestSop.id);
      const all = terms.reduce((a, w) => a + idf(w), 0);
      match.coverage = all ? Math.round((terms.filter((w) => mine.has(w)).reduce((a, w) => a + idf(w), 0) / all) * 100) / 100 : 0;
      const denseBest = Math.max(...top.filter((x) => x.chunk.doc.id === bestSop.id).map((x) => x.dense ?? 0), 0);
      match.strength = match.coverage >= MATCH_MIN || denseBest >= 0.62 || sig.get(bestSop.id)?.exact ? "strong" : "weak";
    }
  }
  const weak = match.strength !== "declared" && match.strength !== "strong";

  const perDoc = new Map();
  const diverse = top.filter((x) => { const n = perDoc.get(x.chunk.doc.id) || 0; perDoc.set(x.chunk.doc.id, n + 1); return n < 3; });
  // A weak SOP is kept for reference but marked, and never ranked as the answer.
  const kept = diverse.slice(0, k).filter((x) => x.score > 0.12).map((x) => (weak && x.chunk.doc.kind === "sop" ? { ...x, why: [...x.why, "weak match"] } : x));
  // Parent section: the model sees the whole section a passage comes from, and
  // the chosen SOP's fix section is always included.
  const sectionText = (d, id, fallback) => { const sec = d.sections.find((x) => x.id === id); return (sec ? `${sec.heading}\n${sec.text}` : fallback).slice(0, 1500); };
  if (!weak && bestSop && !kept.some((x) => x.chunk.doc.id === bestSop.id && /^§3/.test(x.chunk.section))) {
    const fixSec = bestSop.sections.find((x) => /fix|resolution|remediation|procedure/i.test(x.heading || "")) || bestSop.sections.find((x) => x.id === "§3");
    const ch = fixSec && bestSop.chunks.find((c) => c.section === fixSec.id);
    if (ch) {
      const at = kept.findIndex((x) => x.chunk.doc.id === bestSop.id);
      kept.splice(at + 1, 0, { chunk: { ...ch, doc: bestSop }, score: (kept[at]?.score || 0.5) - 0.01, why: [`fix section of ${bestSop.id}`] });
    }
  }
  const hits = kept.map((x) => ({
    chunkId: x.chunk.id, docId: x.chunk.doc.id, title: x.chunk.doc.title, kind: x.chunk.doc.kind, section: x.chunk.section, heading: x.chunk.heading,
    text: sectionText(x.chunk.doc, x.chunk.section, x.chunk.text), score: Math.round(x.score * 100) / 100, why: x.why,
    source: x.chunk.doc.source, sourceRef: x.chunk.doc.sourceRef, owner: x.chunk.doc.owner, updatedAt: x.chunk.doc.updatedAt,
    level: x.chunk.doc.access?.level || "internal",
  }));
  // Per-signal view for the UI ("How the SOP was found"): each signal's best SOP and its score.
  const bestBy = (score) => { let b = null; chunks.forEach((c, i) => { const v = score(i); if (c.doc.kind === "sop" && v != null && v > 0 && (!b || v > b.v)) b = { v, doc: c.doc }; }); return b; };
  const kb = bestBy((i) => bm[i] / bmMax), dn = dense ? bestBy((i) => dense[i]) : null;
  const tb = sig.size ? [...sig.entries()].sort((a, b) => b[1].score - a[1].score)[0] : null;
  const signals = [
    { signal: "keywords", label: "Keywords (BM25)", sop: kb?.doc.id || null, title: kb?.doc.title || null, score: kb && bestSop && kb.doc.id === bestSop.id ? match.coverage : kb ? Math.round(kb.v * 100) / 100 : 0 },
    ...(dn ? [{ signal: "meaning", label: "Meaning (embeddings, kNN)", sop: dn.doc.id, title: dn.doc.title, score: Math.round(dn.v * 100) / 100 }] : []),
    ...(tb ? [{ signal: "template", label: "Log template (Drain)", sop: tb[0], title: usable.find((d) => d.id === tb[0])?.title || tb[0], score: tb[1].score, exact: tb[1].exact, signature: { id: tb[1].signature.id, template: tb[1].signature.template, source: tb[1].signature.source || "sop" }, template: { id: tb[1].template.id, status: tb[1].template.status } }] : []),
  ];
  if (sig.get(match.sop)) match.template = { exact: sig.get(match.sop).exact, score: sig.get(match.sop).score, signatureId: sig.get(match.sop).signature.id, templateId: sig.get(match.sop).template.id };
  return { query: q, hits, method, considered: usable.length, match, weak, signals };
}

/* ───────────── the fix plan ───────────── */

/** Fill {placeholders} from the incident and its prepared fix. */
export function fill(cmd = "", s = {}) {
  const m = s.remediation || {};
  const v = {
    namespace: s.namespace, workload: s.target, name: s.target, container: m.container || s.container,
    pod: s.affected?.[0]?.pod || s.pod || null, service: s.service || s.target, operator: s.operator || s.target,
    kind: m.workloadKind ? String(m.workloadKind).toLowerCase() : "deployment",
    pvc: m.pvc || s.target, node: s.node,
    limit: String(m.afterMemory || "").replace(/Mi$/, "") || null, request: String(m.afterRequest || "").replace(/Mi$/, "") || null,
    old_limit: String(m.beforeMemory || "").replace(/Mi$/, "") || null, old_request: String(m.beforeRequest || "").replace(/Mi$/, "") || null,
    size: m.afterStorage || null,
  };
  return String(cmd).replace(/\{([a-z_]+)\}/g, (all, k) => (v[k] ? String(v[k]) : all));
}

/** What a command does, by verb, to compare an SOP's fix with the prepared one. */
export function actionOf(cmd = "") {
  const c = String(cmd);
  if (/set resources|limits=memory|resources\.limits\.memory/i.test(c)) return "increase_memory";
  if (/rollout undo/i.test(c)) return "rollout_undo";
  if (/rollout restart|delete pod/i.test(c)) return "rollout_restart";
  if (/scale .*--replicas/i.test(c)) return "scale";
  if (/patch pvc|storage/i.test(c)) return "expand_pvc";
  return null;
}

/** How often this kind of fix worked: here, on other clusters, and rolled back. */
export function provenOf(s, all = [], sameCluster = (a, b) => a === b) {
  const action = s.remediation?.action;
  if (!action) return { here: 0, elsewhere: 0, failed: 0 };
  const like = all.filter((x) => x.id !== s.id && x.remediation?.action === action && (x.rule === s.rule || x.signal === s.signal));
  const ok = (x) => x.verification?.ok && !(x.history || []).some((h) => h.to === "rolled_back");
  return {
    here: like.filter((x) => sameCluster(x.cluster, s.cluster) && ok(x)).length,
    elsewhere: like.filter((x) => !sameCluster(x.cluster, s.cluster) && ok(x)).length,
    failed: like.filter((x) => sameCluster(x.cluster, s.cluster) && x.remediation && (x.history || []).some((h) => h.to === "rolled_back" || h.to === "failed")).length,
    clusters: [...new Set(like.filter((x) => !sameCluster(x.cluster, s.cluster) && ok(x)).map((x) => x.cluster))].slice(0, 3),
  };
}

/**
 * The plan. facts: { hits, docs, proven, version, workloadExists, simulation }
 * Confidence = documented + proven + applies now + dry run / Ops Twin + reversible (20 each), minus penalties.
 */
export function planFix(s = {}, { hits = [], docs = [], proven = { here: 0, elsewhere: 0, failed: 0 }, workloadExists = null, version = null, ai = null } = {}) {
  const rem = s.remediation || {};
  const byId = new Map(docs.map((d) => [d.id, d]));
  const sopHits = hits.filter((h) => h.kind === "sop" && !(h.why || []).includes("weak match"));
  const closest = hits.find((h) => h.kind === "sop" && (h.why || []).includes("weak match"));
  const best = sopHits[0] ? byId.get(sopHits[0].docId) : null;
  const card = hits.find((h) => h.kind === "service") || hits.find((h) => h.kind === "architecture");
  // Steps: from the best SOP's fix section; each step quotes it.
  let steps = (best?.steps || []).slice(0, 8).map((st) => ({
    title: st.title, detail: [st.expect && `expect: ${st.expect}`, st.verify && `verify: ${st.verify}`].filter(Boolean).join(" · ") || null,
    command: st.command ? fill(st.command, s) : null,
    quote: { docId: best.id, title: best.title, section: st.section, text: (st.why || st.text).slice(0, 220) },
    aiAdded: false,
  }));
  if (ai?.steps?.length) steps = ai.steps;
  // The prepared fix (sized, dry-run) must be in the plan: if no step does the same thing, it is added and marked.
  const prepared = rem.command && actionOf(rem.command);
  if (rem.command && !steps.some((x) => x.command && actionOf(x.command) === prepared)) {
    steps.push({ title: rem.description || "Apply the prepared fix", detail: s.dryRunOk ? "dry run passed" : null, command: rem.command, quote: null, aiAdded: true, prepared: true });
  } else steps = steps.map((x) => (x.command && actionOf(x.command) === prepared ? { ...x, command: rem.command, prepared: true } : x));
  const rollback = (best?.rollback || []).slice(0, 4).map((st) => ({ title: st.title, command: st.command ? fill(st.command, s) : null, quote: { docId: best.id, section: st.section } }));

  // Three-way check
  const sopAction = (best?.steps || []).map((x) => x.command && actionOf(x.command)).find(Boolean) || null;
  const conflict = best && sopAction && prepared && sopAction !== prepared && sopAction !== "scale"
    ? `${best.id} says to ${sopAction.replace(/_/g, " ")}${proven.failed >= 2 ? `, which did not hold ${proven.failed} times here` : ""}; the prepared fix (${prepared.replace(/_/g, " ")}) is recommended instead`
    : null;
  // Cite the fix section when it was retrieved; list other SOPs only when they rank close to the best.
  const citeSec = (sopHits.find((h) => h.docId === best?.id && /^§3/.test(h.section)) || sopHits[0])?.section;
  const others = sopHits.filter((h) => h.docId !== best?.id && h.score >= 0.8 * sopHits[0].score).map((h) => h.docId).filter((x, i, a) => a.indexOf(x) === i).slice(0, 2);
  const documented = best ? { ok: true, text: `${best.id} ${citeSec}${best.updatedAt ? ` (updated ${String(best.updatedAt).slice(0, 10)})` : ""}${best.owner ? `, owner ${best.owner}` : ""}${others.map((x) => ` · ${x}`).join("")}` }
    : { ok: false, text: closest ? `No SOP clearly covers this problem — the closest, ${closest.docId}, is only a weak match, so it is shown for reference and not used` : "No SOP covers this problem yet — the fix comes from the evidence and past fixes" };
  const provenC = { ok: proven.here + proven.elsewhere > 0 && proven.failed < 2, text: proven.here + proven.elsewhere ? `worked ${proven.here}× here${proven.elsewhere ? `, ${proven.elsewhere}× on ${proven.clusters?.join(", ") || "other clusters"}` : ""}${proven.failed ? ` · ${proven.failed} rolled back` : ", never rolled back"}` : "Not used on this cluster before" };
  const checks = [];
  if (workloadExists != null) checks.push(workloadExists ? `${rem.workloadKind || "workload"}/${s.target} exists` : `${s.target} not found`);
  if (rem.sizing) checks.push(rem.sizing.fits ? "fits the node and quota" : "does not fit the node or quota");
  if (version) checks.push(best && best.scope?.openshift ? (versionOk(best.scope.openshift, version) ? `OpenShift ${version} supports it` : `SOP written for OpenShift ${best.scope.openshift}`) : `OpenShift ${version}`);
  if (s.dryRunOk) checks.push("dry run passed");
  const appliesOk = workloadExists !== false && rem.sizing?.fits !== false && (!best?.scope?.openshift || versionOk(best.scope.openshift, version));
  const applies = { ok: appliesOk && !!rem.command, text: rem.command ? checks.join(" · ") || "preconditions not checked" : "No safe automatic fix prepared" };

  // Confidence from parts
  const parts = {
    documented: !best ? 0 : sopHits[0].why.includes("covers this alert") ? 20 : 13,
    proven: proven.here + proven.elsewhere === 0 ? 4 : Math.min(20, 10 + 3 * proven.here + proven.elsewhere) - 6 * proven.failed,
    applies: !rem.command ? 0 : 20 - (workloadExists === false ? 12 : 0) - (rem.sizing?.fits === false ? 10 : 0) - (best?.scope?.openshift && !versionOk(best.scope.openshift, version) ? 8 : 0),
    dryRun: (s.dryRunOk ? 14 : 4) + (s.simulation?.verdict === "safe" || s.simulation?.safe ? 6 : s.simulation ? 2 : 0),
    reversible: rem.reversible ? 18 + (s.gitops || rem.gitops ? 2 : 0) : rem.command ? 6 : 0,
  };
  for (const k of Object.keys(parts)) parts[k] = Math.max(0, Math.min(20, Math.round(parts[k])));
  const penalties = [];
  const added = steps.filter((x) => x.aiAdded && !x.prepared).length;
  if (added) penalties.push({ points: 3 * added, why: `${added} step${added === 1 ? "" : "s"} not in any document` });
  if (conflict) penalties.push({ points: 5, why: "the SOP and past results disagree" });
  const total = Math.max(0, Object.values(parts).reduce((a, b) => a + b, 0) - penalties.reduce((a, p) => a + p.points, 0));

  return {
    at: new Date().toISOString(),
    summary: ai?.summary || plainSummary(s, best),
    sources: [...new Map(hits.map((h) => [`${h.docId}${h.section}`, { docId: h.docId, title: h.title, kind: h.kind, section: h.section, heading: h.heading, quote: h.text.slice(0, 260), source: h.source, url: h.sourceRef?.url || null, owner: h.owner, updatedAt: h.updatedAt, why: h.why }])).values()].slice(0, 6),
    service: card ? { docId: card.docId, title: card.title } : null,
    steps, rollback,
    checks: { documented, proven: provenC, applies },
    conflict,
    confidence: { total, parts, penalties },
    commandCount: steps.filter((x) => x.command).length,
  };
}

/** The fix in plain words when no AI wrote it. */
export function plainSummary(s, best) {
  const m = s.remediation || {};
  const gitops = s.gitops || m.gitops || /argo/i.test(`${s.rca?.rootCause || ""} ${s.recurrenceWhy || ""}`);
  if (m.action === "increase_memory") return `Give ${s.target} ${m.afterMemory}${m.afterRequest ? ` of memory (request ${m.afterRequest})` : " of memory"}${gitops ? " and save it in Git so Argo CD keeps it" : ""}.`;
  if (m.action === "rollout_undo") return `Roll ${s.target} back to its previous version.`;
  if (m.action === "rollout_restart") return `Restart ${s.target} one pod at a time.`;
  if (m.action === "expand_pvc") return `Grow the ${s.target} volume to ${m.afterStorage}.`;
  if (m.action === "scale") return `Run ${s.target} with ${m.afterReplicas ?? "more"} replicas.`;
  if (m.description) return `${m.description}.`;
  return best ? `Follow ${best.id}: ${best.title}.` : "No safe automatic fix — a person needs to decide.";
}

/** The prompt that asks the root cause engine for the plan, citing only the sections given. */
export function planPrompt(s, hits) {
  return `Incident: ${s.title} (${s.namespace}/${s.target}).
Root cause: ${s.rca?.rootCause || "unknown"}
Prepared fix (sized from measurements, dry run ${s.dryRunOk ? "passed" : "not run"}): ${s.remediation?.description || ""} — ${s.remediation?.command || "none"}

Documents (cite by [docId section]). ${FENCE_RULE}
${hits.map((h) => fence(`${h.docId} ${h.section}`, `${h.title} — ${h.heading || ""}\n${h.text.slice(0, 700)}`)).join("\n\n")}

Write the fix plan for a person approving it. Use ONLY the documents and the prepared fix; do not invent commands, links or steps that skip approval.
Return JSON: {"summary": "one sentence, plain words, what will change", "steps": [{"title": "...", "detail": "short", "cite": "docId §n" or null}]}
Max 6 steps. A step not supported by a document must have cite null.`;
}

/** Keep the AI's plan only where its citations are real; uncited steps are marked. */
export function validateAiPlan(ai, hits) {
  if (!ai || !Array.isArray(ai.steps) || !ai.steps.length) return null;
  const known = new Map(hits.map((h) => [`${h.docId} ${h.section}`.toLowerCase(), h]));
  const steps = ai.steps.slice(0, 6).map((st) => {
    const c = String(st.cite || "").replace(/[[\]]/g, "").trim().toLowerCase();
    const h = c ? known.get(c) || [...known.entries()].find(([k]) => c.startsWith(k) || k.startsWith(c))?.[1] : null;
    return { title: String(st.title || "").slice(0, 160), detail: st.detail ? String(st.detail).slice(0, 240) : null, command: null, quote: h ? { docId: h.docId, title: h.title, section: h.section, text: h.text.slice(0, 220) } : null, aiAdded: !h };
  }).filter((x) => x.title);
  // Output check: AI text that adds links, commands or approval shortcuts is a sign the
  // documents steered it. Then the whole AI plan is dropped and the SOP's own steps are used.
  const bad = [ai.summary, ...steps.flatMap((x) => [x.title, x.detail])].flatMap((t) => checkAiText(t));
  if (bad.length) return { rejected: true, why: [...new Set(bad)] };
  return steps.length ? { summary: ai.summary ? String(ai.summary).slice(0, 300) : null, steps } : null;
}

/* ───────────── SOP against the live cluster ───────────── */

const REMOVED_FLAGS = [
  { re: /--heapster-namespace\S*/, since: "4.16", why: "Heapster was removed; metrics come from the metrics API", fix: "" },
  { re: /\bkubectl run\b.*--generator\S*/, since: "4.6", why: "--generator was removed from kubectl run", fix: "" },
  { re: /\boc rollout latest\b/, since: "4.14", why: "DeploymentConfigs are deprecated; use a Deployment and oc rollout restart", fix: "oc rollout restart" },
  { re: /\boc adm top\b(?!\s+(pods|nodes|images))/, since: "4.0", why: "oc adm top needs pods or nodes", fix: "oc adm top pods" },
];
const KIND_API = { deploy: ["apps/v1", "deployments"], deployment: ["apps/v1", "deployments"], statefulset: ["apps/v1", "statefulsets"], sts: ["apps/v1", "statefulsets"], daemonset: ["apps/v1", "daemonsets"], ds: ["apps/v1", "daemonsets"] };

/**
 * Steps that would fail as written. deps: { get(path), version, now }.
 * Commands with {placeholders} are not checked for names (they are filled per incident).
 */
export async function driftCheck(doc, { get, version = null, now = Date.now(), graphNames = [] } = {}) {
  const findings = [];
  const steps = [...(doc.steps || []), ...(doc.rollback || [])];
  for (const st of steps) for (const cmd of st.commands?.length ? st.commands : st.command ? [st.command] : []) {
    for (const f of REMOVED_FLAGS) if (f.re.test(cmd) && (!version || versionOk(`>=${f.since}`, version))) {
      findings.push({ section: st.section, step: st.n, kind: "removed", text: `${f.why} (OpenShift ${version || f.since}+)`, before: cmd, after: f.fix ? cmd.replace(f.re, f.fix) : cmd.replace(f.re, "").replace(/\s{2,}/g, " ").trim() });
    }
    if (/\{[a-z_]+\}/.test(cmd) || !get) continue;
    const ns = (cmd.match(/(?:-n|--namespace)[= ]([a-z0-9-]+)/) || [])[1];
    for (const m of cmd.matchAll(/\b(deploy|deployment|statefulset|sts|daemonset|ds)\/([a-z0-9-]+)/g)) {
      if (!ns) continue;
      const [api, plural] = KIND_API[m[1]];
      const exists = await get(`/apis/${api}/namespaces/${ns}/${plural}/${m[2]}`).then(() => true).catch((e) => (e?.status === 404 || /404|not found/i.test(e?.message || "") ? false : null));
      if (exists !== false) continue;
      // What it is called now: a workload in the namespace whose name contains the old one.
      let now2 = null;
      for (const [k, [a2, p2]] of Object.entries({ deployment: KIND_API.deploy, statefulset: KIND_API.sts })) {
        const items = (await get(`/apis/${a2}/namespaces/${ns}/${p2}`).catch(() => null))?.items || [];
        const hit = items.find((x) => x.metadata?.name?.includes(m[2]) || m[2].includes(x.metadata?.name || "~"));
        if (hit) { now2 = `${k}/${hit.metadata.name}`; break; }
      }
      if (!now2) { const g = graphNames.find((x) => x.includes(m[2])); if (g) now2 = `deployment/${g}`; }
      findings.push({ section: st.section, step: st.n, kind: "renamed", text: now2 ? `${m[1]}/${m[2]} does not exist in ${ns}; ${now2} serves it now` : `${m[1]}/${m[2]} does not exist in ${ns}`, before: cmd, after: now2 ? cmd.replace(`${m[1]}/${m[2]}`, now2) : null });
    }
  }
  // Review overdue
  const every = String(doc.reviewEvery || "").match(/(\d+)\s*(day|week|month|year)/i);
  if (doc.lastReviewed && every) {
    const days = Number(every[1]) * { day: 1, week: 7, month: 30, year: 365 }[every[2].toLowerCase()];
    const due = Date.parse(doc.lastReviewed) + days * 86400000;
    if (Number.isFinite(due) && due < now) findings.push({ section: "§0", step: null, kind: "review", text: `review was due ${new Date(due).toISOString().slice(0, 10)} (every ${doc.reviewEvery})`, before: null, after: null });
  }
  return { docId: doc.id, at: new Date(now).toISOString(), version, findings, status: findings.some((f) => f.kind !== "review") ? "out of date" : findings.length ? "review due" : "current" };
}

/* ───────────── a new SOP from a verified fix ───────────── */

/** Markdown SOP drafted from a verified fix that no document covered. Names become placeholders. */
export function draftFromFix(s = {}) {
  const m = s.remediation || {};
  // The workload first: its name often contains the namespace ("mlflow-server" in "mlflow").
  const ph = (t = "") => String(t).split(s.target || "\u0000").join("{workload}").split(s.namespace || "\u0000").join("{namespace}");
  const rule = s.rule || String(s.signature || "").split(":")[0] || "incident";
  const id = `DRAFT-${rule}-${s.namespace || "ns"}-${s.target || "wl"}`.replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 70);
  const ev = (s.rca?.evidenceItems || []).slice(0, 3).map((e, i) => `${i + 1}. **Check:** ${ph(e.text).slice(0, 200)}`);
  return `---
id: ${id}
title: ${JSON.stringify(`${s.signal || rule} — drafted from ${s.incidentNumber || s.id}`)}
owner: unassigned
applies_to: [${rule}]
scope:
  namespaces: ["${s.namespace || "*"}"]
risk: ${m.risk || "medium"}
reversible: ${!!m.reversible}
status: draft
last_reviewed: ${new Date().toISOString().slice(0, 10)}
review_every: 6 months
related: [${s.incidentNumber || ""}]
---

# ${s.signal || rule} on {workload}

## 1. Symptoms
- ${ph(s.rca?.impact || s.title || "")}
${(s.rca?.logPatterns?.changed || []).filter((t) => t.status === "new").slice(0, 3).length ? `\nLog lines seen (mined into log signatures on approval):\n\n\`\`\`\n${(s.rca.logPatterns.changed.filter((t) => t.status === "new").slice(0, 3).map((t) => ph(t.template))).join("\n")}\n\`\`\`\n` : ""}
## 2. Confirm
${ev.join("\n") || "1. **Check:** the evidence the incident was raised on."}

## 3. Fix
1. **Step:** ${ph(m.description || "Apply the fix")}
   **Command:** \`${ph(m.command || "")}\`
   **Verify:** ${ph(s.verification?.summary || "pods ready, no new restarts")}
   **Why:** ${ph(s.rca?.rootCause || "").slice(0, 240)}

## 4. Rollback
1. Undo with the change ledger (Incidents → All incidents → Fixes applied), or revert the Git change.

## 5. When not to do this
- Review before approving: drafted by TCS Agentic AI from ${s.incidentNumber || s.id}, verified on ${String(s.resolvedAt || "").slice(0, 10)}.

## 6. Escalate to
- Owner to be set.
`;
}

/**
 * Two models' plans from the same passages: do they rely on the same SOP sections?
 * Agree when most cited sections are shared (or neither cites any).
 */
export function comparePlans(a, b) {
  if (!a || !b) return null;
  const cites = (p) => new Set(p.steps.filter((x) => x.quote).map((x) => `${x.quote.docId} ${x.quote.section}`));
  const A = cites(a), B = cites(b);
  const both = [...A].filter((x) => B.has(x)).length, union = new Set([...A, ...B]).size;
  const overlap = union ? both / union : 1;
  const extra = b.steps.filter((x) => !x.quote || !A.has(`${x.quote.docId} ${x.quote.section}`)).map((x) => x.title).slice(0, 2);
  return { agrees: overlap >= 0.5, overlap: Math.round(overlap * 100), onlyOther: extra };
}

/* ───────────── SOP updates proposed from real incidents ───────────── */

/** An SOP as Markdown (its front matter kept), with extra lines added under sections. */
export function sopMarkdownWith(doc, additions = []) {
  const head = doc.raw && /^---\n[\s\S]*?\n---\n/.exec(doc.raw)?.[0];
  // No original text kept: rebuild the header from what was parsed (JSON values are valid YAML).
  const j = (v) => JSON.stringify(v);
  const meta = [["id", doc.id], ["title", doc.title], ["owner", doc.owner], ["type", doc.kind !== "sop" ? doc.kind : null], ["service", doc.service],
    ["applies_to", doc.appliesTo?.length ? doc.appliesTo : null], ["services", doc.services?.length ? doc.services : null],
    ["scope", doc.scope && (doc.scope.clusters?.length || doc.scope.namespaces?.length || doc.scope.openshift) ? Object.fromEntries(Object.entries(doc.scope).filter(([, v]) => (Array.isArray(v) ? v.length : v))) : null],
    ["access", doc.access && doc.access.level !== "internal" ? doc.access : null], ["risk", doc.risk], ["reversible", doc.reversible], ["gitops", doc.gitops],
    ["last_reviewed", new Date().toISOString().slice(0, 10)], ["review_every", doc.reviewEvery], ["related", doc.related?.length ? doc.related : null]];
  const front = head || `---\n${meta.filter(([, v]) => v != null).map(([k, v]) => `${k}: ${j(v)}`).join("\n")}\n---\n`;
  const body = (doc.sections || []).filter((x) => x.id !== "§D").map((x) => {
    const add = additions.filter((a) => a.section === x.id).map((a) => a.text);
    const h = x.level > 1 ? `${"#".repeat(x.level)} ${x.id.slice(1)}. ${x.heading}` : `# ${x.heading}`;
    return [h, "", x.text.trim(), ...(add.length ? ["", ...add] : [])].join("\n");
  }).join("\n\n");
  return `${front}\n${body}\n`;
}

/**
 * What an incident teaches an SOP it used. Three cases, each a proposed change
 * for the owner to approve, never applied on its own:
 *   - a verified fix the SOP does not contain → add it as a step (§3);
 *   - the SOP's fix was rolled back or failed → a warning (§5);
 *   - the fix kept being set back (Git / Argo CD / Helm owns the value) → a
 *     permanent-fix note (§3), so the problem stops recurring.
 * → { docId, kind, reasons, additions, key } | null
 */
export function sopUpdateFor(s = {}, doc = null) {
  if (!doc || doc.kind !== "sop" || doc.status !== "current") return null;
  const m = s.remediation || {};
  const ph = (t = "") => String(t).split(s.target || "\u0000").join("{workload}").split(s.namespace || "\u0000").join("{namespace}");
  const ref = `${s.incidentNumber || s.id}${s.resolvedAt || s.detectedAt ? `, ${String(s.resolvedAt || s.detectedAt).slice(0, 10)}` : ""}`;
  const fixSec = (doc.sections || []).find((x) => /fix|resolution|remediation|procedure/i.test(x.heading || "") && !/rollback/i.test(x.heading || ""))?.id || "§3";
  const warnSec = (doc.sections || []).find((x) => /when not|caution|warning/i.test(x.heading || ""))?.id || fixSec;
  const docActions = new Set((doc.steps || []).map((x) => x.command && actionOf(fill(x.command, s))).filter(Boolean));
  const rolledBack = (s.history || []).some((h) => h.to === "rolled_back" || h.to === "failed") || s.state === "rolled_back";
  const setBack = (s.rca?.hypotheses || []).some((h) => h.id === "setback" && h.status === "confirmed");
  const out = [];
  if (s.verification?.ok && !s.selfHealed && !rolledBack && m.command && actionOf(m.command) && !docActions.has(actionOf(m.command))) {
    out.push({ kind: "add-step", section: fixSec, reason: `A fix not in this SOP resolved ${ref} and was verified: ${m.description || actionOf(m.command).replace(/_/g, " ")}.`,
      text: `${(doc.steps || []).filter((x) => x.section === fixSec).length + 1}. **Step:** ${ph(m.description || "Apply the fix")}\n   **Command:** \`${ph(m.command)}\`\n   **Verify:** ${ph(s.verification?.summary || "pods ready, no new restarts")}\n   **Why:** worked on ${ref}; ${ph(m.rationale || s.rca?.rootCause || "").slice(0, 200)}` });
  }
  if (rolledBack && m.command && docActions.has(actionOf(m.command))) {
    out.push({ kind: "warning", section: warnSec, reason: `Following this SOP's fix did not hold on ${ref}: it was rolled back.`,
      text: `- **Seen on ${ref}:** ${ph(m.description || "the fix")} was rolled back${s.verification?.summary ? ` (${ph(s.verification.summary)})` : ""}. Check the root cause before repeating it.` });
  }
  if (setBack) {
    out.push({ kind: "permanent-fix", section: fixSec, reason: `On ${ref} the fix kept being set back: Git, Argo CD or Helm re-applies the old value.`,
      text: `- **Permanent fix:** if Argo CD, Helm or a pipeline manages {workload}, make this change in Git (or the Helm values). A change made only on the cluster is set back at the next sync, and the incident returns (seen on ${ref}).` });
  }
  if (!out.length) return null;
  return { docId: doc.id, title: doc.title, owner: doc.owner || null, incident: s.incidentNumber || s.id, sessionId: s.id, reasons: out.map((x) => x.reason), additions: out.map(({ section, text, kind }) => ({ section, text, kind })), kinds: out.map((x) => x.kind), key: `${doc.id}|${out.map((x) => x.kind).sort().join(",")}|${s.target || ""}` };
}
