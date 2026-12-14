/**
 * Evidence-first RCA: number every piece of evidence, test the likely causes
 * against it, check the AI's claims, and work out a confidence score from what
 * agrees — not from what the model says about itself. Pure functions.
 *
 * Evidence ids: E events · L log lines · X exit codes · R resource limits ·
 * M metric trends · C changes · N node facts · S scheduling/quota · G business
 * impact (namespace labels / knowledge graph) · P log patterns (templates new or
 * surging during the incident, from log-templates.js).
 */
import { checkAnswer, removeUnverified } from "./answer-grounding.js";

/** Number the evidence. ev = gatherEvidence() result; extras = changes, metrics, node, namespace. */
export function indexEvidence(ev = {}, extras = {}) {
  const items = [];
  const add = (prefix, text, data = null) => { const n = items.filter((i) => i.id.startsWith(prefix)).length + 1; items.push({ id: `${prefix}${n}`, kind: prefix, text: String(text).slice(0, 300), data }); };
  for (const e of ev.events || []) add("E", `${e.reason}: ${e.message}${e.at ? ` (${e.at})` : ""}`, e);
  for (const l of ev.logLines || []) add("L", l);
  for (const x of ev.exitCodes || []) add("X", `${x.container} exited ${x.code}${x.reason ? ` (${x.reason})` : ""}${x.at ? ` at ${x.at}` : ""}`, x);
  for (const r of ev.limits || []) add("R", `${r.container} limits ${JSON.stringify(r.limits || {})} requests ${JSON.stringify(r.requests || {})}`, r);
  for (const m of extras.metrics || []) add("M", m.text, m);
  for (const c of extras.changes || []) add("C", c.text, c);
  for (const n of extras.node || []) add("N", n.text, n);
  for (const s of extras.scheduling || []) add("S", s.text, s);
  for (const g of extras.impact || []) add("G", g.text, g);
  for (const p of extras.patterns || []) add("P", p.text, p);
  return items;
}

const has = (items, prefix, re) => items.filter((i) => i.id.startsWith(prefix) && re.test(i.text)).map((i) => i.id);

/**
 * Likely causes for the signal, each tested against the evidence:
 * status confirmed | ruled_out | unknown, with the evidence ids behind it.
 */
