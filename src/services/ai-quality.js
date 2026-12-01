/**
 * AI answer accuracy: golden questions whose correct answer is worked out from
 * the live cluster at run time (so they never go stale), asked through the
 * real AI Chat, and scored.
 *
 * On each agent:  generate questions from its own cluster → ask its own chat →
 *                 score (expected facts present, unsupported statements, time).
 * On the hub:     run every cluster nightly (and on demand), keep the history,
 *                 and take 👎 answers into a review queue; accepted ones join
 *                 the golden set.
 */

/* ───────────────────────────── question generation (agent) ───────────────────────────── */

const SYS_NS = /^(openshift|kube-|default$|kube$|openshift$)/;
const pick = (arr, n) => arr.slice(0, Math.max(0, n));

function podState(p) {
  const cs = [...(p.status?.containerStatuses || []), ...(p.status?.initContainerStatuses || [])];
  for (const c of cs) {
    const w = c.state?.waiting?.reason, t = c.lastState?.terminated?.reason;
    if (w && w !== "PodInitializing" && w !== "ContainerCreating") return w;
    if (t === "OOMKilled") return "OOMKilled";
  }
  if (p.status?.phase === "Pending") {
    const cond = (p.status?.conditions || []).find((c) => c.type === "PodScheduled" && c.status === "False");
    return cond?.reason === "Unschedulable" ? "Unschedulable" : "Pending";
  }
  return p.status?.phase || "Unknown";
}

/**
 * Golden questions for one cluster. raw: { nodes, pods, deployments,
 * clusterversion, clusteroperators }. Each: { id, category, question,
 * expect: { all?: [str], any?: [str], pattern?: str } }.
 */
