/**
 * Answer grounding: are the specific facts in an AI answer backed by data that
 * was actually read for this answer?
 *
 * Checked: resource-like names (pods, nodes, namespaces, deployments, images,
 * error codes) and counted numbers (pods, restarts, replicas, nodes, %,
 * versions). Not checked: general explanations, commands in code blocks,
 * durations and clock times (they are derived, not read verbatim).
 *
 * A sentence with a specific fact that appears in none of the data read is
 * "unverified": removed when the answer can still be changed (non-streaming),
 * struck through and labelled when it has already been shown (streaming).
 * Pure and deterministic.
 */

const STOP = new Set([
  "built-in", "read-only", "step-by-step", "follow-up", "root-cause", "out-of-memory", "non-zero", "re-run", "up-to-date",
  "e-mail", "real-time", "long-term", "short-term", "multi-cluster", "cluster-wide", "namespace-wide", "in-place",
  "high-availability", "well-known", "low-risk", "high-risk", "self-healing", "end-to-end", "on-prem", "x-y", "kubeconfig",
  "openshift", "kubernetes", "kubectl", "oc", "pod", "pods", "node", "nodes", "namespace", "deployment", "service",
  "crashloopbackoff", "imagepullbackoff", "oomkilled", "pending", "running", "completed", "error", "evicted",
  "cluster-admin", "kube-system", "openshift-monitoring", "default", "tier-1", "tier-2", "tier-3", "t-shirt",
  "liveness", "readiness", "readinessprobe", "livenessprobe", "configmap", "secret", "pvc", "pv", "hpa",
]);

/** Strip things that are not claims: fenced code, inline code commands, links. */
function prose(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/@@[A-Z_]+\|[\s\S]*?@@/g, " ")
    .replace(/\]\([^)]*\)/g, "]");
}

