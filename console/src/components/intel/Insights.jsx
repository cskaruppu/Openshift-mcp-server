import { Fragment, useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";
import { WarRoom } from "./Autonomy";
import { StatusTimeline } from "./IncidentStatus";
import { RcaEvidence } from "./AutoRemediation";
import { SopFixPlan, DocDiagrams } from "./SopLibrary";
import { ColumnGraph } from "../graph/GraphView";

// Incident insights (opened from a Needs you card or a recurring problem):
// what happened when · has it happened before · permanent fix · what depends
// on it · what's next · ask about this incident. Plus the RCA buttons
// (before the fix / final after the fix) and Incidents → Recurring problems.

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—");
const hm = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const ENGINE = { private: "Private AI Factory", azure: "Azure OpenAI", default: "AI" };

/** RCA before the fix (always) and the final RCA after the fix (once verified). */
export function RcaButtons({ s, cluster, small = true }) {
  const fixed = !!(s.verification || s.resolvedAt);
  const href = (stage) => clusterUrl(`/api/intelligence/incident-sessions/${s.id}/rca?stage=${stage}`, cluster);
  return (
    <span className="ins-rca">
      <a className={"vc-btn ghost" + (small ? " sm" : "")} href={href("before")} target="_blank" rel="noreferrer" title="The root cause and the proposed fix, as they were before anything changed">RCA · before fix</a>
      {fixed ? <a className={"vc-btn ghost" + (small ? " sm" : "")} href={href("after")} target="_blank" rel="noreferrer" title="Root cause, the fix applied, verification and the before/after state">Final RCA · after fix</a>
        : <button className={"vc-btn ghost" + (small ? " sm" : "")} disabled title="Available once the fix has been applied and verified">Final RCA · after fix</button>}
    </span>
  );
}

function Timeline({ tl, narrative }) {
  if (!tl) return null;
  const span = Math.max(1, tl.to - tl.from), x = (at) => `${Math.max(0, Math.min(100, ((at - tl.from) / span) * 100))}%`;
  const lanes = [["changes", "Changes", "#7c4ddf"], ["kills", "Kills / restarts", "#e5484d"], ["signals", "Signals", "#f7802f"], ["ops", "AI Operations", "#1559b4"]];
  const mem = tl.memory || [];
  const maxV = Math.max(tl.limitMi || 0, ...mem.map((m) => m.v), 1);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => tl.from + f * span);
  return (
    <div>
      <div className="ins-lane"><span>Memory</span><div className="ins-track">
        {mem.length > 1 ? <svg viewBox="0 0 100 24" preserveAspectRatio="none" width="100%" height="24" aria-label="Memory over time">
          {tl.limitMi && <line x1="0" x2="100" y1={24 - (tl.limitMi / maxV) * 22} y2={24 - (tl.limitMi / maxV) * 22} stroke="#e5484d" strokeDasharray="2 2" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />}
          <polyline fill="none" stroke="#2f7fe0" strokeWidth="1.6" vectorEffect="non-scaling-stroke" points={mem.map((m) => `${((m.at - tl.from) / span) * 100},${24 - (m.v / maxV) * 22}`).join(" ")} />
        </svg> : <span className="gr-muted">no memory trend (Prometheus)</span>}
      </div></div>
      {lanes.map(([k, label, col]) => {
        const evs = tl.events.filter((e) => e.lane === k);
        return <div key={k} className="ins-lane"><span>{label}</span><div className="ins-track">
          {evs.map((e, i) => {
            // A label only when the next marker is far enough away; otherwise a dot (label on hover).
            const room = i === evs.length - 1 || (evs[i + 1].at - e.at) / span > 0.14;
            return <span key={i} className="ins-mk" style={{ left: x(e.at), background: col }} title={`${hm(e.at)} · ${e.label}`}>{k === "kills" || !room ? "" : e.label}</span>;
          })}
          {!evs.length && <span className="gr-muted">—</span>}
        </div></div>;
      })}
      <div className="ins-axis">{ticks.map((t, i) => <span key={i}>{i === 4 ? "now" : hm(t)}</span>)}</div>
      {narrative?.timeline && <p className="ins-say">{narrative.timeline}</p>}
    </div>
  );
}

