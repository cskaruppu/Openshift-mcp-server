import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

// AI Operations → Start fresh (per cluster): preview, choose, confirm; then a
// banner with Download archive / Undo, and a "Since … / Everything" switch.

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const ago = (iso) => { if (!iso) return "—"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const when = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const n = (x) => Number(x || 0).toLocaleString();
const clName = (c) => (!c || c === "local" ? "this cluster" : c);

export function FreshStartDialog({ cluster, onClose, onDone }) {
  const [pv, setPv] = useState(null);
  const [err, setErr] = useState(null);
  const [step, setStep] = useState(1);
  const [keepWaiting, setKeepWaiting] = useState(false);
  const [recheck, setRecheck] = useState(true);
  const [busy, setBusy] = useState(false);
  const csv = clusterUrl("/api/intelligence/fresh-start/archive.csv", cluster);
  useEffect(() => { call(clusterUrl("/api/intelligence/fresh-start", cluster)).then(setPv).catch((e) => setErr(e.message)); }, [cluster]);
  const go = async () => {
    setBusy(true);
    try {
      // The archive file first, then the reset.
      const a = document.createElement("a"); a.href = csv; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
      const out = await call(clusterUrl("/api/intelligence/fresh-start", cluster), { method: "POST", body: { recheck, keepWaiting } });
      const r = out.recheck;
      showToast(`Started fresh: ${n(out.counts.archivedSessions)} incidents and ${n(out.counts.archivedRecords)} records archived${r ? ` · ${r.present} still on the cluster (raised again on the next scan)` : ""}`, "ok");
      onDone?.(out);
    } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const c = pv?.counts;
  return (
    <div className="fsx-back" role="dialog" aria-modal="true" aria-label="Start fresh" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fsx-modal">
        <div className="fsx-h">
          <h3>Start fresh — AI Operations · {clName(cluster)}</h3>
          <p>Archive the incidents, approvals and fix history of {clName(cluster)} up to now, and count everything again from now. Nothing is deleted; the Audit trail is kept. Other clusters are not changed.</p>
        </div>
        <div className="fsx-b">
          <div className="fsx-steps">{["Preview", "Choose what to keep", "Confirm"].map((t, i) => <span key={t} className={step > i + 1 ? "done" : step === i + 1 ? "on" : ""}>{i + 1} · {t}{step > i + 1 ? " ✓" : ""}</span>)}</div>
          {err && <div className="aio-err">{err}</div>}
          {!pv && !err && <div className="aio-muted">Reading what would change…</div>}
          {pv && pv.servicenow?.changed && (
            <div className="fsx-alert"><b>ServiceNow instance changed.</b> {pv.servicenow.previous?.length ? <>Tickets were raised in <code>{pv.servicenow.previous.join(", ")}</code>; </> : <>Older tickets don't record their instance; </>}the hub now uses <code>{pv.servicenow.current || "—"}</code>. Tickets from the previous instance are marked <b>previous instance</b> and never updated again.</div>
          )}
          {pv && step === 1 && (<>
            <div className="vgf-label">Will be archived <span className="gr-muted">· up to {when(pv.at)}</span></div>
            <div className="fsx-cnt">
              <div><b>{n(c.sessions)}</b><span>incidents ({n(c.open)} not closed)</span></div>
              <div><b>{n(c.waiting)}</b><span>fixes waiting for approval</span></div>
              <div><b>{n(c.records)}</b><span>open register records</span></div>
              <div><b>{n(c.ticketsOtherInstance)}</b><span>tickets from a previous ServiceNow</span></div>
            </div>
            {pv.oldest?.length > 0 && <table className="kg-t2"><thead><tr><th>Oldest</th><th>Opened</th><th>Ticket</th></tr></thead><tbody>
              {pv.oldest.map((s) => <tr key={s.id}><td>{s.title}</td><td>{ago(s.detectedAt)}</td><td>{s.incidentNumber ? <><code>{s.incidentNumber}</code> {(s.previousInstance || !s.snowInstance || s.snowInstance !== pv.servicenow?.current) && <span className="kg-tag b">previous instance</span>}</> : "—"}</td></tr>)}
            </tbody></table>}
            <a className="aio-link" href={csv} download>Download the full list (CSV)</a>
            {pv.last && <p className="gr-muted">Last fresh start: {when(pv.last.at)} by {pv.last.by}.</p>}
          </>)}
          {pv && step === 2 && (<>
            <div className="vgf-label">Kept as they are</div>
            <ul className="fsx-keep"><li>Knowledge base and playbooks (learned fixes)</li><li>Auto-remediation policy, versions and trust history</li><li>Automation rules and thresholds</li><li>The Audit trail and ServiceNow itself</li></ul>
            <label className="fsx-opt"><input type="checkbox" checked={keepWaiting} onChange={(e) => setKeepWaiting(e.target.checked)} /> Keep the {n(c.waiting)} fixes waiting for approval</label>
            <div className="vgf-label" style={{ marginTop: 10 }}>Open incidents</div>
            <label className="fsx-opt"><input type="radio" name="fsx-r" checked={recheck} onChange={() => setRecheck(true)} /> Check each one on the cluster first; the next scan raises a new incident (and a ticket in the current ServiceNow) only if the problem still exists</label>
            <label className="fsx-opt"><input type="radio" name="fsx-r" checked={!recheck} onChange={() => setRecheck(false)} /> Archive them without checking</label>
          </>)}
          {pv && step === 3 && (
            <div className="fsx-confirm">
              <p><b>{n(c.sessions - (keepWaiting ? c.waiting : 0))}</b> incidents and <b>{n(c.records)}</b> register records of <b>{clName(cluster)}</b> will be archived{recheck ? ", after each open one is checked on the cluster" : ""}.</p>
              <p>Figures (signals, MTTR, auto-fixed, RCA accuracy) count again from now. The archive file is downloaded first, the change is recorded in Audit, and it can be undone for 7 days.</p>
            </div>
          )}
        </div>
        <div className="fsx-f">
          <span className="gr-muted">Admins only · recorded in Audit · undo for 7 days</span>
          <div className="kg-form">
            <button className="vc-btn ghost sm" onClick={step === 1 ? onClose : () => setStep(step - 1)} disabled={busy}>{step === 1 ? "Cancel" : "Back"}</button>
            {step < 3 ? <button className="vc-btn primary sm" disabled={!pv || !pv.canManage} title={pv && !pv.canManage ? "Needs the Admin role" : ""} onClick={() => setStep(step + 1)}>Continue</button>
              : <button className="vc-btn danger sm" disabled={busy} onClick={go}>{busy ? (recheck ? "Checking the cluster…" : "Archiving…") : "Start fresh"}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Banner after a fresh start, with the Since / Everything switch. */
export function FreshBanner({ fresh, cluster, view, onView, onUndone, canAdmin }) {
  const [busy, setBusy] = useState(false);
  if (!fresh) return null;
  const undo = async () => {
    if (!window.confirm(`Undo the fresh start of ${when(fresh.at)}?\n\nThe archived incidents and records come back as they were.`)) return;
    setBusy(true);
    try { const r = await call(clusterUrl("/api/intelligence/fresh-start/undo", cluster), { method: "POST", body: {} }); showToast(`Restored ${n(r.sessions)} incidents and ${n(r.records)} records`, "ok"); onUndone?.(); }
    catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const r = fresh.recheck;
  return (
    <div className="fsx-banner" role="status">
      <span><b>Started fresh on {when(fresh.at)} by {fresh.by}.</b> {n(fresh.counts?.archivedSessions)} incidents and {n(fresh.counts?.archivedRecords)} records archived{r ? ` · ${r.present} still on the cluster, ${r.gone + r.cleared} gone` : ""}{fresh.snowInstance ? <> · tickets go to <code>{fresh.snowInstance}</code></> : ""}.</span>
      <span className="fsx-sp" />
      <span className="fsx-seg" role="tablist" aria-label="Show">
        <button role="tab" aria-selected={view !== "archive"} className={view !== "archive" ? "on" : ""} onClick={() => onView("since")}>Since {when(fresh.at)}</button>
        <button role="tab" aria-selected={view === "archive"} className={view === "archive" ? "on" : ""} onClick={() => onView("archive")}>Everything (archive)</button>
      </span>
      <a className="aio-link" href={clusterUrl("/api/intelligence/fresh-start/archive.csv?which=archived", cluster)} download>Download archive</a>
      {canAdmin && fresh.canUndo && <button className="aio-link" disabled={busy} onClick={undo}>Undo (7 days)</button>}
    </div>
  );
}

/** The archived incidents of the cluster (read-only). */
export function ArchiveList({ cluster }) {
  const [d, setD] = useState(null);
  useEffect(() => { call(clusterUrl("/api/intelligence/incident-sessions?archived=1", cluster)).then(setD).catch(() => setD({ sessions: [] })); }, [cluster]);
  if (!d) return <div className="vgf-empty">Reading the archive…</div>;
  return (
    <div className="vc-card">
      <div className="vgf-label">Archive · {clName(cluster)} · {n(d.sessions.length)} incidents</div>
      {d.sessions.length ? <table className="kg-t2"><thead><tr><th>Incident</th><th>State when archived</th><th>Ticket</th><th>Opened</th><th>Archived</th><th>Check on the cluster</th></tr></thead><tbody>
        {d.sessions.map((s) => <tr key={s.id}>
          <td><b>{s.title}</b><div className="gr-muted">{s.namespace}/{s.target}</div></td>
          <td>{s.state}</td>
          <td>{s.incidentNumber ? <><code>{s.incidentNumber}</code>{s.previousInstance && <span className="kg-tag b" style={{ marginLeft: 4 }}>previous instance</span>}</> : "—"}</td>
          <td className="gr-muted">{ago(s.detectedAt)}</td>
          <td className="gr-muted">{ago(s.archived?.at)}<div>{s.archived?.reason}</div></td>
          <td>{s.archived?.check ? <span className={"kg-tag " + (s.archived.check.verdict === "present" ? "a" : s.archived.check.verdict === "unknown" ? "b" : "g")}>{s.archived.check.verdict === "present" ? "still there" : s.archived.check.verdict}</span> : <span className="gr-muted">—</span>}<div className="gr-muted">{s.archived?.check?.detail}</div></td>
        </tr>)}
      </tbody></table> : <p className="kg-note">Nothing archived for {clName(cluster)}.</p>}
    </div>
  );
}
