import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { fmtDuration } from "./IncidentStatus";

// Automation → Performance: how well the zero-touch system works on this
// cluster — root cause accuracy, automatic fixes, prevention, time to fix,
// trust earned per fix type, and how the agents worked on the last incident.

async function call(path) {
  const r = await fetch(path, { credentials: "same-origin", headers: { Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const min = (m) => (m == null ? "—" : fmtDuration(m * 60000));

/** Stacked weekly bars: how incidents ended (fixed automatically · by a person · on their own · still open). */
function Weeks({ weeks }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...weeks.map((w) => w.incidents));
  const parts = [["auto", "fixed automatically"], ["person", "fixed by a person"], ["self", "cleared on its own"], ["open", "still open"]];
  return (
    <div>
      <div className="pf-bars" role="img" aria-label="Incidents per week by how they ended">
        {weeks.map((w, i) => (
          <div key={w.from} className="pf-col" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <div className="pf-stack" style={{ height: `${(w.incidents / max) * 100}%` }}>
              {parts.map(([k]) => w[k] > 0 && <i key={k} className={"pf-" + k} style={{ flexGrow: w[k] }} />)}
            </div>
            <small>{new Date(w.from).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</small>
            {hover === i && <div className="pf-tip"><b>Week of {w.from}</b>{parts.map(([k, l]) => <div key={k}><i className={"pf-sw pf-" + k} />{l}: {w[k]}</div>)}</div>}
          </div>
        ))}
      </div>
      <div className="pf-leg">{parts.map(([k, l]) => <span key={k}><i className={"pf-sw pf-" + k} />{l}</span>)}</div>
    </div>
  );
}

export default function Performance({ cluster, onIncident }) {
  const [days, setDays] = useState(30);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { setD(null); call(clusterUrl(`/api/intelligence/performance?days=${days}`, cluster)).then(setD).catch((e) => setErr(e.message)); }, [cluster, days]);
  if (err) return <div className="intel-section"><div className="aio-err">{err}</div></div>;
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading the record…</div></div>;
  const k = d.kpis;
  const ttfDelta = k.ttfMin != null && k.ttfPrevMin != null ? k.ttfMin - k.ttfPrevMin : null;
  return (
    <div className="intel-section pf">
      <div className="cu-h">
        <div><div className="aq-title">Performance</div><div className="kg-note">How well the zero-touch system is working on this cluster.</div></div>
        <select className="ist-chip" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">{[7, 30, 90].map((x) => <option key={x} value={x}>Last {x} days</option>)}</select>
      </div>
      <div className="pf-kpis">
        <div className="pf-kpi"><b>{k.rcaPct != null ? `${k.rcaPct}%` : "—"}</b><span>root causes rated right{k.rcaRated ? ` (${k.rcaRight} of ${k.rcaRated})` : " · not rated yet"}</span></div>
        <div className="pf-kpi"><b>{k.autoFixed}</b><span>fixed automatically · {k.undone} undone</span></div>
        <div className="pf-kpi"><b>{k.prevented}</b><span>incidents prevented{k.predictionPct != null ? ` · predictions right ${k.predictionPct}%` : ""}</span></div>
        <div className="pf-kpi"><b>{min(k.ttfMin)}</b><span>median time to fix{ttfDelta != null ? <> · <em className={ttfDelta <= 0 ? "pf-good" : "pf-bad"}>{ttfDelta <= 0 ? "▼" : "▲"} {min(Math.abs(ttfDelta))}</em> vs previous {days} days</> : ""}</span></div>
      </div>
      <div className="pf-grid">
        <section className="vc-card"><div className="ny-k">Incidents per week <span>{k.incidents} in {days} days · {k.selfHealed} cleared on their own</span></div>
          {d.weeks.some((w) => w.incidents) ? <Weeks weeks={d.weeks} /> : <p className="gr-muted">No incidents in this period.</p>}
        </section>
        <section className="vc-card"><div className="ny-k">Trust by fix type <span>earned by verified fixes</span></div>
          <table className="kg-t2"><tbody>{d.trust.map((x) => (
            <tr key={x.id}><td>{x.label}</td><td><span className={"kg-tag " + (x.trust === "auto" ? "g" : x.trust === "suggest" ? "a" : "b")}>{x.trustLabel}</span></td>
              <td className="gr-muted">{x.total ? `${x.verified} of ${x.total} verified` : "not used yet"}{x.next && x.trust !== "auto" ? ` · ${Math.max(0, x.needed - x.streak)} more to earn "${x.next === "auto" ? "automatic" : "needs approval"}"` : ""}{x.rollbacks ? ` · ${x.rollbacks} rolled back` : ""}</td></tr>
          ))}</tbody></table>
        </section>
      </div>
      {d.chain && (
        <section className="vc-card" style={{ marginTop: 12 }}>
          <div className="ny-k">Agents working together · last incident <span>{d.chain.count} steps{d.chain.people ? ` · ${d.chain.people} person approval${d.chain.people === 1 ? "" : "s"}` : " · no person needed"}</span></div>
          <div className="pf-chain">{d.chain.steps.map((s, i) => <span key={s}>{i > 0 && <em aria-hidden="true">→</em>}<b>{s}</b></span>)}</div>
          <button className="aio-link" onClick={() => onIncident?.(d.chain.id)}>{d.chain.title}</button>
        </section>
      )}
    </div>
  );
}