export default function IncidentInsights({ id, cluster, onClose }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [ai, setAi] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [q, setQ] = useState("");
  const [ans, setAns] = useState(null);
  const [asking, setAsking] = useState(false);
  const [pBusy, setPBusy] = useState(false);
  const [tab, setTab] = useState("root");
  const [askOpen, setAskOpen] = useState(false);
  const base = `/api/intelligence/incident-sessions/${id}`;
  const refreshAI = async () => {
    setAiBusy(true);
    try { const j = await call(clusterUrl(`${base}/insights/refresh`, cluster), { method: "POST" }); setAi(j.narrative); if (j.narrative?.error) showToast(j.narrative.error, "err"); }
    catch (e) { setAi({ error: e.message }); }
    setAiBusy(false);
  };
  const reload = () => call(clusterUrl(`${base}/insights`, cluster)).then(setD).catch(() => {});
  const adopt = async () => { try { await call(clusterUrl("/api/intelligence/learning/adopt", cluster), { method: "POST", body: { sessionId: id } }); showToast("Adopted — it now watches this problem in Shadow (Automation → Learning loop)", "ok"); } catch (e) { showToast(e.message, "err"); } };
  useEffect(() => {
    call(clusterUrl(`${base}/insights`, cluster)).then((j) => { setD(j); setAi(j.narrative); if (!j.narrative) refreshAI(); }).catch((e) => setErr(e.message));
    const k = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [id, cluster]);
  // While this cluster's knowledge graph is still being built, look again every 5 s (up to 2 min).
  const [depTries, setDepTries] = useState(0);
  useEffect(() => {
    if (!d?.depends?.pending || depTries >= 24) return;
    const t = setTimeout(() => { setDepTries((n) => n + 1); reload(); }, 5000);
    return () => clearTimeout(t);
  }, [d?.depends?.pending, depTries]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = async (question = q) => {
    if (!question.trim()) return;
    setAsking(true); setAns(null);
    try { setAns({ q: question, ...(await call(clusterUrl(`${base}/ask`, cluster), { method: "POST", body: { question } })) }); }
    catch (e) { setAns({ q: question, error: e.message }); }
    setAsking(false);
  };
  const raise = async () => {
    setPBusy(true);
    try {
      const list = await call(clusterUrl("/api/intelligence/recurring", cluster));
      const p = list.problems.find((x) => x.sessionId === id) || list.problems.find((x) => x.title && d.title?.startsWith(x.title));
      if (!p) throw new Error("This problem has happened only once — a Problem record is for problems that come back");
      const r = await call(clusterUrl("/api/intelligence/recurring/problem", cluster), { method: "POST", body: { key: p.key } });
      setD({ ...d, problem: r }); showToast(`Problem record ${r.number || ""} raised`, "ok");
    } catch (e) { showToast(e.message, "err"); }
    setPBusy(false);
  };
  const rec = d?.recurrence, dep = d?.depends, pf = ai?.permanentFix;
  return (
    <div className="fsx-back" role="dialog" aria-modal="true" aria-label="Incident insights" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ins-modal">
        {err && <div className="aio-err">{err}</div>}
        {!d && !err && <div className="aio-muted" style={{ padding: 20 }}>Reading the incident…</div>}
        {d && <>
          <header className="ins-h">
            <span className={"kg-tag " + (d.severity === "SEV-1" ? "r" : d.severity === "SEV-2" ? "a" : "b")}>{d.severity}</span>
            <h2>{(d.title || "").replace(/\s*\(\+\d+ related signals?\)\s*$/, "")}</h2>
            <span className="ny-sp" />
            {rec?.count > 1 && <span className="kg-tag r">{rec.last30 ?? rec.count}× in 30 days</span>}
            {d.problem?.number ? <span className="kg-tag b">{d.problem.number}</span> : rec?.count > 1 && <button className="vc-btn sm" disabled={pBusy} onClick={raise}>Raise Problem record</button>}
            {d.incidentNumber && <span className="gr-muted">{d.incidentNumber}</span>}
            <RcaButtons s={{ id, verification: d.rca?.after, resolvedAt: null }} cluster={cluster} />
            <button className={"vc-btn sm" + (askOpen ? " primary" : "")} onClick={() => setAskOpen((v) => !v)} aria-expanded={askOpen}>Ask AI about this</button>
            <button className="vc-btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
          </header>
          <StatusTimeline id={id} cluster={cluster} />
          <div className="ins-tabs" role="tablist" aria-label="Incident">
            {[["root", "Root cause"], ["investigation", "Investigation"], ["fix", "Fix"], ["deps", "Dependencies"], ["history", rec?.count > 1 ? `History · ${rec.count}×` : "History"], ["warroom", d.warroom?.length ? `War room · ${d.warroom.length}` : "War room"]].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          <div className="ins-tab-body">
          {tab === "root" && <RootCause s={d.session} cluster={cluster} />}
          {tab === "investigation" && <Investigation id={id} cluster={cluster} initial={d.investigation} state={d.state} />}
          {tab === "fix" && <>
            <SopFixPlan s={d.session} id={id} cluster={cluster} />
            <div style={{ marginTop: 12 }}><FixDetail s={d.session} /></div>
            <section className="vc-card" style={{ marginTop: 12 }}><div className="ny-k">Permanent fix <span>so it stops coming back</span></div>
              {aiBusy && !pf ? <p className="gr-muted">AI is working out a permanent fix…</p> : pf ? <>
                <p className="ny-big"><b>{pf.title}</b></p><p className="ny-big">{pf.detail}</p>
                {pf.gitChange && <code className="ny-cmd">{pf.gitChange}</code>}
                <div className="gr-muted">{ENGINE[ai.engine] || "AI"} · from the trend, the history and the evidence</div>
              </> : <p className="gr-muted">{ai?.error ? `AI did not answer: ${ai.error}` : "No permanent fix suggested."}</p>}
              <div className="kg-form" style={{ marginTop: 8 }}>{pf && <button className="vc-btn primary sm" onClick={adopt} title="Learn this fix: it watches the problem in Shadow, then a person can make it active">Adopt as automation</button>}<button className="vc-btn ghost sm" disabled={aiBusy} onClick={refreshAI}>{aiBusy ? "Analysing…" : "Ask AI again"}</button></div>
            </section>
          </>}
          {tab === "deps" && <Dependencies dep={dep} graph={d.graph} id={id} cluster={cluster} session={d.session} state={d.state} onChange={reload} />}
          {tab === "history" && <>
            <section className="vc-card"><div className="ny-k">What happened when <span>one time axis</span></div><Timeline tl={d.timeline} narrative={ai} /></section>
            <div className="ins-grid two" style={{ marginTop: 12 }}>
              <section className="vc-card"><div className="ny-k">Has this happened before? <span>90 days · this cluster</span></div>
                {rec?.count > 1 ? <>
                  <table className="kg-t2"><thead><tr><th>When</th><th>Fix</th><th>Held for</th></tr></thead><tbody>
                    {rec.occurrences.map((o) => <tr key={o.id}><td>{day(o.at)}{o.current ? " (this one)" : ""}</td><td>{o.fix}{o.rolledBack ? " · rolled back" : ""}{!o.applied && o.fix !== "none" && o.fix !== "cleared on its own" && !o.current ? <span className="gr-muted"> · proposed, not applied</span> : null}{o.setBackTo ? <span className="ins-bad"> · set back to {o.setBackTo}</span> : null}</td>
                      <td className={o.heldDays == null ? "" : o.heldDays < 7 ? "ins-bad" : o.heldDays < 14 ? "ins-warn" : "ins-good"}>{o.heldDays == null ? "—" : `${Math.round(o.heldDays)} days`}</td></tr>)}
                  </tbody></table>
                  {rec.verdict && <p className="ins-say">{rec.verdict}</p>}
                  {ai?.whyRecurring && <p className="ins-say"><b>Why it comes back (AI):</b> {ai.whyRecurring}</p>}
                </> : <p className="kg-note">First time on this cluster in 90 days.</p>}
              </section>
              <section className="vc-card"><div className="ny-k">What's next <span>prediction</span></div>
                {d.prediction ? <div className="ins-pred">{d.prediction.text}</div> : <p className="gr-muted">Not enough history or trend to predict.</p>}
              </section>
            </div>
          </>}
          {tab === "warroom" && ((d.warroom?.length > 0 || d.severity === "SEV-1") ? <WarRoom d={d} cluster={cluster} onChange={reload} />
            : <p className="kg-note">War rooms open automatically for SEV-1 incidents. This incident did not need one.</p>)}
          </div>
          {askOpen && (
            <section className="vc-card ins-ask" style={{ marginTop: 12 }}>
              <b>Ask AI about this incident</b>
              <div className="ins-sugg">{["Why did it start now?", "Did a recent change cause this?", "What else is affected?"].map((t) => <button key={t} className="aio-link" onClick={() => { setQ(t); ask(t); }}>{t}</button>)}</div>
              <form onSubmit={(e) => { e.preventDefault(); ask(); }} className="kg-form"><input className="aq-in" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Answers use only this incident's evidence" aria-label="Question" autoFocus /><button className="vc-btn sm" disabled={asking}>{asking ? "…" : "Ask"}</button></form>
              {ans && <div className="ins-ans">{ans.error ? <span className="ins-bad">{ans.error}</span> : <>{ans.answer}<div className="gr-muted">{ENGINE[ans.engine] || "AI"}{ans.checked ? ` · ${ans.verified} of ${ans.checked} facts checked against the evidence` : ""}</div></>}</div>}
            </section>
          )}
        </>}
      </div>
    </div>
  );
}

const ENGINE_NAME = { private: "Private AI Factory", azure: "Azure OpenAI" };
/** Incident page → Root cause. */
function RootCause({ s, cluster }) {
  if (!s) return null;
  const r = s.rca || {};
  const confirmed = (r.hypotheses || []).filter((h) => h.status === "confirmed").length;
  const ruled = (r.hypotheses || []).filter((h) => h.status === "ruled_out").map((h) => h.title.replace(/^An? /, "").toLowerCase());
  return (
    <>
      <section className="vc-card">
        <div className="ny-k">Root cause{r.confidenceScore != null && <span>confidence {r.confidenceScore}{r.engine?.used ? ` · ${ENGINE_NAME[r.engine.used] || "AI"}` : r.aiAnalysed ? " · AI" : " · evidence rules"}</span>}</div>
        <p className="ins-rc">{r.rootCause || "Being worked out…"}</p>
        {r.impact && <p className="gr-muted">Impact: {r.impact}</p>}
        <div className="ny-mini">
          {r.claims && <span className="ny-ok">✓ {r.claims.verified} of {r.claims.checked} facts verified</span>}
          {confirmed > 0 && <span>{confirmed} cause{confirmed === 1 ? "" : "s"} confirmed</span>}
          {ruled.length > 0 && <span>ruled out: {ruled.slice(0, 3).join(", ")}</span>}
        </div>
      </section>
      <div style={{ marginTop: 12 }}><RcaEvidence s={s} cluster={cluster} /></div>
    </>
  );
}

/** Incident page → Fix: what was (or will be) changed, and how it was checked. */
function FixDetail({ s }) {
  if (!s) return null;
  const m = s.remediation || {};
  const rows = (snap) => snap?.rows || [];
  return (
    <section className="vc-card">
      <div className="ny-k">What was prepared {m.command && <span>risk {m.risk || "—"} · {m.reversible ? "reversible" : "not reversible"}{s.dryRunOk ? " · dry run passed" : ""}</span>}</div>
      {m.command ? <details className="ny-cmdh"><summary>Show command</summary><code className="ny-cmd">{m.command}</code></details> : <p className="ny-big">No safe automatic fix. {s.escalationReason || "A person needs to look at this."}</p>}
      {m.description && <p className="gr-muted">{m.description}</p>}
      {(s.approvedBy || s.autoApproved) && <p className="gr-muted">Approved by {s.autoApproved ? "the auto-remediation policy" : s.approvedBy}</p>}
      {s.verification && <p className={s.verification.ok ? "ny-ok" : "ins-bad"}>{s.verification.ok ? "✓ Verified" : "✗ Not verified"}: {s.verification.summary}{s.stability ? ` · ${s.stability.summary}` : ""}</p>}
      {s.gitops?.pr && <p className="gr-muted">Git pull request <a href={s.gitops.pr.url} target="_blank" rel="noreferrer">#{s.gitops.pr.number}</a> so Argo CD keeps the fix</p>}
      {(rows(s.beforeSnapshot).length > 0 || rows(s.afterSnapshot).length > 0) && (
        <div className="ins-grid two" style={{ marginTop: 10 }}>
          {[["Before", s.beforeSnapshot], ["After", s.afterSnapshot]].map(([l, snap]) => (
            <div key={l}><div className="ny-k">{l}</div>
              {rows(snap).length ? <table className="kg-t2"><thead><tr><th>Pod</th><th>Ready</th><th>Status</th><th>Restarts</th></tr></thead><tbody>
                {rows(snap).map((r) => <tr key={r.name}><td>{r.name}</td><td>{r.ready}</td><td>{r.status}</td><td>{r.restarts}</td></tr>)}
              </tbody></table> : <p className="gr-muted">—</p>}
            </div>
          ))}
        </div>
      )}
      {s.terminal?.length > 0 && <details style={{ marginTop: 8 }}><summary className="gr-muted">What ran</summary><pre className="ins-term">{s.terminal.join("\n")}</pre></details>}
    </section>
  );
}

/** Incidents → Recurring problems (this cluster). */
export function RecurringProblems({ cluster, onOpen }) {
  const [d, setD] = useState(null);
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(null);
  const load = () => call(clusterUrl(`/api/intelligence/recurring?days=${days}`, cluster)).then(setD).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster, days]);
  const raise = async (p) => { setBusy(p.key); try { const r = await call(clusterUrl("/api/intelligence/recurring/problem", cluster), { method: "POST", body: { key: p.key } }); showToast(`Problem record ${r.number || ""} raised`, "ok"); load(); } catch (e) { showToast(e.message, "err"); } setBusy(null); };
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading recurring problems…</div></div>;
  const spark = (w) => { const m = Math.max(1, ...w); return <svg width="64" height="18" aria-hidden="true"><polyline fill="none" stroke="currentColor" strokeWidth="2" points={w.map((v, i) => `${(i / Math.max(1, w.length - 1)) * 62 + 1},${17 - (v / m) * 15}`).join(" ")} /></svg>; };
  return (
    <div className="intel-section arx">
      <div className="arx-head">
        <div><div className="aq-title">Recurring problems</div>
          <div className="kg-note">Problems that keep coming back on this cluster, ranked by time lost. {d.autoProblemAfter ? `A ServiceNow Problem record is raised automatically after ${d.autoProblemAfter} occurrences.` : "Problem records are raised by hand."}</div></div>
        <div className="kg-form">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">{[7, 30, 90].map((x) => <option key={x} value={x}>Last {x} days</option>)}</select>
          <a className="vc-btn ghost sm" href={clusterUrl("/api/intelligence/recurring/report", cluster)} download>Weekly report</a>
        </div>
      </div>
      <div className="vc-card">
        {d.problems.length ? <table className="kg-t2"><thead><tr><th>Problem</th><th>Times</th><th>Trend</th><th>Time lost</th><th>Fixes tried</th><th>Why it comes back (AI)</th><th>Problem record</th><th /></tr></thead><tbody>
          {d.problems.map((p) => <tr key={p.key}>
            <td><b>{p.title}</b><div className="gr-muted">{p.namespace}{p.open ? " · open now" : ""}</div></td>
            <td><b>{p.count}</b></td>
            <td className={"ins-tr " + p.trend}>{spark(p.weeks)}<div className="gr-muted">{p.trend}</div></td>
            <td>{p.timeLostMin >= 60 ? `${Math.floor(p.timeLostMin / 60)} h ${p.timeLostMin % 60} m` : `${p.timeLostMin} m`}</td>
            <td className="gr-muted">{Object.entries(p.fixes).map(([f, n]) => `${f} ×${n}`).join(", ") || "none"}</td>
            <td>{p.why || <span className="gr-muted">open Insights to analyse</span>}</td>
            <td>{p.problem?.number ? <span className="kg-tag b">{p.problem.number}</span> : <button className="vc-btn sm" disabled={busy === p.key || !d.servicenow} title={d.servicenow ? "" : "ServiceNow is not configured"} onClick={() => raise(p)}>Raise</button>}</td>
            <td><button className="vc-btn ghost sm" onClick={() => onOpen(p.sessionId)}>Insights</button></td>
          </tr>)}
        </tbody></table> : <p className="kg-note">No problem came back more than once in the last {days} days.</p>}
      </div>
    </div>
  );
}

/** What depends on the workload, drawn from the knowledge graph: who uses it → way in → service → workload → what it uses. */
function DependsOn({ dep, graph }) {
  if (!dep) return null;
  if (dep.error) return <section className="vc-card"><div className="ny-k">What depends on it <span>knowledge graph</span></div><p className="gr-muted">{dep.error}</p></section>;
  const it = (id, kind, name, sub, level = "n") => ({ id, kind, kindLabel: kind, name, sub, level });
  const users = [
    ...(dep.internet ? [it("internet", "Internet", "Internet", "users reach it from outside")] : []),
    ...(dep.business || []).map((b) => it(`biz:${b.name}`, "Business service", b.name, b.tier ? `Tier ${b.tier}` : "business service", b.tier === 1 ? "a" : "n")),
    ...(dep.app?.owner ? [it("owner", "Owner", dep.app.owner, "owner of the app")] : []),
  ];
  const ins = (dep.routes || []).map((r) => it(`r:${r.name}`, r.kind, r.name, r.kind === "Route" ? "route" : r.kind.toLowerCase(), "a"));
  const svcs = (dep.services || []).map((r) => it(`s:${r.name}`, "Service", r.name, "service", "a"));
  const wl = it("wl", "Workload", dep.workload?.name, `failing · ${dep.workload?.pods ?? 0} pod${dep.workload?.pods === 1 ? "" : "s"}${dep.app ? ` · app ${dep.app.name}` : ""}`, "r");
  const same = (dep.siblings || []).slice(0, 3).map((n) => it(`sib:${n}`, "Workload", n, "same app"));
  const uses = [...(dep.storage || []).map((r) => it(`v:${r.name}`, "Claim", r.name, "storage")), ...(dep.models || []).map((m) => it(`m:${m}`, "Model", m, "calls this model"))];
  const columns = [
    users.length && { title: "WHO USES IT", items: users },
    ins.length && { title: "WAY IN", items: ins },
    svcs.length && { title: "SERVICE", items: svcs },
    { title: "WORKLOAD", items: [wl, ...same] },
    uses.length && { title: "USES", items: uses },
  ].filter(Boolean);
  const ids = (col) => (col ? col.items.map((x) => x.id) : []);
  const order = columns.map(ids);
  const links = [];
  for (let c = 0; c < order.length - 1; c++) {
    const from = c === order.length - 2 && columns[c + 1].title === "USES" ? ["wl"] : order[c];
    const to = columns[c + 1].title === "WORKLOAD" ? ["wl"] : order[c + 1];
    for (const f of from) for (const t of to) links.push({ from: f, to: t });
  }
  const none = !users.length && !ins.length && !svcs.length && !uses.length;
  return (
    <section className="vc-card">
      <div className="ny-k">What depends on it <span>{graph?.label || "knowledge graph"}</span></div>
      {none ? <p className="gr-muted">Nothing in the knowledge graph points at {dep.workload?.name} — no route, service, storage or business label found.</p>
        : <ColumnGraph columns={columns} links={links} width={Math.max(700, columns.length * 230)} ariaLabel={`What depends on ${dep.workload?.name}`} />}
      {!dep.business?.length && <p className="gr-muted" style={{ marginTop: 6 }}>Tip: label the namespace with <code>tcs.com/business</code>, <code>tcs.com/tier</code> and <code>tcs.com/owner</code> to show the business service and owner here.</p>}
    </section>
  );
}

/* ───────── Dependencies: map · where else the image runs · what's inside the image ───────── */
function Dependencies({ dep, graph, id, cluster, session, state, onChange }) {
  const [tab, setTab] = useState("map");
  return (
    <section className="vc-card">
      <div className="ny-k">Dependencies <span>{graph?.label || "knowledge graph"}</span></div>
      <div className="dp-tabs" role="tablist">{[["map", "Dependency map"], ["app", "Whole application"], ["image", "Where else this image runs"], ["inside", "What's inside the image"]].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === "map" && (dep?.impact ? <>
        <DepImpact dep={dep} id={id} cluster={cluster} session={session} state={state} onChange={onChange} />
        <details className="dpi-k8s"><summary>Kubernetes detail: route, service and pods of {dep.workload?.name}</summary><DepMap dep={dep} /></details>
      </> : <DepMap dep={dep} />)}
      {tab === "app" && <AppTable dep={dep} />}
      {tab === "image" && <ImageFleet id={id} cluster={cluster} />}
      {tab === "inside" && <ImageInside id={id} cluster={cluster} />}
    </section>
  );
}

const HEALTH = { failing: ["r", "failing"], degraded: ["a", "degraded"], healthy: ["g", "healthy"], idle: ["n", "scaled to 0"] };
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null);
const podLine = (n) => `${n.ready}/${n.total} ready${n.waiting ? ` · ${n.waiting}` : ""}${n.state !== "healthy" && n.since ? ` · since ${hhmm(n.since)}` : ""}`;

/** The incident's application as an impact chain: root, who is affected and why, and what to do first. */
function DepImpact({ dep, id, cluster, session, state, onChange }) {
  const im = dep.impact, kn = dep.knowledge || { nodes: {}, links: {} };
  const [busy, setBusy] = useState(false);
  const nodeOf = (n) => im.services.find((x) => x.name === n) || { name: n, ready: 0, total: 0, state: "idle" };
  const root = nodeOf(im.root);
  const rem = session?.remediation;
  const users = kn.nodes[im.root]?.usersSee;
  const affectedNames = im.affected;
  const approve = async () => {
    setBusy(true);
    try { await call(clusterUrl(`/api/intelligence/incident-sessions/${id}/approve`, cluster), { method: "POST", body: { actor: "operator" } }); showToast("Applying the fix — verification follows automatically", "ok"); onChange?.(); } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const cols = [...im.levels].reverse(); // farthest callers on the left, the root on the right
  const box = (n, hop) => {
    const x = nodeOf(n), isRoot = n === im.root, isFocus = n === im.focus && !im.rootIsFocus;
    const cls = isRoot ? "root" : x.state === "healthy" ? "aff" : "aff bad";
    return <div key={n} className={"dpi-node " + cls}><b>{n}</b><span>{podLine(x)}</span>
      <em>{isRoot ? (im.rootIsFocus ? "root cause" : "likely root cause") : isFocus ? "incident raised here" : hop === 1 ? "affected · direct" : `affected · ${hop} hops`}</em></div>;
  };
  const linkRow = (l) => { const k = kn.links[`${l.from}>${l.to}`] || {}; return (
    <tr key={`${l.from}>${l.to}`}><td><b>{l.from} → {l.to}</b></td><td>{k.usedFor || <span className="gr-muted">—</span>}</td>
      <td>{l.key ? <code>{l.value ? `${l.key}=${l.value}` : l.key}</code> : null} <span className="dp-src cfg">{l.source === "env" || !l.source ? "config" : l.source}</span>{(k.docs || []).map((d) => <span key={d} className="dp-src doc">{d}</span>)}</td>
      <td>{k.ifBreaks || <span className="gr-muted">—</span>}</td></tr>); };
  const direct = affectedNames.filter((n) => im.levels[1]?.nodes.includes(n));
  const farther = affectedNames.filter((n) => !direct.includes(n));
  return (
    <div className="dpi">
      <div className={"dpi-verdict " + (im.rootIsFocus ? "r" : "a")}>
        <b>{im.rootIsFocus
          ? `${im.root} is the root${users ? `: ${users}` : ""}.`
          : `${im.focus} is failing, but the likely cause is ${im.focusDepth === 1 ? "one level" : `${im.focusDepth} levels`} down: ${im.root} is not ready.`}</b>
        <p>{im.rootIsFocus
          ? <>{im.root} has {root.ready} of {root.total} pods ready{root.waiting ? ` (${root.waiting})` : ""}.{affectedNames.length ? <> {direct.join(", ")} {direct.length === 1 ? "depends" : "depend"} on it directly{farther.length ? <>, and {farther.join(", ")} through {direct.length === 1 ? "it" : "them"}</> : null}{im.customers ? " — so customers feel it" : ""}.</> : " Nothing else in the application calls it."}{im.healthyBelow.length ? ` Everything it depends on is healthy (${im.healthyBelow.join(", ")}): nothing deeper caused it.` : ""}</>
          : <>{im.root} {im.rootSince ? `has not been ready since ${hhmm(im.rootSince)}` : "is not ready"}{im.focusSince ? `, before ${im.focus} failed at ${hhmm(im.focusSince)}` : ""}. Fixing {im.focus} alone will not help; fix {im.root} first.</>}</p>
      </div>
      <div className="ny-k">Impact chain <span>application · {im.app}</span></div>
      <div className="dpi-chain">
        {im.customers && <><div className="dpi-node users"><b>Customers</b><span>through the route</span><em>{users || "affected"}</em></div><i className="dpi-arr">calls</i></>}
        {cols.map((lv, i) => <Fragment key={lv.hop}><div className="dpi-col">{lv.nodes.map((n) => box(n, lv.hop))}</div>{i < cols.length - 1 && <i className="dpi-arr">calls</i>}</Fragment>)}
      </div>
      <p className="gr-muted">Read right to left: the red box failed; amber boxes depend on it.{im.unaffected.length ? ` Not affected: ${im.unaffected.join(", ")}.` : ""}</p>
      <div className="dpi-g2">
        <div className="dpi-box"><div className="ny-k">Why each depends on the next</div>
          {im.path.length ? <table className="kg-t2"><thead><tr><th>Link</th><th>What it uses it for</th><th>How we know</th><th>If it breaks</th></tr></thead><tbody>{im.path.map(linkRow)}</tbody></table>
            : <p className="gr-muted">Nothing in the application calls {im.root}.</p>}
          <p className="gr-muted" style={{ marginTop: 6 }}>Links come from each service's configuration (env vars, ConfigMaps){kn.arch ? <>; descriptions from {kn.arch.id} and the service cards</> : "; add service cards and an architecture document to the SOP library to explain each link"}.</p></div>
        <div className="dpi-box"><div className="ny-k">Bring it back <span>in this order</span></div>
          <ol className="dpi-steps">
            <li><b>Fix {im.root}</b>{im.rootIsFocus && rem?.description ? <> — {rem.description}</> : !im.rootIsFocus ? <> — it is the likely cause; open its incident or follow its SOP</> : null}
              {im.rootIsFocus && session?.sopPlan?.sources?.[0] && <span className="dp-src doc">{session.sopPlan.sources[0].docId} {session.sopPlan.sources[0].section}</span>}
              {im.rootIsFocus && state === "awaiting_approval" && rem?.command && <div><button className="vc-btn primary sm" disabled={busy} onClick={approve}>{busy ? "Applying…" : "Approve fix"}</button>{session?.dryRunOk && <span className="gr-muted"> dry run passed</span>}</div>}</li>
            {direct.length > 0 && <li><b>Check {direct.join(", ")} {direct.length === 1 ? "reconnects" : "reconnect"}</b><span className="gr-muted">No restart needed: {direct.length === 1 ? "it calls" : "they call"} {im.root} again once it is back.</span></li>}
            {farther.length > 0 && <li><b>Confirm {farther.join(", ")} {farther.length === 1 ? "recovers" : "recover"}</b><span className="gr-muted">{farther.length === 1 ? "It depends" : "They depend"} on {im.root} only through {direct.join(", ")}.</span></li>}
          </ol>
          {affectedNames.length > 0 && <p className="gr-muted">Do not restart {affectedNames.join(", ")}: {affectedNames.length === 1 ? "it recovers" : "they recover"} by {affectedNames.length === 1 ? "itself" : "themselves"} once {im.root} is back.</p>}</div>
      </div>
    </div>
  );
}

/** Every service of the application: health, links, and what users see if it fails. */
function AppTable({ dep }) {
  if (!dep?.impact) return <DepMap dep={dep} />;
  const im = dep.impact, kn = dep.knowledge || { nodes: {} };
  const tag = (n) => { if (n.name === im.root) return <span className="kg-tag r">{n.ready}/{n.total} · failing</span>; if (im.affected.includes(n.name)) return <span className="kg-tag a">affected</span>; const [c, l] = HEALTH[n.state] || HEALTH.healthy; return <span className={"kg-tag " + c}>{l}</span>; };
  return (
    <>
      <p className="ny-big"><b>{im.app}</b> <span className="gr-muted">· {im.services.length} services · {im.services.filter((n) => n.state === "failing" || n.state === "degraded").length} unhealthy, {im.affected.length} affected</span></p>
      <table className="kg-t2"><thead><tr><th>Service</th><th>Health</th><th>Calls</th><th>Called by</th><th>If it fails, users see</th></tr></thead><tbody>
        {im.services.map((n) => <tr key={n.name} className={n.name === im.root ? "dp-cur" : ""}><td><b>{n.name}</b>{n.internet ? <span className="gr-muted"> · internet</span> : null}</td><td>{tag(n)}</td>
          <td>{n.calls.length > 3 ? `${n.calls.length} services` : n.calls.join(", ") || "—"}</td><td>{[...(n.internet ? ["customers"] : []), ...n.calledBy].join(", ") || "—"}</td>
          <td>{kn.nodes[n.name]?.usersSee || kn.nodes[n.name]?.does || <span className="gr-muted">—</span>}</td></tr>)}
      </tbody></table>
      <p className="gr-muted" style={{ marginTop: 6 }}>From the knowledge graph (configuration and pod health){kn.arch ? ` and ${kn.arch.id}` : ""}.</p>
    </>
  );
}

function DepMap({ dep }) {
  if (!dep) return <p className="gr-muted">Reading the knowledge graph…</p>;
  if (dep.pending) return <p className="gr-muted ny-loading"><b>Building this cluster's knowledge graph</b> — the first time reads every workload, service and route; this panel fills in by itself.</p>;
  if (dep.error) return <p className="gr-muted">{dep.error}</p>;
  const it = (id, kind, name, sub, level = "n") => ({ id, kind, kindLabel: kind, name, sub, level });
  const callers = [
    ...(dep.internet ? [it("internet", "Internet", "Internet", "users reach it from outside")] : []),
    ...(dep.callers || []).map((c) => it(`c:${c.ns}/${c.name}`, "Workload", c.name, `${c.ns} · calls it (${c.key || "config"})`)),
    ...(dep.business || []).map((b) => it(`biz:${b.name}`, "Business service", b.name, b.tier ? `Tier ${b.tier}` : "business service", b.tier === 1 ? "a" : "n")),
  ];
  const ins = (dep.routes || []).map((r) => it(`r:${r.name}`, r.kind, r.name, r.kind === "Route" ? "route" : r.kind.toLowerCase(), "a"));
  const svcs = (dep.services || []).map((r) => it(`s:${r.name}`, "Service", r.name, "service", "a"));
  const pods = (dep.pods || []).map((p) => it(`p:${p.name}`, "Pod", p.name.replace(/^(.{10}).*(-[a-z0-9]{5})$/, "$1…$2"), p.ready ? `Running · ${p.restarts} restarts` : `${p.waiting || p.phase || "not ready"} · ${p.restarts} restarts`, p.ready ? "g" : "r"));
  const calls = (dep.calls || []).map((c) => it(`k:${c.name}`, c.kind, c.kind === "External" ? c.name : `${c.name}`, c.kind === "External" ? "outside the cluster" : `${c.ready}/${c.pods} ready${c.workload && c.workload !== c.name ? ` · ${c.workload}` : ""}`, c.kind === "External" ? "n" : c.ready < c.pods ? "r" : "n"));
  const stores = [...new Set([...(dep.storage || []).map((x) => x.name), ...(dep.calls || []).flatMap((c) => c.stores || [])])].map((n) => it(`v:${n}`, "Claim", n, "volume"));
  const columns = [
    callers.length && { key: "callers", title: "WHO CALLS IT", items: callers },
    ins.length && { key: "ins", title: "WAY IN", items: ins },
    svcs.length && { key: "svcs", title: "SERVICE", items: svcs },
    { key: "pods", title: `PODS · ${dep.capacity?.ready ?? 0}/${dep.capacity?.total ?? 0} READY`, items: pods.length ? pods : [it("wl", "Workload", dep.workload?.name, "no pods running", "r")] },
    calls.length && { key: "calls", title: "WHAT IT CALLS", items: calls },
    stores.length && { key: "stores", title: "STORES DATA IN", items: stores },
  ].filter(Boolean);
  const col = (k) => columns.find((c) => c.key === k)?.items.map((x) => x.id) || [];
  const links = [];
  const add = (from, to) => { for (const f of from) for (const t of to) links.push({ from: f, to: t }); };
  add(col("callers").filter((x) => x === "internet"), col("ins").length ? col("ins") : col("svcs"));
  add(col("callers").filter((x) => x !== "internet" && !x.startsWith("biz:")), col("svcs").length ? col("svcs") : col("pods"));
  add(col("ins"), col("svcs"));
  add(col("svcs"), col("pods"));
  const firstPod = col("pods").slice(0, 1);
  add(firstPod, col("calls"));
  for (const c of dep.calls || []) for (const v of c.stores || []) links.push({ from: `k:${c.name}`, to: `v:${v}` });
  for (const v of dep.storage || []) links.push({ from: firstPod[0], to: `v:${v.name}` });
  const how = [
    ...(dep.callers || []).map((c) => [`${c.name} → ${c.service}`, "config", `${c.source || "env"} ${c.key || ""}`]),
    ...(dep.calls || []).map((c) => [`${dep.workload?.name} → ${c.name}`, "config", `${c.source || "env"} ${c.key || ""}`]),
    ...(ins.length || svcs.length ? [["route → service → pods", "Kubernetes", "route target, service selector"]] : []),
  ];
  const cap = dep.capacity || {};
  const downCallees = (dep.calls || []).filter((c) => c.kind === "Service" && c.ready < c.pods);
  return (
    <>
      <ColumnGraph columns={columns} links={links} width={Math.max(760, columns.length * 210)} ariaLabel={`Dependencies of ${dep.workload?.name}`} />
      <div className="ins-grid two" style={{ marginTop: 10 }}>
        <div><div className="ny-k">How each link was found</div>
          {how.length ? <table className="kg-t2"><tbody>{how.map(([a, k, d], i) => <tr key={i}><td>{a}</td><td><span className={"dp-src " + (k === "config" ? "cfg" : "k8s")}>{k}</span> <span className="gr-muted">{d}</span></td></tr>)}</tbody></table> : <p className="gr-muted">Only Kubernetes links found.</p>}
          <p className="gr-muted" style={{ marginTop: 6 }}>Calls are read from env vars and ConfigMaps that name a service. Calls made only in code are not seen.</p></div>
        <div><div className="ny-k">Impact of this incident <span>from the map</span></div>
          <ul className="dp-imp">
            <li>{cap.total ? (cap.ready === 0 ? <><b>Down</b>: none of {cap.total} pods ready</> : cap.ready < cap.total ? <>At <b>{Math.round((cap.ready / cap.total) * 100)}% capacity</b> ({cap.ready} of {cap.total} pods ready)</> : <>All {cap.total} pods ready</>) : "No pods running"}</li>
            {(dep.callers || []).length > 0 && <li>{(dep.callers || []).map((c) => c.name).join(", ")} {cap.ready === 0 ? "cannot reach it" : "may see errors or slow answers"}</li>}
            {(dep.calls || []).filter((c) => c.kind === "Service").length > 0 && <li>{downCallees.length ? <>{downCallees.map((c) => c.name).join(", ")} {downCallees.length === 1 ? "is" : "are"} also unhealthy — check them first</> : <>{(dep.calls || []).filter((c) => c.kind === "Service").map((c) => c.name).join(", ")} healthy — not the cause</>}</li>}
          </ul></div>
      </div>
      {!dep.business?.length && <p className="gr-muted">Tip: label the namespace with <code>tcs.com/business</code>, <code>tcs.com/tier</code> and <code>tcs.com/owner</code> to show the business service and owner.</p>}
    </>
  );
}

function ImageFleet({ id, cluster }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call(clusterUrl(`/api/intelligence/incident-sessions/${id}/image-usage`, cluster)).then(setD).catch((e) => setD({ error: e.message })); }, [id, cluster]);
  const use = async () => { setBusy(true); try { await call(clusterUrl(`/api/intelligence/incident-sessions/${id}/use-memory`, cluster), { method: "POST", body: { limit: d.insight.limit, from: d.insight.from } }); showToast(`Fix now sets ${d.insight.limit} (dry run passed)`, "ok"); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  if (!d) return <p className="gr-muted">Looking across the fleet…</p>;
  if (d.error || !d.image) return <p className="gr-muted">{d.error || d.note}</p>;
  return (
    <>
      <p className="ny-big"><b>{d.image}</b> <span className="gr-muted">· every cluster's knowledge graph</span></p>
      <table className="kg-t2"><thead><tr><th>Cluster</th><th>Namespace / workload</th><th>Tag</th><th>Pods</th><th>Memory limit</th><th>Peak (7 d)</th><th>Health</th></tr></thead><tbody>
        {d.rows.map((r, i) => <tr key={i} className={r.current ? "dp-cur" : ""}><td><b>{r.cluster}</b>{r.current ? " (this one)" : ""}</td><td>{r.ns} / {r.workload}</td><td>{r.tag}</td><td>{r.ready}/{r.pods}</td><td>{r.memLimit || "none"}</td><td>{r.peakMi != null ? `${r.peakMi} Mi` : "—"}</td>
          <td>{r.oom30d ? <span className="kg-tag r">OOMKilled ×{r.oom30d} / 30 d</span> : r.ready < r.pods ? <span className="kg-tag a">{r.restarts} restarts</span> : <span className="kg-tag g">healthy</span>}</td></tr>)}
      </tbody></table>
      {d.rows.length <= 1 && <p className="gr-muted">This image runs only here.</p>}
      {d.insight && <div className="dp-ins"><b>Insight:</b> {d.insight.text} <button className="vc-btn primary sm" disabled={busy} onClick={use}>Use {d.insight.limit} like {d.insight.from.split(" ")[0]}</button></div>}
    </>
  );
}

function ImageInside({ id, cluster }) {
  const [d, setD] = useState(null);
  const [all, setAll] = useState(false);
  const [q, setQ] = useState({ name: "", version: "" });
  const [res, setRes] = useState(null);
  useEffect(() => { call(clusterUrl(`/api/intelligence/incident-sessions/${id}/image-inside`, cluster)).then(setD).catch((e) => setD({ found: false, note: e.message })); }, [id, cluster]);
  const search = async (e) => { e.preventDefault(); if (!q.name) return; setRes({ busy: true }); try { setRes(await call(clusterUrl(`/api/intelligence/package-usage?name=${encodeURIComponent(q.name)}&version=${encodeURIComponent(q.version)}`, cluster))); } catch (er) { setRes({ error: er.message }); } };
  if (!d) return <p className="gr-muted">Reading the Trivy SBOM…</p>;
  const fleet = d.fleet?.totals || {};
  return (
    <>
      {!d.found ? <p className="gr-muted">{d.note}</p> : <>
        <div className="ins-grid two">
          <div><div className="ny-k">Built from <span>image labels</span></div>
            <table className="kg-t2"><tbody>
              <tr><td>Image</td><td><code>{d.image}</code></td></tr>
              <tr><td>Source</td><td>{d.labels?.source || <span className="gr-muted">not labelled — add org.opencontainers.image.source in the build</span>}</td></tr>
              <tr><td>Commit</td><td>{d.labels?.revision ? <><code>{String(d.labels.revision).slice(0, 12)}</code>{d.labels.message ? ` · “${d.labels.message}”` : ""}</> : <span className="gr-muted">not labelled (org.opencontainers.image.revision)</span>}</td></tr>
              {d.labels?.base && <tr><td>Base image</td><td>{d.labels.base}</td></tr>}
              {d.previous && <tr><td>Since {d.previous.tag}</td><td>{d.previous.counts.changed} changed · {d.previous.counts.added} added · {d.previous.counts.removed} removed</td></tr>}
            </tbody></table></div>
          <div><div className="ny-k">Key packages <span>SBOM · {d.total} packages · {Object.entries(d.byType || {}).map(([k, v]) => `${v} ${k}`).join(", ")}</span></div>
            {d.key?.length ? <table className="kg-t2"><thead><tr><th>Package</th><th>Version</th><th>Note</th></tr></thead><tbody>
              {d.key.map((p) => { const f = fleet[`${p.name}@${p.version}`]; return <tr key={p.name + p.version}><td>{p.name}<div className="gr-muted">{p.type}</div></td><td>{p.version}</td>
                <td>{p.changed && <span className="kg-tag a">changed {p.changed.from} →</span>} {p.added && <span className="kg-tag a">new in this image</span>} {p.cves.slice(0, 2).map((c) => <span key={c.id} className="kg-tag r">{c.id} · {c.severity}</span>)} {f && f.images > 1 && <span className="kg-tag b">also in {f.images - 1} image{f.images - 1 === 1 ? "" : "s"} in the fleet</span>}</td></tr>; })}
            </tbody></table> : <p className="gr-muted">No package changed since the previous image and none has a high or critical CVE.</p>}
            <button className="aio-link" onClick={() => setAll((x) => !x)}>{all ? "Hide" : `Show all ${d.total} packages`}</button>
            {all && <div className="dp-all">{(d.packages || []).map((p) => <span key={p.type + p.name}>{p.name} <b>{p.version}</b></span>)}</div>}
          </div>
        </div>
      </>}
      <form className="dp-ask" onSubmit={search}>
        <b>Ask the fleet:</b> which images contain
        <input className="aq-in" placeholder="package, e.g. pyarrow" value={q.name} onChange={(e) => setQ({ ...q, name: e.target.value })} aria-label="Package" />
        <input className="aq-in" style={{ width: 110 }} placeholder="version" value={q.version} onChange={(e) => setQ({ ...q, version: e.target.value })} aria-label="Version" />
        <button className="vc-btn sm">Search</button>
        {res && !res.busy && !res.error && Object.values(res.totals || {})[0] && <span><b>{Object.values(res.totals)[0].images} images · {Object.values(res.totals)[0].workloads} workloads · {res.clusters.length} clusters</b></span>}
        {res?.busy && <span className="gr-muted">searching…</span>}{res?.error && <span className="ins-bad">{res.error}</span>}
      </form>
      {res && Object.values(res.totals || {})[0]?.list?.length > 0 && <div className="dp-all">{Object.values(res.totals)[0].list.map((x, i) => <span key={i}><b>{x.cluster}</b> {x.image}</span>)}</div>}
    </>
  );
}

/* ───────── Investigation: the checks, capacity by layer, options, conclusion ───────── */
const ST = { confirmed: ["ok", "confirmed"], problem: ["x", "problem"], degraded: ["w", "degraded"], ruled_out: ["ok", "ruled out"], has_room: ["ok", "has room"], unknown: ["n", "couldn't check"] };
export function Investigation({ id, cluster, initial, state }) {
  const [v, setV] = useState(initial || null);
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(null);
  const base = `/api/intelligence/incident-sessions/${id}`;
  const run = async () => { setBusy(true); try { setV(await call(clusterUrl(`${base}/investigation`, cluster), { method: "POST" })); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  useEffect(() => { if (!initial || Date.now() - Date.parse(initial.at) > 30 * 60000) run(); }, [id]);
  const act = async (o) => {
    setActing(o.id);
    try {
      if (o.action === "use-memory") await call(clusterUrl(`${base}/use-memory`, cluster), { method: "POST", body: { limit: o.limit, from: o.from } });
      if (o.action === "approve" || o.action === "use-memory") { await call(clusterUrl(`${base}/approve`, cluster), { method: "POST", body: { actor: "operator" } }); showToast("Approved — applying, then verification and ticket closure", "ok"); }
      if (o.action === "manual") { if (o.command) { try { await navigator.clipboard.writeText(o.command); showToast("Command copied", "ok"); } catch { showToast(o.command, "ok"); } } else showToast("This one needs a person — see the steps", "ok"); }
    } catch (e) { showToast(e.message, "err"); }
    setActing(null);
  };
  if (!v) return <section className="vc-card"><div className="ny-k">Investigation</div><p className="gr-muted">{busy ? "Checking every layer: container, workload, namespace, node, cluster, dependencies…" : "No investigation yet."}</p>{!busy && <button className="vc-btn sm" onClick={run}>Investigate</button>}</section>;
  const c = v.counts || {};
  const rec = v.options.find((o) => o.recommended);
  const canApprove = state === "awaiting_approval";
  return (
    <section className="vc-card iv">
      <div className="iv-h"><b>Investigation</b><span className="gr-muted">{c.checks} checks · {c.problems} problem{c.problems === 1 ? "" : "s"} · {c.ruledOut} ruled out{c.unknown ? ` · ${c.unknown} couldn't check` : ""} · {Math.round((v.ms || 0) / 1000)} s{v.conclusionBy && v.conclusionBy !== "rules" ? ` · ${v.conclusionBy === "private" ? "Private AI Factory" : v.conclusionBy === "azure" ? "Azure OpenAI" : "AI"}` : ""}</span><span className="ny-sp" /><button className="vc-btn ghost sm" disabled={busy} onClick={run}>{busy ? "Checking…" : "Run again"}</button></div>
      <p className="gr-muted" style={{ margin: "2px 0 6px" }}>Worked through like an SRE would: confirm the symptom, look at every layer, rule things out, then compare the fixes.</p>
      <ol className="iv-steps">{v.steps.map((x) => <li key={x.n}><i className={ST[x.status]?.[0] || "n"}>{x.n}</i><b>{x.title}</b><span>{x.detail} {(x.evidence || []).map((e) => <code key={e} className="ny-ev">{e}</code>)}</span><em className={"iv-st " + (ST[x.status]?.[0] || "n")}>{ST[x.status]?.[1] || x.status}</em></li>)}</ol>
      {(v.reasoning?.length > 0 || v.knowledge) && (
        <div className="iv-why">
          <div className="iv-box">
            <div className="ny-k">How we reached this conclusion</div>
            <ol className="iv-chain">{(v.reasoning || []).map((r, i) => (
              <li key={i} className={r.stage === "Therefore" ? "end" : r.stage === "Conflict" ? "warn" : ""}><b>{r.stage}</b><span>{r.text}</span>
                {r.refs?.length > 0 && <em>{r.refs.map((x) => <code key={x} className="ny-ev">{x}</code>)}</em>}</li>
            ))}</ol>
          </div>
          <div className="iv-box">
            <div className="ny-k">Knowledge used <span>{v.knowledge?.method ? (v.knowledge.method === "keyword" ? "keyword search" : `search by meaning · ${v.knowledge.method}`) : "SOP library"}</span></div>
            {v.knowledge?.docs?.length ? (
              <ul className="iv-docs">{v.knowledge.docs.map((d) => (
                <li key={d.docId}>
                  <span className={"iv-kind " + d.kind}>{d.kind === "sop" ? "SOP" : d.kind === "architecture" ? "Architecture" : d.kind === "service" ? "Service card" : d.kind === "cluster" ? "Cluster card" : d.kind}</span>
                  <div><b>{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.docId}</a> : d.docId}</b> {d.title !== d.docId && <span>{d.title}</span>}
                    <div className="gr-muted">{d.sections.join(" · ")}{d.why?.length ? ` · ${d.why.join(", ")}` : ""}{d.owner ? ` · owner ${d.owner}` : ""}</div>
                    {d.quotes?.[0] && d.kind === "sop" && <q className="iv-q">{d.quotes[0].text}</q>}
                    {(d.kind === "architecture" || d.kind === "service") && <DocDiagrams id={d.docId} compact />}
                  </div>
                </li>
              ))}</ul>
            ) : <p className="gr-muted">No document in the SOP library matched this incident. Add an SOP (AI Intelligence → Automation → Playbooks & rules → SOP library); a draft is created automatically once a fix is verified.</p>}
            {v.knowledge && (
              <div className="iv-checks">
                {[["documented", "Documented"], ["proven", "Proven"], ["applies", "Applies now"]].map(([k, l]) => v.knowledge[k] && <span key={k} className={v.knowledge[k].ok ? "ok" : "no"} title={v.knowledge[k].text}>{v.knowledge[k].ok ? "✓" : "!"} {l}</span>)}
              </div>
            )}
          </div>
        </div>
      )}
      {v.usage && !v.usage.measured && (
        <p className="iv-note">Memory history: {v.usage.why || "Prometheus not reachable"}{v.usage.nowMi != null ? ` · live metrics used instead (${v.usage.nowMi} Mi now)` : ""}. Check it under Automation → Root cause engine, or with GET /api/intelligence/sizing-check.</p>
      )}
      <div className="ins-grid two" style={{ marginTop: 10 }}>
        <div className="iv-box"><div className="ny-k">Capacity, layer by layer <span>{v.kind === "oom" ? "after the recommended fix" : "now"}</span></div>
          {v.capacity.map((l) => <div key={l.name} className="iv-cap"><span>{l.name}</span><div className="iv-bar">{l.pct != null && <i style={{ width: `${Math.min(100, l.pct)}%`, background: l.pct > 90 ? "#e5484d" : l.pct > 75 ? "#dea02e" : "#2f7fe0" }} />}</div><span className="gr-muted">{l.text}</span></div>)}</div>
        <div className="iv-box"><div className="ny-k">What would change this conclusion</div><ul className="dp-imp">{v.changeMind.map((t, i) => <li key={i}>{t}</li>)}</ul></div>
      </div>
      <div className="ny-k" style={{ marginTop: 12 }}>Options compared</div>
      <div className="iv-opts">{v.options.map((o) => (
        <div key={o.id} className={"iv-opt" + (o.recommended ? " best" : "")}>
          <div className="iv-opt-h"><b>{o.id} · {o.title}</b>{o.recommended ? <span className="kg-tag g">recommended</span> : o.label ? <span className={"kg-tag " + (o.tone === "bad" ? "r" : "a")}>{o.label}</span> : null}</div>
          <div className="gr-muted">{o.sub}</div>
          {o.points?.length > 0 && <ul>{o.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
          {o.command && <code className="ny-cmd">{o.command}</code>}
          {!o.recommended && (o.action === "manual" || (canApprove && o.label !== "won't hold" && o.label !== "won't help")) && <button className="vc-btn ghost sm" disabled={!!acting} onClick={() => act(o)}>{o.action === "manual" ? (o.command ? "Copy command" : "Needs a person") : o.action === "use-memory" ? `Use ${o.limit} and approve` : "Approve this"}</button>}
        </div>))}</div>
      <div className="iv-concl"><b>Conclusion{v.confidence != null ? ` (fix confidence ${v.confidence}${v.rootCauseConfidence != null && v.rootCauseConfidence !== v.confidence ? ` · root cause ${v.rootCauseConfidence}` : ""})` : ""}:</b> {v.conclusion}
        <div className="kg-form" style={{ marginTop: 10 }}>
          {rec && (rec.action === "manual" || canApprove) && <button className="vc-btn primary sm" disabled={!!acting} onClick={() => act(rec)}>{acting === rec.id ? "…" : rec.action === "manual" ? (rec.command ? `Copy: ${rec.title}` : rec.title) : rec.action === "use-memory" ? `Use ${rec.limit} and approve` : `Approve ${rec.id}${/Git/.test(rec.title) ? " (fix + Git PR)" : ""}`}</button>}
          <a className="vc-btn ghost sm" href={clusterUrl(`${base}/investigation.md`, cluster)} download>Download investigation</a>
        </div></div>
    </section>
  );
}
