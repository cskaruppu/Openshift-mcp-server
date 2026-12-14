import { useEffect, useState, useCallback } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

/*
 * Upgrade impact assessment in AI Chat: the card in the conversation, the full
 * report in a side panel, and the saved list in the chat sidebar. Everything is
 * loaded by assessment ID from the server, so it stays current (change approval)
 * and survives refreshes, restarts and new logins.
 */

const VERDICT = {
  blocked: { label: "Blocked", tone: "bad" },
  fix_first: { label: "Fix first", tone: "bad" },
  ready_with_impact: { label: "Ready, with impact", tone: "warn" },
  ready: { label: "Ready", tone: "ok" },
};
const CHANGE = { pending: "Awaiting approval", approved: "Approved", rejected: "Rejected", closed: "Closed", local: "Saved locally" };
const fmtMin = (m) => (m == null ? "—" : `${Math.floor(m / 60) ? `${Math.floor(m / 60)} h ` : ""}${m % 60} min`);
const when = (iso) => { try { return new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); } catch { return iso || ""; } };
const IconStar = ({ on }) => <svg width="13" height="13" viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"><polygon points="12 2 15.1 8.6 22 9.3 16.8 14 18.2 21 12 17.3 5.8 21 7.2 14 2 9.3 8.9 8.6 12 2"/></svg>;
const IconLock = ({ open }) => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="11" width="16" height="10" rx="2"/>{open ? <path d="M8 11V7a4 4 0 0 1 7.5-2"/> : <path d="M8 11V7a4 4 0 0 1 8 0v4"/>}</svg>;
const IconX = () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>;
const lockText = (l) => (l ? (l.by === "system" ? l.reason || "Locked: change raised" : `Locked by ${l.by}${l.reason ? `: ${l.reason}` : ""}`) : "");

export const openAssessment = (id) => window.dispatchEvent(new CustomEvent("upa:open", { detail: { id } }));
const changed = () => window.dispatchEvent(new CustomEvent("upa:changed"));

