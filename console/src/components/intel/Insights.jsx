import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";
import { WarRoom } from "./Autonomy";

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
            <RcaButtons s={{ id, verification: d.rca?.after, resolvedAt: null }} cluster={cluster} />
            <button className="vc-btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
          </header>
          {(d.warroom?.length > 0 || d.severity === "SEV-1") && <WarRoom d={d} cluster={cluster} onChange={reload} />}
          <div className="ins-grid two">
            <section className="vc-card"><div className="ny-k">What happened when <span>one time axis</span></div><Timeline tl={d.timeline} narrative={ai} /></section>
            <section className="vc-card"><div className="ny-k">Has this happened before? <span>90 days · this cluster</span></div>
              {rec?.count > 1 ? <>
                <table className="kg-t2"><thead><tr><th>When</th><th>Fix</th><th>Held for</th></tr></thead><tbody>
                  {rec.occurrences.map((o) => <tr key={o.id}><td>{day(o.at)}{o.current ? " (this one)" : ""}</td><td>{o.fix}{o.rolledBack ? " · rolled back" : ""}</td>
                    <td className={o.heldDays == null ? "" : o.heldDays < 7 ? "ins-bad" : o.heldDays < 14 ? "ins-warn" : "ins-good"}>{o.heldDays == null ? "—" : `${Math.round(o.heldDays)} days`}</td></tr>)}
                </tbody></table>
                {rec.verdict && <p className="ins-say">{rec.verdict}</p>}
                {ai?.whyRecurring && <p className="ins-say"><b>Why it comes back (AI):</b> {ai.whyRecurring}</p>}
              </> : <p className="kg-note">First time on this cluster in 90 days.</p>}
            </section>
          </div>
          <div className="ins-grid three">
            <section className="vc-card"><div className="ny-k">Permanent fix <span>so it stops coming back</span></div>
              {aiBusy && !pf ? <p className="gr-muted">AI is working out a permanent fix…</p> : pf ? <>
                <p className="ny-big"><b>{pf.title}</b></p><p className="ny-big">{pf.detail}</p>
                {pf.gitChange && <code className="ny-cmd">{pf.gitChange}</code>}
                <div className="gr-muted">{ENGINE[ai.engine] || "AI"} · from the trend, the history and the evidence</div>
              </> : <p className="gr-muted">{ai?.error ? `AI did not answer: ${ai.error}` : "No permanent fix suggested."}</p>}
              <div className="kg-form" style={{ marginTop: 8 }}>{pf && <button className="vc-btn primary sm" onClick={adopt} title="Learn this fix: it watches the problem in Shadow, then a person can make it active">Adopt as automation</button>}<button className="vc-btn ghost sm" disabled={aiBusy} onClick={refreshAI}>{aiBusy ? "Analysing…" : "Ask AI again"}</button></div>
            </section>
            <section className="vc-card"><div className="ny-k">What depends on it <span>knowledge graph</span></div>
              {dep && !dep.error ? <>
                <div className="ins-chain">
                  {dep.internet && <span className="ins-node">internet</span>}
                  {(dep.routes || []).slice(0, 2).map((r) => <span key={r.name} className="ins-node w">{r.kind === "Route" ? "route" : r.kind.toLowerCase()} {r.name}</span>)}
                  {(dep.services || []).slice(0, 2).map((r) => <span key={r.name} className="ins-node">svc {r.name}</span>)}
                  <span className="ins-node bad">{dep.workload?.name}</span>
                  {(dep.storage || []).slice(0, 2).map((r) => <span key={r.name} className="ins-node">pvc {r.name}</span>)}
                </div>
                <div className="gr-muted" style={{ marginTop: 6 }}>
                  {dep.app ? `App ${dep.app.name}${dep.app.owner ? ` · owner ${dep.app.owner}` : ""}` : ""}
                  {dep.business?.length ? ` · business: ${dep.business.map((b) => `${b.name}${b.tier ? ` (Tier ${b.tier})` : ""}`).join(", ")}` : ""}
                  {dep.siblings?.length ? ` · same app: ${dep.siblings.slice(0, 4).join(", ")}` : ""}
                  {dep.models?.length ? ` · calls models: ${dep.models.join(", ")}` : ""}
                </div>
              </> : <p className="gr-muted">{dep?.error || "Not in the knowledge graph yet."}</p>}
            </section>
            <section className="vc-card"><div className="ny-k">What's next <span>prediction</span></div>
              {d.prediction ? <div className="ins-pred">{d.prediction.text}</div> : <p className="gr-muted">Not enough history or trend to predict.</p>}
              <div className="ins-ask">
                <b>Ask about this incident</b>
                <div className="ins-sugg">{["Why did it start now?", "Did a recent change cause this?", "What else is affected?"].map((t) => <button key={t} className="aio-link" onClick={() => { setQ(t); ask(t); }}>{t}</button>)}</div>
                <form onSubmit={(e) => { e.preventDefault(); ask(); }} className="kg-form"><input className="aq-in" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Answers use only this incident's evidence" aria-label="Question" /><button className="vc-btn sm" disabled={asking}>{asking ? "…" : "Ask"}</button></form>
                {ans && <div className="ins-ans">{ans.error ? <span className="ins-bad">{ans.error}</span> : <>{ans.answer}<div className="gr-muted">{ENGINE[ans.engine] || "AI"}{ans.checked ? ` · ${ans.verified} of ${ans.checked} facts checked against the evidence` : ""}</div></>}</div>}
              </div>
            </section>
          </div>
        </>}
      </div>
    </div>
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
