import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

// End to end, after the fix:
//  - FixingCards: incidents being fixed now, with the verification check count
//  - ResolvedList: Needs you → "✓ Resolved in the last 24 h" (Final RCA, Undo)
//  - AllIncidents: Incidents → All incidents, with status / severity / date filters
//  - StatusTimeline: the incident's steps at the top of Insights

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1) return "< 1 m";
  if (m < 60) return `${m} m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} m` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
const clock = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const cleanTitle = (t = "") => String(t).replace(/\s*\(\+\d+ related signals?\)\s*$/, "");
const sevTag = (s) => "kg-tag " + (s === "SEV-1" ? "r" : s === "SEV-2" ? "a" : "b");
const rcaHref = (id, cluster) => clusterUrl(`/api/intelligence/incident-sessions/${id}/rca?stage=after`, cluster);

async function undoFix(r, cluster) {
  if (!r.changeId) return false;
  if (!window.confirm(`Undo the fix on ${r.target || r.title}?\n\n${r.fix || ""}\n\nThe change is reverted and the incident re-opened for a person.`)) return false;
  try {
    await call(clusterUrl(`/api/intelligence/changes/${r.changeId}/revert`, cluster), { method: "POST", body: { actor: "operator", useNativeUndo: /rollout undo/.test(r.fix || "") } });
    showToast("Fix undone — the incident is open again", "ok");
    return true;
  } catch (e) { showToast(e.message, "err"); return false; }
}

/** Needs you: incidents being fixed right now. */
export function FixingCards({ fixing = [], onInsights }) {
  if (!fixing.length) return null;
  return fixing.map((s) => {
    const v = s.verifyProgress;
    const label = s.state === "verifying" ? (v ? `fixing · verifying ${v.attempt} of ${v.of}` : "fixing · verifying") : s.state === "remediating" ? "fixing · applying" : "fixing · starting";
    return (
      <div key={s.id} className="ist-fix">
        <span className="ist-st fixing">{label}</span>
        <b>{cleanTitle(s.title)}</b>
        <span className="gr-muted">{[s.autoApproved ? "approved by auto-remediation policy" : s.approvedBy ? `approved by ${s.approvedBy}` : null, s.approvedAt ? clock(s.approvedAt) : null, s.remediation?.description || s.remediation?.command].filter(Boolean).join(" · ")}</span>
        <span className="ny-sp" />
        <span className="gr-muted">{v ? `usually verified in ~${Math.max(1, Math.round((v.of * 10) / 60))} min` : ""}</span>
        <button className="vc-btn ghost sm" onClick={() => onInsights?.(s.id)}>Status</button>
      </div>
    );
  });
}

/** Needs you → ✓ Resolved in the last 24 h. */
export function ResolvedList({ cluster, refreshKey, onInsights, canWrite = true }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = () => call(clusterUrl("/api/intelligence/incidents/resolved?hours=24", cluster)).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, [cluster, refreshKey]);
  if (!d || !d.rows.length) return null;
  const parts = [d.byApproval && `${d.byApproval} by approval`, d.automatic && `${d.automatic} automatically`, d.selfHealed && `${d.selfHealed} cleared on their own`].filter(Boolean);
  return (
    <section className="ist-res" aria-label="Resolved in the last 24 hours">
      <div className="ist-res-h">✓ Resolved in the last 24 h · {d.rows.length}<span className="ny-sp" /><span className="ist-res-s">{parts.join(" · ")}{d.medianMs != null ? ` · median time to fix ${fmtDuration(d.medianMs)}` : ""}</span></div>
      {d.rows.map((r) => (
        <div key={r.id} className="ist-res-r">
          <span className={"ist-ck " + (r.how || "")} aria-hidden="true">✓</span>
          <span><b>{cleanTitle(r.title)}</b><div className="gr-muted">{r.how === "self" ? "cleared on its own" : "fixed"} {clock(r.resolvedAt)}{r.summary ? ` · ${r.summary}` : ""}</div></span>
          <span>{r.how === "self" ? "no fix needed" : r.how === "auto" ? "auto-remediation policy" : `approved by ${r.fixedBy}`} · {fmtDuration(r.timeToFixMs)}</span>
          <span>{r.incidentNumber && <span className="kg-tag g">{r.incidentNumber} {r.ticketState === "Resolved" ? "resolved" : "updated"}</span>}</span>
          <span className="ist-act">
            <a className="vc-btn sm" href={rcaHref(r.id, cluster)} target="_blank" rel="noreferrer">Final RCA</a>
            {r.undo && canWrite && <button className="vc-btn sm" disabled={busy === r.id} onClick={async () => { setBusy(r.id); if (await undoFix(r, cluster)) load(); setBusy(null); }}>{busy === r.id ? "…" : "Undo"}</button>}
            <button className="vc-btn ghost sm" onClick={() => onInsights?.(r.id)}>Insights</button>
          </span>
        </div>
      ))}
    </section>
  );
}

