import { useEffect, useMemo, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";
import { RcaEvidence } from "./AutoRemediation";
import { RcaButtons } from "./Insights";
import { SafeToApply } from "./Autonomy";
import { FixingCards } from "./IncidentStatus";

// AI Intelligence → Needs you: only problems happening right now on this
// cluster, each with what's happening, the root cause (and which model found
// it) and a fix that passed a dry run. One row of actions per card.

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

/** "wl:shop:cart" and "crashLoop:shop:cart" name the same problem (as on the server). */

/** The ServiceNow ticket: its number, or why there is none and a way to raise it. */
function TicketChip({ s }) {
  const [busy, setBusy] = useState(false);
  const [num, setNum] = useState(null);
  const n = num || s.incidentNumber;
  if (n) return <span className="ny-tk ok" title={s.reusedExistingTicket ? "Attached to an open ticket for the same problem" : "ServiceNow incident"}>{n}{s.itilPriority ? ` · ${s.itilPriority}` : ""}</span>;
  if (s.ticketSkipped && /do not raise/.test(s.ticketSkipped)) return null;
  const raise = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/intelligence/incident-sessions/${s.id}/raise-ticket`, { method: "POST", credentials: "same-origin" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      setNum(j.incidentNumber); showToast(`ServiceNow ticket ${j.incidentNumber} raised`, "ok");
    } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const why = s.incidentError || (s.state === "triaged" || s.state === "detected" ? "being raised…" : "not raised");
  return (
    <span className="ny-tk no" title={why}>No ticket{s.incidentError ? ` — ${s.rateLimited ? "rate limit reached" : /not connected/.test(s.incidentError) ? "ServiceNow not connected" : "ServiceNow error"}` : ""}
      {!/not connected/.test(s.incidentError || "") && <button className="aio-link" disabled={busy} onClick={raise}>{busy ? "Raising…" : "Raise ticket"}</button>}</span>
  );
}


/** The change that happened just before the problem started (from the root cause evidence). */
function WhatChanged({ s }) {
  const c = (s.rca?.changes || []).filter((x) => x.onPath && x.minutesBefore != null && x.minutesBefore >= 0 && x.minutesBefore <= 360).sort((a, b) => a.minutesBefore - b.minutesBefore)[0];
  if (!c) return null;
  const what = c.what || String(c.text || "").replace(/^\S+T\S+\s*/, "");
  return <div className="ny-chg"><b>Changed {c.minutesBefore} min before it started:</b> {what}{c.revision ? ` · revision ${c.revision.from} → ${c.revision.to}` : ""}{c.by ? ` · with ${c.by}` : ""}</div>;
}

export function problemOf(signature = "") {
  const p = String(signature).split(":");
  if (p.length < 3) return null;
  const owner = p.slice(2).join(":");
  return !owner || owner === "-" ? null : `p:${p.slice(1).join(":")}`;
}
const since = (iso) => { if (!iso) return ""; const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
const ENGINE_LABEL = { private: "Private AI Factory · on your GPUs", azure: "Azure OpenAI · evidence masked", default: "AI analysis" };
const ENGINE_SHORT = { private: "Private AI Factory", azure: "Azure OpenAI" };
const cleanTitle = (t = "") => String(t).replace(/\s*\(\+\d+ related signals?\)\s*$/, "");

/** Pure: which sessions to show, and the counts for the summary line. */
export function selectNeeds(sessions = [], detected = [], now = Date.now(), burnByNs = {}) {
  const live = new Set();
  for (const d of detected) { live.add(d.signature); const p = problemOf(d.signature); if (p) live.add(p); }
  const isLive = (s) => live.has(s.signature) || live.has(problemOf(s.signature));
  const waiting = sessions.filter((s) => s.state === "awaiting_approval" || s.state === "escalated");
  // Ordered by customer impact: error-budget burn first, then severity, then age.
  const shown = waiting.filter(isLive).sort((a, b) => (burnByNs[b.namespace] || 0) - (burnByNs[a.namespace] || 0) || (a.severity || "SEV-9").localeCompare(b.severity || "SEV-9") || Date.parse(a.detectedAt || 0) - Date.parse(b.detectedAt || 0));
  const day = now - 86400000;
  return {
    shown,
    clearing: waiting.filter((s) => !isLive(s)).length,
    fixing: sessions.filter((s) => ["approved", "remediating", "verifying"].includes(s.state)),
    clearedToday: sessions.filter((s) => s.selfHealed && Date.parse(s.resolvedAt || s.updatedAt || 0) >= day).length,
    resolvedToday: sessions.filter((s) => s.resolvedAt && !s.expired && Date.parse(s.resolvedAt) >= day).length,
    autoFixedToday: sessions.filter((s) => s.autoApproved && s.verification?.ok && Date.parse(s.resolvedAt || s.updatedAt || 0) >= day).length,
  };
}

function Ring({ value }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const col = v >= 80 ? "#22a05a" : v >= 55 ? "#dea02e" : "#e5484d";
  return <div className="ny-ring" style={{ background: `conic-gradient(${col} 0 ${v}%, var(--vc-line) 0)` }} title={`Confidence ${v} of 100`}><b>{value ?? "—"}</b></div>;
}

function Card({ s, cluster, busy, onAct, onInsights }) {
  const [open, setOpen] = useState(false);
  const r = s.rca || {};
  const rem = s.remediation || {};
  const plan = s.sopPlan || null;
  const sev = s.severity || "SEV-3";
  const rows = s.beforeSnapshot?.rows || [];
  const notReady = rows.filter((x) => !x.healthy).length;
  const restarts = rows.reduce((n, x) => n + (Number(x.restarts) || 0), 0);
  const confirmed = (r.hypotheses || []).filter((h) => h.status === "confirmed");
  const ruledOut = (r.hypotheses || []).filter((h) => h.status === "ruled_out").map((h) => h.title.replace(/^A |^An /, "").toLowerCase());
  const ids = [...new Set(confirmed.flatMap((h) => h.evidence || []))].slice(0, 4);
  const used = r.engine?.used;
  const noAI = !r.aiAnalysed;
  const engineText = noAI ? "not from AI yet" : ENGINE_LABEL[used] || ENGINE_LABEL.default;
  const p = `/api/intelligence/incident-sessions/${s.id}`;
  const gate = s.state === "awaiting_approval";
  const why = s.policyDecision?.reason || (r.impactFacts?.tier === 1 ? "Tier 1 — always needs a person" : "");
  return (
    <article className={`ny-card ${sev === "SEV-1" ? "s1" : sev === "SEV-2" ? "s2" : "s3"}`}>
      <header className="ny-h">
        <span className={"kg-tag " + (sev === "SEV-1" ? "r" : sev === "SEV-2" ? "a" : "b")}>{sev}</span>
        <h3>{cleanTitle(s.title)}</h3>
        <span className="ny-meta">{s.namespace}</span>
        <TicketChip s={s} />
        <span className="ny-sp" />
        {/* "happening now" only when the last scan still saw it; otherwise say when. */}
        {s.lastSeenAt && Date.now() - Date.parse(s.lastSeenAt) < 10 * 60_000
          ? <span className="ny-live"><i />happening now · {since(s.detectedAt)}</span>
          : <span className="ny-live idle" title={s.lastSeenAt ? `Last detected ${new Date(s.lastSeenAt).toLocaleString()}` : "Not detected since it was raised"}>{s.lastSeenAt ? `last seen ${since(s.lastSeenAt)} ago` : `open ${since(s.detectedAt)} · not seen since`}</span>}
      </header>
      <div className="ny-cols">
        <section>
          <div className="ny-k">What's happening</div>
          <p className="ny-big">{r.impact || s.signal || "—"}</p>
          <div className="ny-mini">
            {rows.length > 0 && <span>{notReady} of {rows.length} pods not ready</span>}
            {restarts > 0 && <span>restarts {restarts}</span>}
            {r.impactFacts?.tier && <span>Tier {r.impactFacts.tier}</span>}
            {r.impactFacts?.business && <span>{r.impactFacts.business}</span>}
          </div>
          <WhatChanged s={s} />
        </section>
        <section>
          <div className="ny-k">Root cause <span>{engineText}</span></div>
          <div className="ny-rc">
            <Ring value={r.confidenceScore} />
            <p className="ny-big">{r.rootCause || "Working it out…"} {ids.map((id) => <code key={id} className="ny-ev">{id}</code>)}</p>
          </div>
          {noAI && (
            <div className="ny-noai" role="status">
              <b>Evidence-tested cause shown — AI analysis {(s.rcaAttempts || 0) < 5 ? "is being retried" : "did not answer"}.</b>
              <span>{s.rcaLastError || r.aiUnavailableReason || "No AI model answered in time."}{s.rcaAttempts ? ` · tried ${s.rcaAttempts}×` : ""}</span>
            </div>
          )}
          <div className="ny-mini">
            {r.claims && <span className="ny-ok">✓ {r.claims.verified} of {r.claims.checked} facts verified</span>}
            {ruledOut.length > 0 && <span>ruled out: {ruledOut.slice(0, 2).join(", ")}</span>}
            {r.engine?.secondOpinion && !r.engine.secondOpinion.agrees && <span className="ny-warn">{ENGINE_SHORT[r.engine.secondOpinion.engine] || "Second model"} sees it differently</span>}
            {r.engine?.secondOpinion?.agrees && <span className="ny-ok">✓ both models agree</span>}
          </div>
        </section>
        <section>
          <div className="ny-k">Fix {plan ? <span>confidence {plan.confidence.total}{rem.command ? ` · ${rem.reversible ? "reversible" : "not reversible"}` : ""}</span> : rem.command && <span>risk {rem.risk || "—"} · {rem.reversible ? "reversible" : "not reversible"}</span>}</div>
          {rem.command || plan ? <>
            <p className="ny-big ny-fix">{plan?.summary || (rem.description ? `${rem.description}.` : "Apply the prepared fix.")}</p>
            <div className="ny-src">
              {plan?.checks?.documented?.ok && plan.sources.filter((x) => x.kind === "sop").slice(0, 1).map((x) => (
                <span key={x.docId} className="ny-chip doc" title={`${x.title} — ${x.heading || ""}\n“${x.quote}”`}>📄 {x.docId} {x.section}{x.heading ? ` · ${x.heading}` : ""}</span>
              ))}
              {plan && !plan.checks?.documented?.ok && <span className="ny-chip none" title="No SOP covers this problem yet; a draft SOP is created once the fix is verified">no SOP yet</span>}
              {plan?.retrieval?.match?.template?.exact && <span className="ny-chip ok" title="The SOP lists a log signature that is new in this incident (Drain log templates)">✓ matched by log signature</span>}
              {plan?.checks?.proven?.ok && <span className="ny-chip ok">✓ {plan.checks.proven.text}</span>}
              {s.dryRunOk ? <span className="ny-chip ok">✓ dry run passed</span> : rem.command && <span className="ny-chip">dry run not run yet</span>}
              {plan && plan.engine !== "SOP" && <span className="ny-chip ai" title={plan.model ? `Model: ${plan.model}` : ""}>✍ {ENGINE_SHORT[plan.engine] || "AI"}{plan.model ? ` · ${plan.model}` : ""}</span>}
              {plan?.secondOpinion && (plan.secondOpinion.agrees
                ? <span className="ny-chip ok" title={plan.secondOpinion.summary || ""}>✓ {ENGINE_SHORT[plan.secondOpinion.engine] || "second model"} agrees</span>
                : <span className="ny-chip none" title={plan.secondOpinion.summary || ""}>⚠ {ENGINE_SHORT[plan.secondOpinion.engine] || "second model"} sees it differently</span>)}
              {plan?.restricted && <span className="ny-chip" title="PCI / restricted namespace: only Private AI Factory may see this incident's data">🔒 kept on Private AI Factory</span>}
              {!plan && <span className="ny-chip">matching your SOPs…</span>}
            </div>
            {plan?.conflict && <p className="ny-warn ny-conflict">⚠ {plan.conflict}</p>}
            {rem.command && (
              <details className="ny-cmdh">
                <summary>Show command</summary>
                <code className="ny-cmd">{rem.command}</code>
                {rem.reversible && <div className="gr-muted">undo kept for 7 days</div>}
                {rem.sizing && (
                  <details className="ny-size">
                    <summary>Why {rem.afterMemory}{rem.afterRequest ? ` (request ${rem.afterRequest})` : ""}? <span className="gr-muted">{rem.sizing.ai?.used ? "measured · AI-reviewed" : rem.sizing.measured?.peakMi != null ? "measured use" : "no usage history"} · confidence {rem.sizing.confidence}</span></summary>
                    <ul>{rem.sizing.basis.map((b, i) => <li key={i}>{b}</li>)}</ul>
                    {rem.sizing.ai && <p>{rem.sizing.ai.used ? <><b>AI review:</b> {rem.sizing.ai.reasoning}</> : <><b>AI suggested {rem.sizing.ai.limitMi} Mi</b> — not used: {rem.sizing.ai.why}.</>}</p>}
                  </details>
                )}
              </details>
            )}
          </> : <p className="ny-big">No safe automatic fix. {s.escalationReason || "A person needs to look at this."}</p>}
        </section>
      </div>
      <SafeToApply s={s} cluster={cluster} />
      {s.investigation && (
        <button className="ny-inv" onClick={() => onInsights?.(s.id)} title="Open the full investigation">
          <b>Investigation</b> {s.investigation.counts.checks} checks · <span className={s.investigation.counts.problems ? "ny-warn" : "ny-ok"}>{s.investigation.counts.problems} problem{s.investigation.counts.problems === 1 ? "" : "s"}</span> · {s.investigation.counts.ruledOut} ruled out
          {s.investigation.options?.find((o) => o.recommended) && <> · recommends <b>{s.investigation.options.find((o) => o.recommended).title}</b></>}
          <span className="ny-sp" /><span className="aio-link">View</span>
        </button>
      )}
      <footer className="ny-f">
        {gate && rem.command && <button className="vc-btn primary sm" disabled={busy[`${p}/approve`]} onClick={() => onAct(`${p}/approve`, { actor: "operator" }, "Applying the fix — verification and ticket closure follow automatically")}>{busy[`${p}/approve`] ? "…" : "Approve fix"}</button>}
        {gate && rem.command && !s.dryRunOk && <button className="vc-btn sm" disabled={busy[`${p}/dry-run`]} onClick={() => onAct(`${p}/dry-run`, {}, "Dry run complete")}>Dry run</button>}
        {s.state === "escalated" && <button className="vc-btn sm" disabled={busy[`${p}/replan`]} onClick={() => onAct(`${p}/replan`, {}, "Looking for a fix again")}>Find a fix again</button>}
        {gate && <button className="vc-btn ghost sm" disabled={busy[`${p}/reject`]} onClick={() => onAct(`${p}/reject`, { actor: "operator", reason: "Rejected from Needs you" }, "Rejected — left for manual handling")}>Reject</button>}
        <button className={"vc-btn sm" + (noAI ? "" : " ghost")} disabled={busy[`${p}/reanalyze`]} onClick={() => onAct(`${p}/reanalyze`, {}, "Root cause worked out again")} title="Ask the root cause engine again with fresh evidence">{busy[`${p}/reanalyze`] ? "Analysing…" : noAI ? "Run AI analysis" : "Re-run AI analysis"}</button>
        <button className="vc-btn ghost sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "Hide evidence" : `Evidence (${(r.evidenceItems || []).length})`}</button>
        <button className="vc-btn sm" onClick={() => onInsights?.(s.id)} title="Timeline, history, permanent fix, dependencies, prediction, ask AI">Insights{s.occurrences > 1 ? ` · ${s.occurrences}×` : ""}</button>
        <RcaButtons s={s} cluster={cluster} />
        <span className="ny-sp" />
        {why && <span className="ny-why">{s.policyDecision?.decision === "hold" ? "Auto-remediation: waiting for you — " : ""}{why.replace(/^Waiting for you · /, "")}</span>}
      </footer>
      {open && <div className="ny-ev-wrap"><RcaEvidence s={s} cluster={cluster} /></div>}
    </article>
  );
}

export default function NeedsYou({ sessions, detected, detectAt, cluster, busy, onAct, onAllIncidents, onPrevent, predicted = 0, loading = false, onEngine, recurring = [], onOpenRecurring, onInsights }) {
  const [eng, setEng] = useState(null);
  const [burn, setBurn] = useState({});
  useEffect(() => { call(clusterUrl("/api/intelligence/slo", cluster)).then((j) => setBurn(Object.fromEntries((j.services || []).map((x) => [x.namespace, x.burn])))).catch(() => {}); }, [cluster]);
  const [, tick] = useState(0);
  useEffect(() => { call(clusterUrl("/api/intelligence/rca-engine", cluster)).then(setEng).catch(() => setEng(null)); }, [cluster]);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 15_000); return () => clearInterval(t); }, []);
  const n = useMemo(() => selectNeeds(sessions, detected, Date.now(), burn), [sessions, detected, burn]);
  const ago = detectAt ? Math.max(0, Math.round((Date.now() - detectAt) / 1000)) : null;
  const st = eng?.settings, av = eng?.availability;
  const engineLine = !st ? null : st.engine === "auto"
    ? <>Root cause by <b>Auto</b>: {av?.private?.ok ? <>Private AI Factory{av.private.model ? ` · ${av.private.model}` : ""}</> : "Private AI Factory (not connected)"} → {av?.azure?.ok ? <>Azure OpenAI{av.azure.model ? ` · ${av.azure.model}` : ""}</> : "Azure OpenAI (not connected)"}</>
    : <>Root cause by <b>{ENGINE_SHORT[st.engine]}</b>{av?.[st.engine]?.model ? ` · ${av[st.engine].model}` : ""}{!av?.[st.engine]?.ok ? " (not connected)" : ""}</>;
  return (
    <div className="ny">
      <div className="ny-top">
        <h2>Needs you</h2>
        {n.shown.length > 0 && <span className="kg-tag a">{n.shown.filter((s) => s.state === "awaiting_approval").length} fix{n.shown.filter((s) => s.state === "awaiting_approval").length === 1 ? "" : "es"} ready to approve</span>}
        <span className="ny-live"><i />Live{ago != null ? ` · re-checked ${ago < 90 ? `${ago} s` : `${Math.round(ago / 60)} min`} ago` : ""}</span>
        <span className="ny-sp" />
        {engineLine && <button className="ny-eng" onClick={onEngine} title="Change the root cause engine">{engineLine}</button>}
      </div>
      <p className="ny-sub">Only what needs a decision right now on this cluster.</p>

      <FixingCards fixing={n.fixing} onInsights={onInsights} />

      {n.shown.length === 0 && loading && (
        <div className="ny-calm ny-loading" role="status"><b>Checking this cluster…</b><span>Reading live problems and fixes waiting for a decision.</span></div>
      )}
      {n.shown.length === 0 && !loading && (
        <div className="ny-calm"><b>Nothing needs you right now.</b><span>No live problem on this cluster is waiting for a decision.</span></div>
      )}
      {n.shown.map((s) => <Card key={s.id} s={s} cluster={cluster} busy={busy} onAct={onAct} onInsights={onInsights} />)}

      {recurring.length > 0 && (
        <div className="ny-rec">
          <div className="ny-k">Keeps coming back — no incident open yet</div>
          {recurring.map((e) => <div key={e.signature} className="ny-rec-r"><span className="kg-tag r">{e.severity}</span><span>{e.title}</span><span className="gr-muted">{e.occurrences}× recurring</span><span className="ny-sp" /><button className="vc-btn sm" onClick={() => onOpenRecurring(e)}>Open incident</button></div>)}
        </div>
      )}

      {/* Needs you holds decisions only; history and predictions have their own tabs. */}
      <nav className="ny-links" aria-label="Elsewhere">
        <span>✓ {n.resolvedToday} resolved today → <button className="aio-link" onClick={onAllIncidents}>Incidents</button></span>
        <span>⏱ {predicted} predicted in the next 24 h → <button className="aio-link" onClick={onPrevent}>Prevent</button></span>
      </nav>
    </div>
  );
}

/** Automation → Root cause engine (per cluster). */
export function RcaEngineSettings({ cluster }) {
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => call(clusterUrl("/api/intelligence/rca-engine", cluster)).then((j) => { setD(j); setForm(j.settings); }).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster]);
  if (!d || !form) return <div className="intel-section"><div className="vgf-empty">Reading the root cause engine…</div></div>;
  const acc = d.accuracy?.byEngine || {};
  const pct = (e) => (acc[e]?.rated ? `${acc[e].accuracy}% (${acc[e].right} of ${acc[e].rated} rated)` : "not rated yet");
  const save = async () => { setBusy(true); try { await call(clusterUrl("/api/intelligence/rca-engine", cluster), { method: "PUT", body: form }); showToast("Saved", "ok"); load(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const runTest = async () => { setBusy(true); try { setTest(await call(clusterUrl("/api/intelligence/rca-engine/test", cluster), { method: "POST", body: {} })); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const opt = (k, title, text, accKey) => (
    <button className={"ny-oc" + (form.engine === k ? " on" : "")} onClick={() => d.canManage && setForm({ ...form, engine: k })} disabled={!d.canManage} aria-pressed={form.engine === k}>
      <b>{title}</b><span>{text}</span><small>accuracy last 30 d: {accKey ? pct(accKey) : (d.accuracy?.rated ? `${d.accuracy.accuracy}% overall` : "not rated yet")}</small>
    </button>
  );
  const status = (e) => { const a = d.availability?.[e]; const t = test?.[e]; return <tr key={e}><td>{ENGINE_SHORT[e]}</td><td>{a?.ok ? <span className="kg-tag g">connected</span> : <span className="kg-tag r">not connected</span>} {a?.model || ""}{t ? <span className="gr-muted"> · test: {t.ok ? `ok in ${(t.ms / 1000).toFixed(1)} s` : t.error}</span> : null}</td></tr>; };
  return (
    <div className="intel-section arx">
      <div><div className="aq-title">Root cause engine · {cluster === "local" ? "this cluster" : cluster}</div>
        <div className="kg-note">Which model works out the root cause. Evidence is collected the same way for every engine, and every claim is checked against it before it is shown.</div></div>
      <div className="ny-opts">
        {opt("azure", "Azure OpenAI", `${d.availability?.azure?.model || "Deep model"} · strongest reasoning. Evidence leaves the data centre with secrets, tokens and IPs masked.`, "azure")}
        {opt("private", "Private AI Factory", `${d.availability?.private?.model || "Models on your GPUs"} · nothing leaves your network.`, "private")}
        {opt("auto", "Auto (recommended)", `Private AI Factory first; Azure OpenAI when confidence is below ${form.autoThreshold} or the private model is unavailable.`, null)}
      </div>
      <div className="arx-grid">
        <div className="vc-card">
          <label className="fsx-opt"><input type="checkbox" checked={form.restrictedPrivate} disabled={!d.canManage} onChange={(e) => setForm({ ...form, restrictedPrivate: e.target.checked })} /> Never send evidence from PCI / restricted namespaces outside (use Private AI Factory)</label>
          <label className="fsx-opt"><input type="checkbox" checked={form.secondOpinion} disabled={!d.canManage} onChange={(e) => setForm({ ...form, secondOpinion: e.target.checked })} /> Second opinion: when both models answered and disagree, show it and lower the confidence</label>
          <label className="fsx-opt"><input type="checkbox" checked={form.deepForSev1} disabled={!d.canManage} onChange={(e) => setForm({ ...form, deepForSev1: e.target.checked })} /> SEV-1: ask Azure OpenAI first</label>
        </div>
        <div className="vc-card">
          <table className="kg-t2"><tbody>{status("azure")}{status("private")}</tbody></table>
          {d.canManage && <div className="kg-form" style={{ marginTop: 10 }}><button className="vc-btn sm" disabled={busy} onClick={runTest}>Test both</button><button className="vc-btn primary sm" disabled={busy} onClick={save}>Save</button></div>}
        </div>
      </div>
    </div>
  );
}