async function call(path, cluster, method = "GET", body) {
  const r = await fetch(clusterUrl(path, cluster), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** Live assessment record; refreshes every minute while its change awaits approval. */
function useAssessment(id, cluster) {
  const [rec, setRec] = useState(null);
  const [err, setErr] = useState(null);
  const load = useCallback(() => (id ? call(`/api/upgrade/assessments/${id}`, cluster).then((d) => { setRec(d); setErr(null); return d; }).catch((e) => setErr(e.message)) : null), [id, cluster]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener("upa:changed", on);
    const waiting = rec?.change && ["pending", "approved"].includes(rec.change.status);
    const t = waiting ? setInterval(load, 60_000) : null;
    return () => { window.removeEventListener("upa:changed", on); if (t) clearInterval(t); };
  }, [load, rec?.change?.status]);
  return { rec, err, setRec, reload: load };
}

function useActions(rec, cluster, setRec) {
  const [busy, setBusy] = useState(null);
  const raise = async (acceptRisk = null) => {
    setBusy("change");
    try {
      const d = await call(`/api/upgrade/assessments/${rec.id}/change`, cluster, "POST", acceptRisk ? { acceptRisk } : {});
      setRec(d); changed();
      showToast(`Change ${d.change?.number || ""} raised${d.change?.riskAccepted ? " (risk accepted)" : ""} with the impact attached`, d.change?.riskAccepted ? "warn" : "ok");
      return true;
    } catch (e) { showToast(e.message, "error"); return false; } finally { setBusy(null); }
  };
  const rerun = async () => {
    setBusy("rerun");
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/rerun`, cluster, "POST", {}); changed(); openAssessment(d.id); showToast(`Re-assessed: ${d.id}`, "ok"); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const copyLink = () => {
    const u = new URL(clusterUrl(`/api/upgrade/assessments/${rec.id}/report.html`, cluster), window.location.href).toString();
    navigator.clipboard.writeText(u).then(() => showToast("Report link copied (read-only; needs a console login)", "ok")).catch(() => showToast(u, "info"));
  };
  const remove = async (onDone) => {
    if (!window.confirm(`Remove ${rec.id}? This cannot be undone.`)) return;
    setBusy("remove");
    try { await call(`/api/upgrade/assessments/${rec.id}`, cluster, "DELETE"); changed(); showToast(`${rec.id} removed`, "ok"); onDone?.(); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const star = async () => {
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/star`, cluster, "POST", { on: !rec.starred }); setRec({ ...rec, starred: d.starred }); changed(); }
    catch (e) { showToast(e.message, "error"); }
  };
  const lock = async () => {
    const on = !rec.locked;
    const reason = on ? (window.prompt(`Lock ${rec.id} so it cannot be removed. Reason (optional):`, "") ?? null) : "";
    if (on && reason === null) return;
    setBusy("lock");
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/lock`, cluster, "POST", { on, reason }); setRec({ ...d, starred: rec.starred }); changed(); showToast(`${rec.id} ${on ? "locked" : "unlocked"}`, "ok"); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  return { busy, raise, rerun, copyLink, remove, star, lock };
}

function ChangePill({ change }) {
  if (!change) return null;
  return <><span className={`upa-pill ${change.status === "approved" || change.status === "closed" ? "ok" : change.status === "rejected" ? "bad" : "info"}`}>{change.number} · {CHANGE[change.status] || change.state}</span>{change.riskAccepted && <span className="upa-pill bad" title={`Accepted by ${change.riskAccepted.by}: ${change.riskAccepted.reason}`}>Risk accepted</span>}</>;
}

function Tiles({ rec }) {
  const vm = rec.vm || {}, apps = rec.apps || {}, ops = rec.operators || {}, pf = rec.platform || {};
  return (
    <div className="upa-tiles">
      <div className={`upa-tile ${pf.fail || ops.blockers?.length ? "bad" : "ok"}`}><div className="t">Platform &amp; operators</div><div className="v">{pf.pass ?? 0} / {pf.total ?? 0}</div><div className="s">{ops.blockers?.length ? `${ops.blockers.length} operator blocker${ops.blockers.length > 1 ? "s" : ""}` : ops.updateFirst?.length ? `${ops.updateFirst.length} operator${ops.updateFirst.length > 1 ? "s" : ""} update first` : "checks passed"}</div></div>
      <div className="upa-tile ok"><div className="t">VMs live-migrate</div><div className="v">{vm.installed ? `${vm.migrate} of ${vm.total}` : "—"}</div><div className="s">{vm.installed ? "no downtime" : "Virtualization not installed"}</div></div>
      <div className={`upa-tile ${vm.blocks?.length ? "bad" : vm.restart?.length ? "warn" : "ok"}`}><div className="t">VMs restart{vm.blocks?.length ? " / block" : ""}</div><div className="v">{(vm.restart?.length || 0) + (vm.blocks?.length || 0)}</div><div className="s">{[...new Set([...(vm.blocks || []), ...(vm.restart || [])].map((v) => v.label))].slice(0, 3).join(" · ") || "none"}</div></div>
      <div className={`upa-tile ${apps.blocks?.length ? "bad" : apps.outages?.length ? "warn" : "ok"}`}><div className="t">Apps affected</div><div className="v">{(apps.outages?.length || 0) + (apps.blocks?.length || 0)}</div><div className="s">{apps.blocks?.length ? `${apps.blocks.length} block the drain` : apps.outages?.length ? "short outage while nodes drain" : "none"}</div></div>
    </div>
  );
}

function Verdict({ rec, compact }) {
  const v = VERDICT[rec.verdict] || VERDICT.ready;
  return (
    <div className={`upa-verdict ${v.tone}`}>
      <div className="upa-score">{rec.score}</div>
      <div><b>{rec.headline}</b>{!compact && <p>{rec.impactLine}</p>}</div>
    </div>
  );
}

/** Raise the change although the pre-check failed: list the blockers, ask for a reason and an acknowledgement. */
function RiskAccept({ rec, act, onCancel }) {
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const ok = reason.trim().length >= 15 && ack;
  return (
    <div className="upa-risk">
      <div className="upa-k">Raise the change anyway: accept the risk</div>
      <div className="upa-muted">The pre-check found {rec.blockers?.length || 0} blocker{rec.blockers?.length === 1 ? "" : "s"}. The change goes to the board as <b>high risk</b>, marked <b>RISK ACCEPTED</b>, with your name, your reason and these blockers. It is recorded in the audit trail.</div>
      <ul className="upa-ol" style={{ margin: "6px 0" }}>{(rec.blockers || []).slice(0, 6).map((b, i) => <li key={i}>{b}</li>)}</ul>
      <textarea className="upa-input" rows={3} placeholder="Why go ahead? e.g. vendor confirmed support for 4.17 in writing; security fix needed before Friday" value={reason} onChange={(e) => setReason(e.target.value)} />
      <label className="upa-check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand the upgrade may fail or be refused by OpenShift, and I accept the risk for this change.</label>
      <div style={{ display: "flex", gap: 7, marginTop: 8 }}>
        <button className="upa-btn danger" disabled={!ok || act.busy === "change"} onClick={async () => { if (await act.raise({ reason: reason.trim(), acknowledged: true })) onCancel(); }}>{act.busy === "change" ? "Raising…" : "Accept risk and raise change"}</button>
        <button className="upa-btn" onClick={onCancel}>Cancel</button>
        {!ok && <span className="upa-muted" style={{ alignSelf: "center" }}>Reason of at least 15 characters and the acknowledgement are required.</span>}
      </div>
    </div>
  );
}

/** The card in the conversation. */
export function AssessmentCard({ data, cluster, onQuery }) {
  const { rec, err, setRec } = useAssessment(data?.id, cluster);
  const act = useActions(rec || {}, cluster, setRec);
  const [accepting, setAccepting] = useState(false);
  if (err && !rec) return <div className="upa-card"><div className="upa-card-h"><span className="ttl">Upgrade assessment {data?.id}</span></div><div className="upa-muted" style={{ padding: 14 }}>Could not load: {err}</div></div>;
  if (!rec) return <div className="upa-card"><div className="upa-muted" style={{ padding: 14 }}>Loading assessment {data?.id}…</div></div>;
  const superseded = rec.status === "superseded";
  return (
    <div className={`upa-card${superseded ? " old" : ""}`}>
      <div className="upa-card-h">
        <span className="ttl">{rec.auto === "before-window" ? "Re-assessed before the window" : rec.auto === "new-version" ? "New version assessed" : "Upgrade assessment"} · {rec.cluster} {rec.fromVersion} → {rec.targetVersion}</span>
        <span className="upa-pill">{rec.upgradeType}</span>
        <ChangePill change={rec.change} />
        {rec.locked && <span className="upa-pill" title={lockText(rec.locked)}><IconLock /> Locked</span>}
        <button className={`upa-icon${rec.starred ? " on" : ""}`} title={rec.starred ? "Unstar" : "Star"} onClick={act.star}><IconStar on={rec.starred} /></button>
        <span className="upa-id">{rec.id} · {when(rec.at)}{rec.supersedes ? ` · supersedes ${rec.supersedes.replace(/^UPG-\d{4}-/, "")}` : ""}</span>
      </div>
      {superseded && <div className="upa-old">Superseded by {rec.supersededBy}. <button className="upa-link" onClick={() => openAssessment(rec.supersededBy)}>Open the latest</button></div>}
      <Verdict rec={rec} />
      {rec.changes?.length > 0 && (
        <div className="upa-body">
          <div className="upa-k">What changed since {rec.supersedes}</div>
          <table className="upa-table"><thead><tr><th>Item</th><th>Before</th><th>Now</th><th>Action</th></tr></thead>
            <tbody>{rec.changes.slice(0, 6).map((c, i) => <tr key={i}><td>{c.item}</td><td>{c.before}</td><td className={c.kind === "fixed" ? "ok" : c.kind === "new" ? "warn" : ""}>{c.now}</td><td>{c.action}</td></tr>)}</tbody></table>
        </div>
      )}
      <Tiles rec={rec} />
      {rec.doFirst?.length > 0 && <div className="upa-todo"><b>Do first:</b> {rec.doFirst.slice(0, 3).join(" · ")}{rec.doFirst.length > 3 ? ` · +${rec.doFirst.length - 3} more` : ""} · window needed: <b>{fmtMin(rec.window?.totalMin)}</b> <span className="upa-muted">(estimate)</span></div>}
      <div className="upa-foot">
        <button className="upa-btn p" onClick={() => openAssessment(rec.id)}>Open full report</button>
        {!superseded && !rec.change && rec.verdict !== "blocked" && <button className="upa-btn" disabled={act.busy === "change"} onClick={() => act.raise()}>{act.busy === "change" ? "Raising…" : "Raise change with impact"}</button>}
        {!superseded && !rec.change && rec.verdict === "blocked" && <button className="upa-btn warn" onClick={() => setAccepting((x) => !x)}>Raise change anyway…</button>}
        {!superseded && <button className="upa-btn" disabled={act.busy === "rerun"} onClick={act.rerun}>{act.busy === "rerun" ? "Re-running…" : "Re-run"}</button>}
        <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/report.html`, cluster)} target="_blank" rel="noopener noreferrer">Download PDF</a>
        <span className="upa-meta">computed checks · AI wrote the summary only</span>
      </div>
      {accepting && !rec.change && <RiskAccept rec={rec} act={act} onCancel={() => setAccepting(false)} />}
      {!superseded && onQuery && (
        <div className="upa-next">
          {[...(rec.vm?.restart || []), ...(rec.vm?.blocks || [])].slice(0, 1).map((v) => <button key={v.name} onClick={() => { openAssessment(rec.id); onQuery(`why will ${v.name} restart?`); }}>Why will {v.name} restart?</button>)}
          {(rec.apps?.outages || []).slice(0, 1).map((a) => <button key={a.name} onClick={() => { openAssessment(rec.id); onQuery(`what happens to ${a.name} during the upgrade?`); }}>What happens to {a.name}?</button>)}
          {rec.change && <button onClick={() => onQuery(`check ${rec.change.number}`)}>Check {rec.change.number}</button>}
        </div>
      )}
    </div>
  );
}