const FILTERS = [["all", "All"], ["open", "Open"], ["fixing", "Fixing"], ["resolved", "Resolved"], ["auto", "Auto-fixed"], ["escalated", "Escalated"], ["archived", "Archived"]];
const RANGES = [[1, "Last 24 h"], [7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"]];

/** Incidents → All incidents. */
export function AllIncidents({ cluster, onInsights, canWrite = true }) {
  const [status, setStatus] = useState("all");
  const [sev, setSev] = useState([]);
  const [days, setDays] = useState(7);
  const [q, setQ] = useState("");
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const qs = () => { const p = new URLSearchParams(); if (status !== "all") p.set("status", status); if (sev.length) p.set("severity", sev.join(",")); if (days) p.set("days", String(days)); if (q.trim()) p.set("q", q.trim()); return p.toString(); };
  const load = () => call(clusterUrl(`/api/intelligence/incidents?${qs()}`, cluster)).then((j) => { setD(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [cluster, status, sev.join(","), days, q]);
  useEffect(() => { const t = setInterval(load, 30_000); return () => clearInterval(t); }, [cluster, status, sev.join(","), days, q]);
  const toggleSev = (s) => setSev((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]));
  const c = d?.counts || {};
  return (
    <div className="intel-section ist-all">
      <div className="ist-all-h">
        <div><div className="aq-title">All incidents · {cluster === "local" ? "this cluster" : cluster}</div>
          <div className="kg-note">Every incident on this cluster and where it stands. Closed incidents stay here {d?.keepClosedDays ?? 7} days, then move to Archived (kept {d?.archiveDays ?? 90} days). The Audit trail and ServiceNow keep them permanently.</div></div>
        <span className="ny-sp" />
        <a className="vc-btn sm" href={clusterUrl(`/api/intelligence/incidents?${qs()}&format=csv`, cluster)}>Export CSV</a>
      </div>
      <div className="ist-flt" role="toolbar" aria-label="Filters">
        {FILTERS.map(([k, l]) => <button key={k} className={"ist-chip" + (status === k ? " on" : "")} aria-pressed={status === k} onClick={() => setStatus(k)}>{l} {c[k] ?? ""}</button>)}
        <span className="ist-gap" />
        {["SEV-1", "SEV-2", "SEV-3"].map((s) => <button key={s} className={"ist-chip" + (sev.includes(s) ? " on" : "")} aria-pressed={sev.includes(s)} onClick={() => toggleSev(s)}>{s}</button>)}
        <select className="ist-chip" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Date range">{RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <input className="ist-q" placeholder="Search incident, workload, ticket…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      </div>
      {err && <div className="aio-err">{err}</div>}
      {!d && !err && <div className="vgf-empty">Reading incidents…</div>}
      {d && !d.rows.length && <div className="vgf-empty">No incidents match these filters.</div>}
      {d && d.rows.length > 0 && (
        <div className="ist-tw"><table className="kg-t2 ist-t">
          <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>ServiceNow</th><th>Opened</th><th>Time to fix</th><th>Fixed by</th><th /></tr></thead>
          <tbody>{d.rows.map((r) => (
            <tr key={r.id}>
              <td><b>{cleanTitle(r.title)}</b>{r.summary && <div className="gr-muted ist-sum">{r.namespace ? `${r.namespace} · ` : ""}{r.summary}</div>}</td>
              <td>{r.severity && <span className={sevTag(r.severity)}>{r.severity}</span>}</td>
              <td><span className={"ist-st " + r.status}>{r.statusLabel}</span></td>
              <td>{r.incidentNumber ? <>{r.incidentNumber}{r.ticketState && <span className="gr-muted"> · {r.ticketState}</span>}</> : "—"}</td>
              <td>{clock(r.openedAt)}</td>
              <td>{fmtDuration(r.timeToFixMs)}</td>
              <td>{r.fixedBy || "—"}</td>
              <td className="ist-act">
                {r.resolvedAt && <a className="vc-btn sm" href={rcaHref(r.id, cluster)} target="_blank" rel="noreferrer">Final RCA</a>}
                <button className="vc-btn ghost sm" onClick={() => onInsights?.(r.id)}>{r.archived ? "View" : "Insights"}</button>
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

/** Insights: where the incident is now. Re-reads every 10 s while it is moving. */
export function StatusTimeline({ id, cluster }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    let stop = false, timer = null;
    const load = () => call(clusterUrl(`/api/intelligence/incident-sessions/${id}/lifecycle`, cluster)).then((j) => {
      if (stop) return; setD(j);
      if (j.status.group === "fixing" || j.status.group === "open") timer = setTimeout(load, j.status.group === "fixing" ? 5_000 : 30_000);
    }).catch(() => {});
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, cluster]);
  if (!d) return null;
  const g = d.status.group;
  return (
    <section className="vc-card ist-tl-wrap" aria-label="Incident status">
      <div className="ist-tl-h"><span className={"ist-st " + g}>{d.status.label}</span></div>
      <ol className="ist-tl">
        {d.steps.map((x, i) => (
          <li key={x.key} className={`${x.state}${x.bad ? " bad" : ""}`}>
            <span className="ist-d" aria-hidden="true">{x.state === "done" ? "✓" : x.bad ? "!" : i + 1}</span>
            <b>{x.label}</b>
            <small>{[x.at && x.state !== "todo" ? clock(x.at) : null, x.detail].filter(Boolean).join(" · ") || " "}</small>
          </li>
        ))}
      </ol>
      <div className="gr-muted ist-tl-f">
        {[d.waitMs != null && `waited for approval ${fmtDuration(d.waitMs)}`, d.timeToFixMs != null ? `time to fix ${fmtDuration(d.timeToFixMs)}` : d.elapsedMs != null && `open for ${fmtDuration(d.elapsedMs)}`, "each step is in the Audit trail and on the ServiceNow ticket"].filter(Boolean).join(" · ")}
      </div>
    </section>
  );
}