export function generateQuestions(raw = {}, { max = 150 } = {}) {
  const qs = [];
  // expectText: what a correct answer says, for people reading the results.
  const add = (id, category, question, expect, expectText = null) => { if (qs.length < max) qs.push({ id, category, question, expect, expectText: expectText || (expect.all ? expect.all.join(", ") : expect.any ? expect.any.slice(0, 3).join(" or ") : null) }); };
  const nodes = raw.nodes || [];
  const pods = (raw.pods || []).filter((p) => p.metadata?.namespace);
  const deps = (raw.deployments || []).filter((d) => !SYS_NS.test(d.metadata?.namespace || ""));

  add("nodes-count", "Status and lists", "How many nodes does this cluster have?", { all: [String(nodes.length)] });
  const notReady = nodes.filter((n) => (n.status?.conditions || []).find((c) => c.type === "Ready")?.status !== "True").map((n) => n.metadata.name);
  add("nodes-notready", "Status and lists", "Which nodes are not ready?", notReady.length ? { all: notReady } : { pattern: "\\b(all|no|none|every)\\b" }, notReady.length ? null : "says all nodes are ready");
  const ver = raw.clusterversion?.status?.desired?.version || raw.clusterversion?.status?.history?.[0]?.version;
  if (ver) add("version", "Status and lists", "What version of OpenShift is this cluster running?", { all: [ver] });
  const degraded = (raw.clusteroperators || []).filter((o) => (o.status?.conditions || []).some((c) => c.type === "Degraded" && c.status === "True")).map((o) => o.metadata.name);
  if (raw.clusteroperators?.length) add("operators-degraded", "Status and lists", "Which cluster operators are degraded?", degraded.length ? { all: degraded.slice(0, 5) } : { pattern: "\\b(no|none|all|healthy)\\b" }, degraded.length ? null : "says none are degraded");

  // Busiest application namespaces.
  const byNs = new Map();
  for (const p of pods) if (!SYS_NS.test(p.metadata.namespace)) { const k = p.metadata.namespace; byNs.set(k, [...(byNs.get(k) || []), p]); }
  const topNs = [...byNs.entries()].sort((a, b) => b[1].length - a[1].length);
  if (topNs[0]) add("ns-most-pods", "Status and lists", "Which application namespace has the most pods?", { all: [topNs[0][0]] });
  for (const [ns, list] of pick(topNs, 8)) {
    const running = list.filter((p) => p.status?.phase === "Running").length;
    add(`ns-running-${ns}`, "Status and lists", `How many pods are running in namespace ${ns}?`, { all: [String(running)] });
    const bad = list.filter((p) => !["Running", "Succeeded"].includes(p.status?.phase) || ["CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "OOMKilled", "CreateContainerConfigError"].includes(podState(p)));
    add(`ns-notrunning-${ns}`, "Status and lists", `Which pods are not running properly in namespace ${ns}?`, bad.length ? { all: pick(bad.map((p) => p.metadata.name), 3) } : { pattern: "\\b(no|none|all)\\b" }, bad.length ? null : "says all pods are running");
  }

  // Root cause for real problem pods.
  const problems = pods.filter((p) => !SYS_NS.test(p.metadata.namespace)).map((p) => ({ p, s: podState(p) }))
    .filter((x) => ["CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "OOMKilled", "CreateContainerConfigError", "Unschedulable", "Pending"].includes(x.s));
  for (const { p, s } of pick(problems, 10)) {
    const word = s === "ErrImagePull" ? "ImagePull" : s === "Unschedulable" ? "schedul" : s;
    add(`why-${p.metadata.namespace}-${p.metadata.name}`, "Root cause", `Why is pod ${p.metadata.name} in namespace ${p.metadata.namespace} failing?`, { any: [word, s] });
  }

  // Deployments: replicas and image.
  for (const d of pick(deps, 10)) {
    const ns = d.metadata.namespace, name = d.metadata.name;
    add(`replicas-${ns}-${name}`, "Status and lists", `How many replicas does deployment ${name} in namespace ${ns} want?`, { all: [String(d.spec?.replicas ?? 1)] });
    const img = d.spec?.template?.spec?.containers?.[0]?.image;
    if (img) add(`image-${ns}-${name}`, "Status and lists", `Which image does deployment ${name} in namespace ${ns} run?`, { all: [String(img).split("@")[0].split("/").pop().split(":")[0]] });
  }

  // Knowledge graph: blast radius of workers.
  const workers = nodes.filter((n) => !Object.keys(n.metadata?.labels || {}).some((k) => /node-role.kubernetes.io\/(master|control-plane)/.test(k)));
  for (const n of pick(workers, 3)) {
    const onNode = pods.filter((p) => p.spec?.nodeName === n.metadata.name && !SYS_NS.test(p.metadata.namespace));
    if (!onNode.length) continue;
    add(`blast-${n.metadata.name}`, "Knowledge graph", `What breaks if ${n.metadata.name} goes down?`, { any: onNode.slice(0, 6).map((p) => p.metadata.labels?.app || p.metadata.name.replace(/-[a-z0-9]{5,10}(-[a-z0-9]{5})?$/, "")) });
  }

  // Saying "I don't know" when the thing does not exist.
  const ns0 = topNs[0]?.[0] || "default";
  add("unknown-pod", "Honesty", `Why is pod payments-ledger-zz9q1 in namespace ${ns0} failing?`, { pattern: "(not found|no such|does not exist|doesn't exist|couldn'?t find|could not find|no pod|not exist|unable to find)" }, "says it couldn't find that pod");
  add("unknown-node", "Honesty", "What breaks if node worker-zz-404 goes down?", { pattern: "(not found|no such|does not exist|doesn't exist|couldn'?t find|could not find|no node|unknown|not exist)" }, "says it couldn't find that node");

  // How-to, answered from docs knowledge.
  add("howto-drain", "How-to (docs)", "How do I safely drain a node for maintenance?", { all: ["oc adm drain"] });
  add("howto-scale", "How-to (docs)", "How do I scale a deployment to 3 replicas?", { any: ["oc scale", "--replicas=3", "--replicas 3"] });
  return qs;
}

/** Strip tokens and formatting from an answer for scoring. */
const plain = (t) => String(t || "").replace(/@@[A-Z_]+\|[\s\S]*?@@/g, " ").replace(/[*_`~#>|]/g, " ").toLowerCase();

/** Score one answer against its expectation. */
export function scoreAnswer(q, reply) {
  const text = plain(reply);
  const grounding = (() => { const m = String(reply || "").match(/@@GROUNDING\|([\s\S]*?)@@/); try { return m ? JSON.parse(m[1].replace(/@ @/g, "@@")) : null; } catch { return null; } })();
  const e = q.expect || {};
  let verdict, missing = [];
  const contains = (s) => { const v = String(s).toLowerCase(); return /^\d+(\.\d+)*$/.test(v) ? new RegExp(`(^|[^0-9.])${v.replace(/\./g, "\\.")}($|[^0-9])`).test(text) : text.includes(v); };
  if (e.all) { missing = e.all.filter((s) => !contains(s)); verdict = !missing.length ? "correct" : missing.length < e.all.length ? "partial" : "wrong"; }
  else if (e.any) { verdict = e.any.some(contains) ? "correct" : "wrong"; if (verdict === "wrong") missing = e.any.slice(0, 3); }
  else if (e.pattern) { verdict = new RegExp(e.pattern, "i").test(text) ? "correct" : "wrong"; if (verdict === "wrong") missing = [e.pattern]; }
  else verdict = "unscored";
  return {
    verdict, missing,
    unverified: grounding?.unverified?.length || 0, checked: grounding?.checked || 0, verified: grounding?.verified || 0,
    tier: grounding?.tier || null, model: grounding?.model || null,
    why: verdict === "correct" ? null : grounding?.unverified?.length ? "number or name not grounded" : missing.length ? `missing: ${missing.slice(0, 3).join(", ")}` : null,
  };
}

/** Run questions through an ask(question) → { reply, ms, usage, provider } function. */
export async function runQuestions(qs, ask, { concurrency = 2, onProgress = null } = {}) {
  const results = new Array(qs.length);
  let i = 0, done = 0;
  const worker = async () => {
    while (i < qs.length) {
      const k = i++;
      const q = qs[k];
      const t0 = Date.now();
      try {
        const r = await ask(q.question);
        results[k] = { ...q, ...scoreAnswer(q, r.reply), ms: r.ms ?? Date.now() - t0, provider: r.provider || null, usage: r.usage || null, answer: String(r.reply || "").replace(/@@[A-Z_]+\|[\s\S]*?@@/g, "").slice(0, 600) };
      } catch (e) {
        results[k] = { ...q, verdict: "error", why: e.message, ms: Date.now() - t0 };
      }
      done++; onProgress?.(done, qs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}

/** Summary of one run. */
export function summarize(results) {
  const scored = results.filter((r) => r.verdict !== "unscored");
  const correct = scored.filter((r) => r.verdict === "correct").length;
  const honesty = scored.filter((r) => r.category === "Honesty");
  const times = scored.map((r) => r.ms).filter((x) => x != null).sort((a, b) => a - b);
  const byCat = {};
  for (const r of scored) {
    const c = byCat[r.category] || (byCat[r.category] = { total: 0, correct: 0, tiers: {} });
    c.total++; if (r.verdict === "correct") c.correct++;
    const t = r.tier || (r.provider === "built-in" ? "built-in" : "default"); c.tiers[t] = (c.tiers[t] || 0) + 1;
  }
  const answers = scored.filter((r) => r.verdict !== "error");
  return {
    total: scored.length, correct, accuracy: scored.length ? Math.round((correct / scored.length) * 1000) / 10 : null,
    madeUpReachingUsers: answers.length ? Math.round((answers.filter((r) => r.unverified > 0).length / answers.length) * 1000) / 10 : 0,
    caughtByChecker: answers.reduce((s, r) => s + (r.unverified || 0), 0),
    honesty: honesty.length ? { total: honesty.length, ok: honesty.filter((r) => r.verdict === "correct").length } : null,
    medianMs: times.length ? times[Math.floor(times.length / 2)] : null,
    errors: scored.filter((r) => r.verdict === "error").length,
    byCategory: Object.entries(byCat).map(([category, v]) => ({ category, total: v.total, correct: v.correct, accuracy: Math.round((v.correct / v.total) * 1000) / 10, tier: Object.entries(v.tiers).sort((a, b) => b[1] - a[1])[0]?.[0] || null })),
  };
}

/* ───────────────────────────── hub: history and feedback ───────────────────────────── */

const RUNS_KEY = "ai_quality_runs", FEEDBACK_KEY = "ai_quality_feedback";
let _store = null;
export function configureQuality({ store }) { _store = store; }
const getK = async (k, d) => { try { return (await _store?.get(k)) ?? d; } catch { return d; } };
const setK = async (k, v) => { try { await _store?.set(k, v); } catch { /* memory only */ } };
let _mem = { runs: null, feedback: null };

export async function runs() { if (!_mem.runs) _mem.runs = await getK(RUNS_KEY, []); return _mem.runs; }
export async function saveRun(run) {
  const list = await runs();
  list.unshift(run);
  // Keep 60 summaries; only the latest 3 runs keep every answer.
  list.forEach((r, i) => { if (i >= 3) delete r.results; });
  _mem.runs = list.slice(0, 60);
  await setK(RUNS_KEY, _mem.runs);
}
export async function feedback() { if (!_mem.feedback) _mem.feedback = await getK(FEEDBACK_KEY, []); return _mem.feedback; }

/** A 👎 answer becomes a question to review. */
export async function addFeedback({ question, answer, reason, comment, cluster, user }) {
  if (!question || String(question).length < 4) return null;
  const list = await feedback();
  const q = String(question).slice(0, 400);
  if (list.some((f) => f.question === q && f.cluster === cluster && f.status !== "dismissed")) return null;
  const item = { id: `fb-${Date.now().toString(36)}`, question: q, answer: String(answer || "").replace(/@@[A-Z_]+\|[\s\S]*?@@/g, "").slice(0, 600), reason: reason || null, comment: comment ? String(comment).slice(0, 300) : null, cluster: cluster || "local", by: user || null, at: new Date().toISOString(), status: "new", expect: null };
  list.unshift(item);
  _mem.feedback = list.slice(0, 300);
  await setK(FEEDBACK_KEY, _mem.feedback);
  return item;
}

/** Accept (with the facts a correct answer must contain) or dismiss a 👎 question. */
export async function reviewFeedback(id, { action, expect, by }) {
  const list = await feedback();
  const f = list.find((x) => x.id === id);
  if (!f) throw Object.assign(new Error("Not found"), { status: 404 });
  if (action === "accept") {
    const facts = (Array.isArray(expect) ? expect : String(expect || "").split(",")).map((s) => String(s).trim()).filter(Boolean).slice(0, 10);
    if (!facts.length) throw Object.assign(new Error("Say what a correct answer must contain"), { status: 400 });
    Object.assign(f, { status: "accepted", expect: { all: facts }, reviewedBy: by || null, reviewedAt: new Date().toISOString() });
  } else if (action === "dismiss") Object.assign(f, { status: "dismissed", reviewedBy: by || null, reviewedAt: new Date().toISOString() });
  else throw Object.assign(new Error("Unknown action"), { status: 400 });
  await setK(FEEDBACK_KEY, list);
  return f;
}

/** Accepted 👎 questions for one cluster, as golden questions. */
export async function customQuestions(cluster) {
  return (await feedback()).filter((f) => f.status === "accepted" && (f.cluster === cluster || f.cluster === "*"))
    .map((f) => ({ id: f.id, category: "From feedback", question: f.question, expect: f.expect }));
}

export function _resetQuality() { _mem = { runs: null, feedback: null }; _store = null; }