export function testHypotheses(rule, items, facts = {}) {
  const H = [];
  const add = (id, title, status, why, ids = []) => H.push({ id, title, status, why, evidence: [...new Set(ids)] });
  const recentChange = (facts.changes || []).find((c) => c.minutesBefore != null && c.minutesBefore <= (facts.changeWindowMin || 180) && c.onPath);
  const changeIds = recentChange ? items.filter((i) => i.kind === "C" && i.data === recentChange).map((i) => i.id) : [];

  if (rule === "oomKilled") {
    const oom = [...has(items, "E", /oom/i), ...has(items, "X", /137|oom/i)];
    const growth = facts.memoryGrowthMiPerH;
    const memIds = items.filter((i) => i.kind === "M" && /memory/i.test(i.text)).map((i) => i.id);
    add("leak", "Memory keeps growing (leak or unbounded cache)", growth == null ? "unknown" : growth > 5 ? "confirmed" : "ruled_out",
      growth == null ? "No memory trend available (Prometheus not reachable)." : growth > 5 ? `Memory grows ~${Math.round(growth)} MiB/h.` : "Memory is flat over the window.", [...memIds, ...oom]);
    add("change", "A recent change caused it", recentChange ? "confirmed" : (facts.changes ? "ruled_out" : "unknown"),
      recentChange ? `${recentChange.text} — ${recentChange.minutesBefore} min before.` : "No change on this workload in the window.", changeIds);
    const pressure = has(items, "N", /:\s*(MemoryPressure|DiskPressure|PIDPressure)/);
    add("node", "Node memory pressure (eviction)", pressure.length ? "confirmed" : facts.node ? "ruled_out" : "unknown",
      pressure.length ? "The node reports memory pressure." : "The node reports no memory pressure; the container was killed at its own limit.", pressure.length ? pressure : has(items, "N", /./));
    if (facts.limitChanged != null) add("limit", "The limit was lowered", facts.limitChanged ? "confirmed" : "ruled_out", facts.limitChanged ? "The memory limit was lowered recently." : "The memory limit did not change.", changeIds);
    // From the incident history: the limit was raised and is back at the old value.
    const lr = facts.limitSetBack;
    if (lr?.backTo) {
      const hIds = has(items, "H", /set back|went back|back at/i);
      add("setback", "The fix keeps being set back (Git / Argo CD / Helm re-applies the old limit)", "confirmed",
        `Raised to ${lr.raisedTo} ${lr.times}× by earlier fixes; it is back at ${lr.backTo}. No rollout records it, so the old value is re-applied from Git or a pipeline.`, hIds);
      // "A recent change caused it" is not ruled out when the limit itself went back down.
      const ch = H.find((h) => h.id === "change");
      if (ch && ch.status !== "confirmed") { ch.status = "confirmed"; ch.why = `The memory limit went back from ${lr.raisedTo} to ${lr.backTo} after the last fix — a change that no rollout recorded (a Git / Argo CD sync or a pipeline).`; ch.evidence = [...new Set([...ch.evidence, ...hIds])]; }
    }
  } else if (["crashLoop", "podNotReady", "zeroReady", "replicaMismatch"].includes(rule)) {
    add("change", "A bad rollout (new version)", recentChange ? "confirmed" : facts.changes ? "ruled_out" : "unknown",
      recentChange ? `${recentChange.text} — ${recentChange.minutesBefore} min before the failure.` : "No rollout in the window.", changeIds);
    const dep = has(items, "L", /econnrefused|connection refused|timeout|no such host|unavailable|could not connect|dial tcp/i);
    add("dependency", "A dependency is unreachable", dep.length ? "confirmed" : "ruled_out", dep.length ? "Logs show failed connections to a dependency." : "No connection errors in the logs.", dep);
    const cfg = [...has(items, "L", /missing|not set|undefined|invalid config|no such file|permission denied|secret|configmap/i), ...has(items, "E", /CreateContainerConfigError|secret|configmap/i)];
    add("config", "Configuration or secret problem", cfg.length ? "confirmed" : "ruled_out", cfg.length ? "Logs or events point to missing configuration." : "No configuration errors seen.", cfg);
    const probe = has(items, "E", /Unhealthy|probe/i);
    add("probe", "Health check failing", probe.length ? "confirmed" : "ruled_out", probe.length ? "Liveness or readiness probe failures in events." : "No probe failures.", probe);
    const oom = [...has(items, "X", /137|oom/i), ...has(items, "E", /oom/i)];
    add("memory", "Killed for memory", oom.length ? "confirmed" : "ruled_out", oom.length ? "Exit 137 / OOMKilled." : "No OOM kill.", oom);
  } else if (rule === "podPending") {
    const sched = has(items, "E", /FailedScheduling|Insufficient|didn't match|taint|affinity/i);
    add("capacity", "Not enough room on any node", sched.some((id) => /Insufficient/i.test(items.find((i) => i.id === id)?.text)) ? "confirmed" : sched.length ? "ruled_out" : "unknown", "From scheduler events.", sched);
    const quota = [...has(items, "E", /quota|exceeded/i), ...has(items, "S", /quota/i)];
    add("quota", "Namespace quota exhausted", quota.length ? "confirmed" : "ruled_out", quota.length ? "The namespace quota is exhausted." : "No quota errors.", quota);
    const pvc = has(items, "E", /persistentvolumeclaim|unbound|volume/i);
    add("storage", "Volume not bound", pvc.length ? "confirmed" : "ruled_out", pvc.length ? "The pod waits for a volume." : "No volume errors.", pvc);
  } else if (rule === "imagePull") {
    const auth = has(items, "E", /unauthorized|authentication|denied|pull secret/i);
    const nf = has(items, "E", /not found|manifest unknown|no such/i);
    add("auth", "Registry credentials", auth.length ? "confirmed" : "ruled_out", auth.length ? "The registry refused the credentials." : "No authentication errors.", auth);
    add("missing", "Image or tag does not exist", nf.length ? "confirmed" : "ruled_out", nf.length ? "The registry says the image or tag does not exist." : "No not-found errors.", nf);
    add("change", "A recent change set a wrong image", recentChange ? "confirmed" : "unknown", recentChange ? recentChange.text : "No change seen.", changeIds);
  }
  return H;
}

/**
 * Confidence 0–99 from what agrees: confirmed causes with evidence, a change on
 * the path at the right time, a matching past incident, and verified claims.
 */
export function computeConfidence({ hypotheses = [], changeOnPath = false, pastMatch = false, claims = null, aiAnalysed = false } = {}) {
  const confirmed = hypotheses.filter((h) => h.status === "confirmed" && h.evidence.length);
  const tested = hypotheses.filter((h) => h.status !== "unknown");
  const parts = [];
  if (tested.length) parts.push({ label: `Evidence agrees (${confirmed.length} cause${confirmed.length === 1 ? "" : "s"} confirmed, ${tested.length - confirmed.length} ruled out)`, points: confirmed.length ? Math.min(45, 25 + 10 * Math.min(2, confirmed.length) + (tested.length >= 3 ? 5 : 0)) : 5 });
  if (changeOnPath) parts.push({ label: "A change on this workload, shortly before", points: 20 });
  if (pastMatch) parts.push({ label: "Matches a past incident with a confirmed cause", points: 15 });
  if (claims && !claims.skipped) {
    const ok = claims.checked ? claims.verified / claims.checked : 1;
    parts.push({ label: `${claims.verified} of ${claims.checked} claims verified`, points: Math.round(14 * ok) - (claims.unverified?.length ? 10 : 0) });
  } else if (!aiAnalysed) parts.push({ label: "Built-in analysis only", points: 5 });
  if (confirmed.length > 1) parts.push({ label: "More than one cause fits", points: -10 });
  const score = Math.max(5, Math.min(99, parts.reduce((s, p) => s + p.points, 0)));
  return { score, level: score >= 80 ? "high" : score >= 55 ? "medium" : "low", parts };
}

/** Check the AI's RCA against the evidence: unknown ids and unsupported facts are removed. */
export function checkRcaClaims(ai, items) {
  if (!ai) return { ai, claims: null };
  const ids = new Set(items.map((i) => i.id));
  const corpus = items.map((i) => ({ label: i.id, text: `${i.id} ${i.text}`.toLowerCase() }));
  const badRef = (t) => (String(t || "").match(/\[([A-Z]\d{1,3})\]/g) || []).some((r) => !ids.has(r.slice(1, -1)));
  const text = [ai.rootCause, ai.analysis, ...(ai.whyChain || []), ...(ai.contributingFactors || [])].filter(Boolean).join("\n");
  const claims = checkAnswer(text, corpus, { minCorpus: 40 });
  const clean = (t) => (t ? removeUnverified(t, claims.unverified || []) : t);
  const out = {
    ...ai,
    analysis: clean(ai.analysis) || null,
    whyChain: (ai.whyChain || []).filter((w) => !(claims.unverified || []).includes(w) && !badRef(w)),
    contributingFactors: (ai.contributingFactors || []).filter((w) => !(claims.unverified || []).includes(w) && !badRef(w)),
  };
  const rootBad = badRef(ai.rootCause) || (claims.unverified || []).some((u) => String(ai.rootCause || "").includes(u));
  return { ai: out, claims: { ...claims, unknownRefs: badRef(text) }, rootCauseUnsupported: rootBad };
}

/** One step per cause name: "OOMRisk → OOMRisk" becomes "OOMRisk". */
export function dedupeChain(chain = []) {
  const out = [];
  for (const c of chain) {
    const key = typeof c === "string" ? c : (c?.cause || c?.evidence || JSON.stringify(c));
    const prev = out.length ? (typeof out[out.length - 1] === "string" ? out[out.length - 1] : (out[out.length - 1]?.cause || out[out.length - 1]?.evidence)) : null;
    if (key !== prev) out.push(c);
  }
  return out;
}

/** Evidence as prompt text, one line per id. */
export const evidenceForPrompt = (items) => items.map((i) => `[${i.id}] ${i.text}`).join("\n") || "(no evidence)";