/** Split into sentences / list items / table rows, keeping their original text. */
export function sentences(text) {
  const out = [];
  for (const line of prose(text).split("\n")) {
    const l = line.trim();
    if (!l || /^\|?\s*:?-{3,}/.test(l) || /^#{1,6}\s/.test(l) && l.length < 60) continue;
    if (/^\|/.test(l)) { out.push(l); continue; }
    for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z0-9*`"“(])/)) if (s.trim().length > 3) out.push(s.trim());
  }
  return out;
}

const NAME_RE = /`([^`\s]{3,120})`|\b([a-z0-9](?:[a-z0-9.]*-[a-z0-9.-]*[a-z0-9]|[a-z]*\d[a-z0-9.-]*[a-z0-9]))\b/gi;
const NUM_RE = /\b(\d{1,6}(?:\.\d+)?)\s*(%|percent|pods?|restarts?|replicas?|nodes?|containers?|cores?|GiB|MiB|Gi|Mi|GB|MB|vCPUs?|CPUs?|times)\b|\bv?(\d+\.\d+\.\d+)\b/gi;

/** The specific facts in one sentence: names and counted numbers. */
export function claimsOf(sentence) {
  const s = sentence.replace(/https?:\/\/\S+/g, " ");
  const names = new Set(), nums = new Set();
  let m;
  NAME_RE.lastIndex = 0;
  while ((m = NAME_RE.exec(s))) {
    const raw = (m[1] || m[2] || "").replace(/[.,:;)]+$/, "");
    const v = raw.toLowerCase();
    if (v.length < 4 || STOP.has(v) || /^\d+(\.\d+)*$/.test(v) || /^v?\d+\.\d+/.test(v)) continue;
    if (!m[1] && /^[A-Z][a-z]+(-[A-Za-z]+)+$/.test(raw)) continue; // ordinary words: "Pre-check", "Read-only"
    if (m[1] && /\s|^-|^\/|=/.test(raw)) continue; // a command or flag in backticks
    if (m[1] && !/[-\d._/]/.test(raw)) continue;     // a plain word in backticks
    names.add(raw);
  }
  NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(s))) {
    if (m[3]) nums.add(m[3]);
    else if (m[1] && Number(m[1]) > 1) nums.add(m[1]);
  }
  return { names: [...names], nums: [...nums] };
}

/**
 * Data read for the answer, as labelled text: [{ label, text }].
 * Built from the gathered context and every tool result.
 */
export function corpusOf({ context = null, evidence = [], extra = [] } = {}) {
  const parts = [];
  if (context && typeof context === "object") {
    for (const [k, v] of Object.entries(context)) {
      if (v == null || k.startsWith("_skipped")) continue;
      try { parts.push({ label: k.replace(/^_focus/, "").replace(/^target/, ""), text: typeof v === "string" ? v : JSON.stringify(v) }); } catch { /* circular */ }
    }
  }
  for (const e of evidence || []) parts.push({ label: e.tool || "tool", text: `${JSON.stringify(e.args || {})} ${e.body || ""}` });
  for (const x of extra || []) parts.push(x);
  return parts.map((p) => ({ label: p.label, text: String(p.text || "").toLowerCase() }));
}

const has = (text, needle, isNum) => {
  if (!isNum) return text.includes(needle);
  // A number must stand alone ("restarts":38), not sit inside a name (checkout-7f4d).
  const re = new RegExp(`(^|[^0-9a-z.])${needle.replace(/\./g, "\\.")}($|[^0-9a-z])`);
  return re.test(text);
};

/**
 * Check an answer. Returns { checked, verified, facts: [{ fact, ok, source }],
 * unverified: [sentence], skipped } — skipped when there is too little data to
 * judge (general-knowledge answers).
 */
export function checkAnswer(answer, corpus, { minCorpus = 200 } = {}) {
  const total = corpus.reduce((s, p) => s + p.text.length, 0);
  if (!answer || total < minCorpus) return { checked: 0, verified: 0, facts: [], unverified: [], skipped: true };
  const facts = [], unverified = [], seen = new Map();
  for (const sent of sentences(answer)) {
    const { names, nums } = claimsOf(sent);
    let bad = false;
    for (const [fact, isNum] of [...names.map((n) => [n, false]), ...nums.map((n) => [n, true])]) {
      const key = fact.toLowerCase();
      if (!seen.has(key)) {
        const src = corpus.find((p) => has(p.text, key, isNum));
        const entry = { fact, ok: !!src, source: src?.label || null, kind: isNum ? "number" : "name" };
        seen.set(key, entry); facts.push(entry);
      }
      if (!seen.get(key).ok) bad = true;
    }
    if (bad) unverified.push(sent);
  }
  return { checked: facts.length, verified: facts.filter((f) => f.ok).length, facts, unverified, skipped: false };
}

/** Remove unverified sentences from an answer that has not been shown yet. */
export function removeUnverified(answer, unverified) {
  let out = String(answer || "");
  for (const s of unverified) out = out.replace(s, "");
  return out.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
}

/** The chat card (@@GROUNDING|json@@) for an answer. */
export function groundingToken(result, { steps = [], model = null, tier = null, readAt = null, mode = "flag", sources = [] } = {}) {
  if (!result || result.skipped) return "";
  const card = {
    checked: result.checked, verified: result.verified, mode,
    facts: result.facts.slice(0, 30), unverified: result.unverified.slice(0, 10),
    steps: steps.slice(0, 12), model, tier, readAt, sources: [...new Set(sources)].slice(0, 12),
  };
  return `\n\n@@GROUNDING|${JSON.stringify(card).replace(/@@/g, "@ @")}@@`;
}

export const groundingMode = (env = process.env) => {
  const v = String(env.CHAT_GROUNDING || "on").toLowerCase();
  return ["off", "false", "0"].includes(v) ? "off" : v === "flag" ? "flag" : "on";
};

/** Questions that need the deep model: diagnosis, root cause, planning. */
export const DEEP_RE = /\b(why|root\s*cause|diagnos\w*|troubleshoot\w*|what'?s\s+wrong|failing|crash\w*|pending|oom\w*|not\s+(?:starting|ready|working)|upgrade|capacity|plan\w*|what\s+if|compare|recommend\w*|right-?siz\w*|optimi[sz]\w*)\b/i;