/** The full report beside the chat. */
export function AssessmentPanel({ id, cluster, onClose }) {
  const { rec, err, setRec } = useAssessment(id, cluster);
  const act = useActions(rec || {}, cluster, setRec);
  const [tab, setTab] = useState("summary");
  const [all, setAll] = useState(false);
  const [accepting, setAccepting] = useState(false);
  useEffect(() => { setTab("summary"); setAll(false); }, [id]);
  const v = rec ? (VERDICT[rec.verdict] || VERDICT.ready) : null;
  return (
    <aside className="upa-panel" aria-label="Upgrade assessment">
      <div className="upa-ph">
        <div className="row"><b>Upgrade assessment</b>{v && <span className={`upa-pill ${v.tone}`}>{v.label}</span>}{rec?.status === "superseded" && <span className="upa-pill">superseded</span>}<button className="upa-x" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="m">{id}{rec ? ` · ${rec.cluster} ${rec.fromVersion} → ${rec.targetVersion} · ${when(rec.at)}` : ""}</div>
      </div>
      <div className="upa-tabs">{[["summary", "Summary"], ["vms", "VMs"], ["apps", "Apps"], ["operators", "Operators"], ["change", "Change"]].map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      <div className="upa-pb">
        {!rec && <div className="upa-muted">{err ? `Could not load: ${err}` : "Loading…"}</div>}
        {rec && tab === "summary" && (<>
          <Verdict rec={rec} />
          <Tiles rec={rec} />
          <div className="upa-box"><div className="upa-k">Do first</div>{rec.doFirst?.length ? <ol className="upa-ol">{rec.doFirst.map((d, i) => <li key={i}>{d}</li>)}</ol> : <div className="upa-muted">Nothing — no prerequisites found.</div>}</div>
          <div className="upa-box"><div className="upa-k">Window needed (estimate)</div>
            <table className="upa-table"><tbody>
              <tr><td>Control plane</td><td>no application outage</td><td>~{rec.window?.controlPlaneMin} min</td></tr>
              <tr><td>Worker roll ({rec.window?.workers} nodes, one at a time)</td><td>{(rec.vm?.restart?.length || 0)} VM restart(s) · {(rec.apps?.outages?.length || 0)} app outage(s)</td><td>~{rec.window?.workerRollMin} min</td></tr>
              <tr><td><b>Total</b></td><td>incl. {rec.window?.contingencyMin} min contingency</td><td><b>{fmtMin(rec.window?.totalMin)}</b></td></tr>
            </tbody></table>
          </div>
          <div className="upa-muted">Platform checks: {rec.platform?.pass} pass · {rec.platform?.warning} warning · {rec.platform?.fail} fail{rec.platform?.error ? ` · preflight: ${rec.platform.error}` : ""}</div>
        </>)}
        {rec && tab === "vms" && (!rec.vm?.installed ? <div className="upa-muted">OpenShift Virtualization is not installed on this cluster.</div> : (<>
          <div className="upa-box"><div className="upa-k">{rec.vm.total} running VMs</div>
            <div className="upa-bar"><i className="ok" style={{ width: `${rec.vm.total ? (rec.vm.migrate / rec.vm.total) * 100 : 0}%` }} /><i className="warn" style={{ width: `${rec.vm.total ? (rec.vm.restart.length / rec.vm.total) * 100 : 0}%` }} /><i className="bad" style={{ width: `${rec.vm.total ? (rec.vm.blocks.length / rec.vm.total) * 100 : 0}%` }} /></div>
            <div className="upa-muted" style={{ marginTop: 5 }}>{rec.vm.migrate} live-migrate · {rec.vm.restart.length} restart · {rec.vm.blocks.length} block the drain{rec.vm.room ? ` · room to move: ${rec.vm.room.enough ? "enough" : `NOT enough (${rec.vm.room.needGi} GiB needed off ${rec.vm.room.worstNode}, ${rec.vm.room.freeGi} GiB free)`}` : ""} · {rec.vm.stuck?.length || 0} stuck migration(s)</div>
          </div>
          {rec.vm.operator && <div className="upa-box"><div className="upa-k">OpenShift Virtualization</div><span className={rec.vm.operator.updateFirst ? "upa-st warn" : "upa-st ok"}>{rec.vm.operator.updateFirst ? "Update first" : "Compatible"}</span> <span className="upa-muted">{rec.vm.operator.version || ""}{rec.vm.operator.upgradeable === false ? ` · Upgradeable = False${rec.vm.operator.upgradeableMessage ? `: ${rec.vm.operator.upgradeableMessage}` : ""}` : ""} · migration limits {rec.vm.limits?.perNode} per node, {rec.vm.limits?.perCluster} per cluster</span></div>}
          <div className="upa-k" style={{ marginTop: 10 }}>{all ? "All VMs" : "VMs that will restart or block the drain"}</div>
          <table className="upa-table"><thead><tr><th>VM</th><th>Outcome / why</th><th>Option</th></tr></thead>
            <tbody>{(all ? rec.vm.all : [...rec.vm.blocks, ...rec.vm.restart]).map((x) => (
              <tr key={`${x.namespace}/${x.name}`}><td><b>{x.name}</b><div className="upa-muted">{x.namespace} · {x.node || "?"}{x.memGi ? ` · ${x.memGi} GiB` : ""}</div></td>
                <td><span className={`upa-st ${x.outcome === "blocks" ? "bad" : x.outcome === "restart" ? "warn" : "ok"}`}>{x.outcome === "migrate" ? "Live-migrates" : x.outcome === "blocks" ? "Blocks drain" : "Restarts"}</span>{x.why && <div className="upa-muted">{x.why}</div>}</td>
                <td>{x.option || "—"}</td></tr>))}
              {!all && !rec.vm.blocks.length && !rec.vm.restart.length && <tr><td colSpan={3} className="upa-muted">Every VM live-migrates.</td></tr>}</tbody></table>
          <button className="upa-link" onClick={() => setAll((x) => !x)}>{all ? "Show only affected" : `Show all ${rec.vm.total}`}</button>
        </>))}
        {rec && tab === "apps" && (<>
          <table className="upa-table"><thead><tr><th>Application</th><th>Problem · effect</th><th>Who is affected</th><th>Fix</th></tr></thead>
            <tbody>{rec.apps.affected.map((a) => (
              <tr key={`${a.namespace}/${a.name}/${a.problem}`}><td><b>{a.name}</b><div className="upa-muted">{a.namespace}{a.node ? ` · ${a.node}` : ""}</div></td>
                <td><span className={`upa-st ${a.severity === "blocks" ? "bad" : "warn"}`}>{a.label}</span><div className="upa-muted">{a.effect}</div></td>
                <td>{a.callers?.length ? a.callers.slice(0, 4).join(", ") : <span className="upa-muted">not known</span>}</td><td>{a.fix}</td></tr>))}
              {!rec.apps.affected.length && <tr><td colSpan={4} className="upa-muted">No application is affected.</td></tr>}</tbody></table>
          <div className="upa-muted" style={{ marginTop: 8 }}>{rec.apps.unaffected} other applications keep running during the upgrade.</div>
        </>)}
        {rec && tab === "operators" && (<>
          <div className="upa-muted" style={{ marginBottom: 6 }}>Order: {rec.operators.order.join(" → ")}</div>
          <table className="upa-table"><thead><tr><th>Operator</th><th>Installed</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>{rec.operators.rows.map((o, i) => <tr key={i}><td>{o.name}</td><td>{o.version || "—"}</td><td><span className={`upa-st ${o.status === "blocker" ? "bad" : o.status === "supported" ? "ok" : "warn"}`}>{o.status === "update-first" ? "Update first" : o.status[0].toUpperCase() + o.status.slice(1)}</span></td><td>{o.action}</td></tr>)}
              {!rec.operators.rows.length && <tr><td colSpan={4} className="upa-muted">No OLM operators found.</td></tr>}</tbody></table>
        </>)}
        {rec && tab === "change" && (rec.change ? (
          <div className="upa-box"><div className="upa-k">ServiceNow change</div>
            <div className="upa-chg"><b>{rec.change.number}</b> <ChangePill change={rec.change} /></div>
            <div className="upa-muted">State: {rec.change.state}{rec.change.approval ? ` · approval: ${rec.change.approval}` : ""}{rec.change.plannedStart ? ` · window starts ${rec.change.plannedStart}` : ""}</div>
            <div className="upa-muted">Raised by {rec.change.raisedBy} · {when(rec.change.raisedAt)} · last checked {when(rec.change.updatedAt)}</div>
            {rec.change.attached?.length > 0 && <div className="upa-muted">Attached: {rec.change.attached.join(" · ")}</div>}
            {rec.change.riskAccepted && <div className="upa-risk" style={{ marginTop: 8 }}><div className="upa-k">Risk accepted</div><div className="upa-muted">By {rec.change.riskAccepted.by} · {when(rec.change.riskAccepted.at)}</div><div style={{ fontSize: ".8rem" }}>{rec.change.riskAccepted.reason}</div><ul className="upa-ol" style={{ marginTop: 4 }}>{rec.change.riskAccepted.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul></div>}
            <p className="upa-muted">This assessment stays here until the change closes. The night before the window it is re-run automatically and any difference is posted into this chat.</p>
          </div>) : (
          <div className="upa-box"><div className="upa-k">No change raised yet</div><p className="upa-muted">Raise a ServiceNow change with this impact written in, and the report and VM / application lists attached.{rec.verdict === "blocked" ? " The pre-check did not pass: you can still raise it by accepting the risk." : ""}</p>
            {rec.verdict === "blocked" && rec.status !== "superseded" && (accepting ? <RiskAccept rec={rec} act={act} onCancel={() => setAccepting(false)} /> : <button className="upa-btn warn" onClick={() => setAccepting(true)}>Raise change anyway…</button>)}</div>))}
      </div>
      {rec && (
        <div className="upa-pf">
          {!rec.change && rec.status !== "superseded" && rec.verdict !== "blocked" && <button className="upa-btn p" disabled={act.busy === "change"} onClick={() => act.raise()}>{act.busy === "change" ? "Raising…" : "Raise change with impact"}</button>}
          {!rec.change && rec.status !== "superseded" && rec.verdict === "blocked" && <button className="upa-btn warn" onClick={() => { setTab("change"); setAccepting(true); }}>Raise change anyway…</button>}
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/report.html`, cluster)} target="_blank" rel="noopener noreferrer">Download PDF</a>
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/vms.csv`, cluster)}>VM CSV</a>
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/apps.csv`, cluster)}>App CSV</a>
          <button className="upa-btn" onClick={act.copyLink}>Copy link</button>
          <button className="upa-btn" style={{ marginLeft: "auto" }} onClick={act.star}><IconStar on={rec.starred} />&nbsp;{rec.starred ? "Starred" : "Star"}</button>
          <button className="upa-btn" disabled={act.busy === "lock"} title={rec.locked ? lockText(rec.locked) : "Protect from removal"} onClick={act.lock}><IconLock open={!rec.locked} />&nbsp;{rec.locked ? "Unlock" : "Lock"}</button>
          <button className="upa-btn" disabled={act.busy === "remove" || !!rec.locked} title={rec.locked ? `${lockText(rec.locked)} — unlock to remove` : "Remove this assessment"} onClick={() => act.remove(onClose)}>Remove</button>
        </div>
      )}
    </aside>
  );
}

/** Saved assessments in the chat sidebar: your starred ones first; star, lock state and remove per row. */
export function AssessmentSidebar({ cluster, activeId }) {
  const [list, setList] = useState([]);
  const load = useCallback(() => call("/api/upgrade/assessments?limit=12", cluster).then((d) => setList(d.assessments || [])).catch(() => setList([])), [cluster]);
  useEffect(() => { load(); const t = setInterval(load, 60_000); window.addEventListener("upa:changed", load); return () => { clearInterval(t); window.removeEventListener("upa:changed", load); }; }, [load]);
  if (!list.length) return null;
  const dot = (a) => (a.change?.status === "closed" ? "ok" : (VERDICT[a.verdict] || VERDICT.ready).tone);
  const star = (a) => call(`/api/upgrade/assessments/${a.id}/star`, cluster, "POST", { on: !a.starred }).then(load).catch((e) => showToast(e.message, "error"));
  const remove = (a) => {
    if (!window.confirm(`Remove ${a.id}? This cannot be undone.`)) return;
    call(`/api/upgrade/assessments/${a.id}`, cluster, "DELETE").then(() => { showToast(`${a.id} removed`, "ok"); changed(); if (a.id === activeId) window.dispatchEvent(new CustomEvent("upa:open", { detail: { id: null } })); }).catch((e) => showToast(e.message, "error"));
  };
  return (
    <div className="upa-side">
      <div className="ac-hist-label">Upgrade assessments</div>
      {list.map((a) => (
        <div key={a.id} role="button" tabIndex={0} className={`upa-si${a.id === activeId ? " on" : ""}${a.status === "superseded" ? " old" : ""}`} onClick={() => openAssessment(a.id)} onKeyDown={(e) => e.key === "Enter" && openAssessment(a.id)} title={a.headline}>
          <div className="upa-si-row">
            <span className={`upa-dot ${dot(a)}`} /><b>{a.id.replace(/^UPG-\d{4}-/, "UPG-")}</b>&nbsp;· {a.cluster === "local" ? "hub" : a.cluster} → {a.targetVersion}
            <span className="upa-si-acts" onClick={(e) => e.stopPropagation()}>
              {a.locked && <span className="upa-icon static" title={lockText(a.locked)}><IconLock /></span>}
              <button className={`upa-icon${a.starred ? " on" : ""}`} title={a.starred ? "Unstar" : "Star"} onClick={() => star(a)}><IconStar on={a.starred} /></button>
              {!a.locked && <button className="upa-icon rm" title="Remove" onClick={() => remove(a)}><IconX /></button>}
            </span>
          </div>
          <span className="m">{a.status === "superseded" ? "superseded" : a.change ? `${a.change.number} · ${CHANGE[a.change.status] || a.change.state}` : (VERDICT[a.verdict] || VERDICT.ready).label} · {when(a.at)}</span>
        </div>
      ))}
    </div>
  );
}
