import { Component, useEffect, useState, useCallback } from "react";

/** One tab failing must not take the whole console down: show the error inside the panel. */
class PanelBoundary extends Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error("[upgrade panel]", err, info?.componentStack); }
  componentDidUpdate(prev) { if (prev.resetKey !== this.props.resetKey && this.state.err) this.setState({ err: null }); }
  render() {
    if (!this.state.err) return this.props.children;
    return <div className="upa-blk bad"><b>This tab could not be shown</b><div className="upa-muted">{String(this.state.err.message || this.state.err)}</div><div className="upa-blk-a"><button className="upa-btn" onClick={() => this.setState({ err: null })}>Try again</button></div></div>;
  }
}
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";
import { NodeTimeline, ReasonRow } from "./NodeRollouts";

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
/** A lock from a change saved only locally does not hold (the server agrees). */
const effLock = (r) => (r?.locked && !(r.locked.by === "system" && r.change?.status === "local" && !r.execution?.startedAt) ? r.locked : null);
const lockText = (l) => (l ? (l.by === "system" ? l.reason || "Locked: change raised" : `Locked by ${l.by}${l.reason ? `: ${l.reason}` : ""}`) : "");

export const openAssessment = (id, tab = null) => { window.__upaWant = { id, tab }; window.dispatchEvent(new CustomEvent("upa:open", { detail: { id, tab } })); };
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
    const on = !effLock(rec);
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

/** Records saved before the fix may carry "undefined:" from a check item with no name. */
const clean = (t) => String(t || "").replace(/(^|;\s*)undefined:\s*/g, "$1").replace(/^[\s:;—-]+|[\s:;—-]+$/g, "").trim();
const STAGES = [["readiness", "Readiness"], ["fix", "Fix blockers"], ["change", "Change"], ["window", "Window"], ["upgrade", "Upgrade"], ["monitor", "Monitor"], ["validate", "Validate"]];
const SEV = { blocker: { mark: "✕", tone: "bad" }, drain: { mark: "!", tone: "bad" }, impact: { mark: "!", tone: "warn" }, warning: { mark: "i", tone: "info" } };
export const openCert = (id, certId) => { window.__upaWant = { id, tab: "certs", certId }; window.dispatchEvent(new CustomEvent("upa:open", { detail: { id, tab: "certs", certId } })); };

/** Seven stages, one record. */
function Stages({ rec }) {
  const cur = rec.stage === "done" ? STAGES.length : Math.max(0, STAGES.findIndex(([k]) => k === (rec.stage || "fix")));
  return (
    <div className="upa-steps">
      {STAGES.map(([k, l], i) => <div key={k} className={`upa-step${i < cur || rec.stage === "done" ? " done" : i === cur ? " cur" : ""}`}><i>{i < cur || rec.stage === "done" ? "✓" : i + 1}</i>{l}</div>)}
    </div>
  );
}

/** Fix / accept / procure for one blocker. */
function useItemActions(rec, cluster, setRec) {
  const [busy, setBusy] = useState(null);
  const [preview, setPreview] = useState({}); // itemId → dry-run output
  const dry = async (it) => {
    setBusy(it.id);
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/items/${encodeURIComponent(it.id)}/fix`, cluster, "POST", { dryRun: true }); setPreview((p) => ({ ...p, [it.id]: { ok: true, text: d.output } })); }
    catch (e) { setPreview((p) => ({ ...p, [it.id]: { ok: false, text: e.message } })); } finally { setBusy(null); }
  };
  const apply = async (it) => {
    setBusy(it.id);
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/items/${encodeURIComponent(it.id)}/fix`, cluster, "POST", { dryRun: false }); setRec({ ...d, starred: rec.starred }); setPreview((p) => ({ ...p, [it.id]: null })); changed(); showToast(`${it.fix.label}: done`, "ok"); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const accept = async (it) => {
    const hard = ["blocker", "drain"].includes(it.severity);
    const reason = window.prompt(hard ? `Accept "${it.title}" without fixing it? Administrators only. Reason (at least 15 characters):` : `Accept: ${it.title}. Note for the change (optional):`, hard ? "" : "Planned in the window");
    if (reason === null) return;
    setBusy(it.id);
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/items/${encodeURIComponent(it.id)}/accept`, cluster, "POST", { reason }); setRec({ ...d, starred: rec.starred }); changed(); showToast("Recorded", "ok"); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const confirmBackup = async (it) => {
    const path = window.prompt("Where is the etcd backup? (file path on the node or object-store URL)", "/home/core/assets/backup/snapshot_");
    if (!path) return;
    setBusy(it.id);
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/confirm-backup`, cluster, "POST", { path }); setRec({ ...d, starred: rec.starred }); changed(); showToast("Backup confirmed", "ok"); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  return { busy, preview, dry, apply, accept, confirmBackup };
}

function ItemRow({ it, rec, ia, full }) {
  const sev = SEV[it.severity] || SEV.warning;
  const pv = ia.preview[it.id];
  const done = it.status !== "open";
  return (
    <div className={`upa-blk ${done ? "done" : sev.tone}`}>
      <div className="upa-blk-h"><b>{done ? "✓" : sev.mark} {it.title}</b>{it.tag && <span className="upa-pill warn">{it.tag}</span>}{!done && ["auto", "window"].includes(it.fix?.mode) && <span className="upa-pill ok">fixable here</span>}{done && <span className="upa-pill ok">{it.status === "fixed" ? `fixed by ${it.fixed?.by}` : it.status === "scheduled" ? "scheduled for the upgrade start" : `accepted by ${it.accepted?.by}`}</span>}</div>
      <div className="upa-muted">{it.detail}</div>
      {full && <div className="upa-muted"><span className="upa-src">{it.source}</span></div>}
      {clean(it.recommendation) && !done && <div className="upa-rec"><b>Recommended:</b> {clean(it.recommendation)}</div>}
      {done && it.accepted?.reason && <div className="upa-muted">Reason: {it.accepted.reason}</div>}
      {pv && <pre className={`upa-term${pv.ok ? "" : " bad"}`}>{`# dry run — nothing applied yet\n${it.fix?.command || ""}\n${pv.ok ? "✓ " : "✕ "}${pv.text}`}</pre>}
      {!done && rec.status !== "superseded" && !rec.execution?.startedAt && (
        <div className="upa-blk-a">
          {it.fix?.mode === "confirm-backup" && <button className="upa-btn p" disabled={ia.busy === it.id} onClick={() => ia.confirmBackup(it)}>{it.fix.label}</button>}
          {it.fix?.mode === "procure" && <button className="upa-btn p" onClick={() => openCert(rec.id, it.certId)}>{it.fix.label}</button>}
          {it.fix?.mode === "procure" && <button className="upa-btn" onClick={() => openCert(rec.id, it.certId)}>Trace</button>}
          {["auto", "window"].includes(it.fix?.mode) && (pv?.ok
            ? <button className="upa-btn p" disabled={ia.busy === it.id} onClick={() => ia.apply(it)}>{ia.busy === it.id ? "Applying…" : it.fix.mode === "window" ? "Apply for the window" : "Approve and apply"}</button>
            : <button className="upa-btn p" disabled={ia.busy === it.id} onClick={() => ia.dry(it)}>{ia.busy === it.id ? "Checking…" : `${it.fix.label} · dry run`}</button>)}
          {it.fix?.mode === "accept" && <button className="upa-btn" disabled={ia.busy === it.id} onClick={() => ia.accept(it)}>{it.fix.label}</button>}
          {it.alt?.mode === "accept" && <button className="upa-btn" disabled={ia.busy === it.id} onClick={() => ia.accept(it)}>{it.alt.label}</button>}
          {(it.fix?.mode === "guided" || it.alt?.mode === "guided") && <details className="upa-guided"><summary>{(it.fix?.mode === "guided" ? it.fix : it.alt).label}</summary><ol className="upa-ol">{((it.fix?.mode === "guided" ? it.fix : it.alt).steps || []).map(clean).filter(Boolean).map((x, i) => <li key={i}><code>{x}</code></li>)}</ol></details>}
          {["blocker", "drain"].includes(it.severity) && it.fix?.mode !== "accept" && it.alt?.mode !== "accept" && full && <button className="upa-btn upa-risk-btn" disabled={ia.busy === it.id} onClick={() => ia.accept(it)}>Accept risk…</button>}
        </div>
      )}
      {it.fix?.mode === "window" && !done && <div className="upa-muted">Temporary: {it.fix.restore}</div>}
    </div>
  );
}

function Tiles({ rec }) {
  const vm = rec.vm || {}, apps = rec.apps || {}, ops = rec.operators || {}, pf = rec.platform || {};
  return (
    <div className="upa-tiles">
      <div className={`upa-tile ${pf.fail || ops.blockers?.length ? "bad" : "ok"}`}><div className="t">Health checks &amp; operators</div><div className="v">{pf.pass ?? 0} / {pf.total ?? 0}</div><div className="s">{ops.blockers?.length ? `${ops.blockers.length} operator blocker${ops.blockers.length > 1 ? "s" : ""}` : ops.updateFirst?.length ? `${ops.updateFirst.length} operator${ops.updateFirst.length > 1 ? "s" : ""} update first` : pf.fail || pf.warning ? `${pf.fail || 0} fail · ${pf.warning || 0} warning` : "all checks passed"}</div></div>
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
  const ia = useItemActions(rec || {}, cluster, setRec);
  const [accepting, setAccepting] = useState(false);
  if (err && !rec) return <div className="upa-card"><div className="upa-card-h"><span className="ttl">Upgrade assessment {data?.id}</span></div><div className="upa-muted" style={{ padding: 14 }}>Could not load: {err}</div></div>;
  if (!rec) return <div className="upa-card"><div className="upa-muted" style={{ padding: 14 }}>Loading assessment {data?.id}…</div></div>;
  const superseded = rec.status === "superseded";
  return (
    <div className={`upa-card${superseded ? " old" : ""}`}>
      <div className="upa-card-h">
        <span className="ttl">{rec.auto === "before-window" ? "Re-checked before the window" : rec.auto === "new-version" ? "New version checked" : "Upgrade"} · {rec.cluster === "local" ? "hub" : rec.cluster} {rec.fromVersion} → {rec.targetVersion}</span>
        <span className="upa-pill">{rec.upgradeType}</span>
        <ChangePill change={rec.change} />
        {effLock(rec) && <span className="upa-pill" title={lockText(effLock(rec))}><IconLock /> Locked</span>}
        <button className={`upa-icon${rec.starred ? " on" : ""}`} title={rec.starred ? "Unstar" : "Star"} onClick={act.star}><IconStar on={rec.starred} /></button>
        <span className="upa-id">{rec.id} · {when(rec.at)}{rec.supersedes ? ` · supersedes ${rec.supersedes.replace(/^UPG-\d{4}-/, "")}` : ""}</span>
      </div>
      {superseded && <div className="upa-old">Superseded by {rec.supersededBy}. <button className="upa-link" onClick={() => openAssessment(rec.supersededBy)}>Open the latest</button></div>}
      {!superseded && <Stages rec={rec} />}
      {rec.execution?.startedAt ? <RunSummary rec={rec} /> : <Verdict rec={rec} />}
      {rec.changes?.length > 0 && (
        <div className="upa-body">
          <div className="upa-k">What changed since {rec.supersedes}</div>
          <table className="upa-table"><thead><tr><th>Item</th><th>Before</th><th>Now</th><th>Action</th></tr></thead>
            <tbody>{rec.changes.slice(0, 6).map((c, i) => <tr key={i}><td>{c.item}</td><td>{c.before}</td><td className={c.kind === "fixed" ? "ok" : c.kind === "new" ? "warn" : ""}>{c.now}</td><td>{c.action}</td></tr>)}</tbody></table>
        </div>
      )}
      <Tiles rec={rec} />
      {rec.items ? (() => {
        const open = rec.items.filter((i) => i.status === "open" && ["blocker", "drain"].includes(i.severity));
        const impact = rec.items.filter((i) => i.status === "open" && i.severity === "impact");
        return (!rec.execution?.startedAt && (open.length > 0 || impact.length > 0)) ? (
          <div className="upa-body">
            {open.length > 0 && <div className="upa-k">Blockers · {open.length}</div>}
            {open.slice(0, 3).map((it) => <ItemRow key={it.id} it={it} rec={rec} ia={ia} />)}
            {open.length > 3 && <button className="upa-link" onClick={() => openAssessment(rec.id, "blockers")}>+{open.length - 3} more blockers</button>}
            {impact.length > 0 && <div className="upa-todo" style={{ padding: "6px 0 0" }}><b>{impact.length} planned impact{impact.length > 1 ? "s" : ""} to decide</b> (VM restarts, short app outages) · <button className="upa-link" onClick={() => openAssessment(rec.id, "blockers")}>review with recommendations</button> · window needed: <b>{fmtMin(rec.window?.totalMin)}</b></div>}
          </div>) : null;
      })() : rec.doFirst?.length > 0 && <div className="upa-todo"><b>Do first:</b> {rec.doFirst.slice(0, 3).join(" · ")}{rec.doFirst.length > 3 ? ` · +${rec.doFirst.length - 3} more` : ""} · window needed: <b>{fmtMin(rec.window?.totalMin)}</b> <span className="upa-muted">(estimate)</span></div>}
      <div className="upa-foot">
        <button className="upa-btn p" onClick={() => openAssessment(rec.id)}>Open details</button>
        {!superseded && !rec.change && rec.verdict !== "blocked" && <button className="upa-btn" disabled={act.busy === "change"} onClick={() => act.raise()}>{act.busy === "change" ? "Raising…" : "Raise change"}</button>}
        {!superseded && rec.change?.status === "local" && <button className="upa-btn" disabled={act.busy === "change"} title="This change was saved locally because ServiceNow was not reachable. Send it now." onClick={() => act.raise()}>{act.busy === "change" ? "Sending…" : "Send change to ServiceNow"}</button>}
        {!superseded && rec.stage === "window" && <button className="upa-btn p" onClick={() => openAssessment(rec.id, "progress")}>Start upgrade…</button>}
        {!superseded && ["upgrade", "monitor", "validate"].includes(rec.stage) && <button className="upa-btn p" onClick={() => openAssessment(rec.id, "progress")}>{rec.stage === "validate" ? "Run post-upgrade check" : "Follow progress"}</button>}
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
          {rec.change && rec.change.status !== "local" && <button onClick={() => onQuery(`check ${rec.change.number}`)}>Check {rec.change.number}</button>}
        </div>
      )}
    </div>
  );
}

/** The full report beside the chat. */
export function AssessmentPanel({ id, cluster, onClose }) {
  const { rec, err, setRec } = useAssessment(id, cluster);
  const act = useActions(rec || {}, cluster, setRec);
  const ia = useItemActions(rec || {}, cluster, setRec);
  const [tab, setTab] = useState("summary");
  const [all, setAll] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [certFocus, setCertFocus] = useState(null);
  useEffect(() => {
    const w = window.__upaWant;
    setTab(w?.id === id && w.tab ? w.tab : "summary"); setCertFocus(w?.id === id ? w.certId || null : null); setAll(false);
  }, [id]);
  useEffect(() => {
    const on = (e) => { if (e.detail?.id === id && e.detail?.tab) { setTab(e.detail.tab); if (e.detail.certId) setCertFocus(e.detail.certId); } };
    window.addEventListener("upa:open", on);
    return () => window.removeEventListener("upa:open", on);
  }, [id]);
  const v = rec ? (VERDICT[rec.verdict] || VERDICT.ready) : null;
  return (
    <aside className="upa-panel" aria-label="Upgrade assessment">
      <div className="upa-ph">
        <div className="row"><b>Upgrade</b>{rec?.execution?.startedAt ? <span className={`upa-pill ${rec.validation?.done ? (rec.validation.ok ? "ok" : "warn") : "info"}`}>{rec.validation?.done ? "Done" : rec.execution.completedAt ? "Upgraded — check pending" : "Upgrading"}</span> : v && <span className={`upa-pill ${v.tone}`}>{v.label}</span>}{rec?.status === "superseded" && <span className="upa-pill">superseded</span>}<button className="upa-x" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="m">{id}{rec ? ` · ${rec.cluster} ${rec.fromVersion} → ${rec.targetVersion} · ${when(rec.at)}` : ""}</div>
      </div>
      <div className="upa-tabs">{[["summary", "Overview"], ["blockers", `Blockers${rec?.counts ? ` ${rec.counts.blocker + rec.counts.drain}` : ""}`], ["certs", "Certificates"], ["vms", "VMs"], ["apps", "Apps"], ["operators", "Operators"], ["change", "Change"], ["progress", "Progress"]].map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      <div className="upa-pb"><PanelBoundary resetKey={`${id}:${tab}`}>
        {!rec && <div className="upa-muted">{err ? `Could not load: ${err}` : "Loading…"}</div>}
        {rec && tab === "summary" && (<>
          <StageTable rec={rec} />
          {rec.execution?.startedAt ? <RunSummary rec={rec} /> : <Verdict rec={rec} />}
          <Tiles rec={rec} />
          <div className="upa-box"><div className="upa-k">Do first</div>{rec.doFirst?.length ? <ol className="upa-ol">{rec.doFirst.map((d, i) => <li key={i}>{d}</li>)}</ol> : <div className="upa-muted">Nothing — no prerequisites found.</div>}</div>
          <div className="upa-box"><div className="upa-k">Window needed (estimate)</div>
            <table className="upa-table"><tbody>
              <tr><td>Control plane</td><td>no application outage</td><td>~{rec.window?.controlPlaneMin} min</td></tr>
              <tr><td>Worker roll ({rec.window?.workers} nodes, one at a time)</td><td>{(rec.vm?.restart?.length || 0)} VM restart(s) · {(rec.apps?.outages?.length || 0)} app outage(s)</td><td>~{rec.window?.workerRollMin} min</td></tr>
              <tr><td><b>Total</b></td><td>incl. {rec.window?.contingencyMin} min contingency</td><td><b>{fmtMin(rec.window?.totalMin)}</b></td></tr>
            </tbody></table>
          </div>
          <div className="upa-muted">Health checks: {rec.platform?.pass} pass · {rec.platform?.warning} warning · {rec.platform?.fail} fail{rec.platform?.error ? ` · preflight: ${rec.platform.error}` : ""}</div>
          {rec.platform?.checks?.length > 0 && <details className="upa-box"><summary className="upa-k">All {rec.platform.checks.length} health checks</summary><table className="upa-table"><tbody>{rec.platform.checks.map((c) => <tr key={c.category}><td>{c.category}</td><td><span className={`upa-st ${c.status === "pass" ? "ok" : c.status === "fail" ? "bad" : "warn"}`}>{c.status}</span></td><td className="upa-muted">{c.details}</td></tr>)}</tbody></table></details>}
        </>)}
        {rec && tab === "blockers" && <BlockerList rec={rec} ia={ia} />}
        {rec && tab === "certs" && <CertTab rec={rec} cluster={cluster} focus={certFocus} />}
        {rec && tab === "progress" && <ProgressTab rec={rec} cluster={cluster} setRec={setRec} />}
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
            {rec.change.status === "local" && <div style={{ margin: "8px 0" }}><div className="upa-muted">Saved locally — ServiceNow was not reachable when it was raised.</div><button className="upa-btn p" disabled={act.busy === "change"} onClick={() => act.raise()}>{act.busy === "change" ? "Sending…" : "Send change to ServiceNow"}</button></div>}
            <p className="upa-muted">This assessment stays here until the change closes. The night before the window it is re-run automatically and any difference is posted into this chat.</p>
          </div>) : (
          <div className="upa-box"><div className="upa-k">No change raised yet</div><p className="upa-muted">Raise a ServiceNow change with this impact written in, and the report and VM / application lists attached.{rec.verdict === "blocked" ? " The pre-check did not pass: you can still raise it by accepting the risk." : ""}</p>
            {rec.verdict === "blocked" && rec.status !== "superseded" && (accepting ? <RiskAccept rec={rec} act={act} onCancel={() => setAccepting(false)} /> : <button className="upa-btn warn" onClick={() => setAccepting(true)}>Raise change anyway…</button>)}</div>))}
</PanelBoundary>      </div>
      {rec && (
        <div className="upa-pf">
          {!rec.change && rec.status !== "superseded" && rec.verdict !== "blocked" && <button className="upa-btn p" disabled={act.busy === "change"} onClick={() => act.raise()}>{act.busy === "change" ? "Raising…" : "Raise change with impact"}</button>}
          {!rec.change && rec.status !== "superseded" && rec.verdict === "blocked" && <button className="upa-btn warn" onClick={() => { setTab("change"); setAccepting(true); }}>Raise change anyway…</button>}
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/report.html`, cluster)} target="_blank" rel="noopener noreferrer">Download PDF</a>
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/vms.csv`, cluster)}>VM CSV</a>
          <a className="upa-btn" href={clusterUrl(`/api/upgrade/assessments/${rec.id}/apps.csv`, cluster)}>App CSV</a>
          <button className="upa-btn" onClick={act.copyLink}>Copy link</button>
          <button className="upa-btn" style={{ marginLeft: "auto" }} onClick={act.star}><IconStar on={rec.starred} />&nbsp;{rec.starred ? "Starred" : "Star"}</button>
          <button className="upa-btn" disabled={act.busy === "lock"} title={effLock(rec) ? lockText(effLock(rec)) : "Protect from removal"} onClick={act.lock}><IconLock open={!effLock(rec)} />&nbsp;{effLock(rec) ? "Unlock" : "Lock"}</button>
          <button className="upa-btn" disabled={act.busy === "remove" || !!effLock(rec) || (!!rec.execution?.startedAt && !rec.validation?.done)} title={effLock(rec) ? `${lockText(effLock(rec))} — unlock to remove` : rec.execution?.startedAt && !rec.validation?.done ? "The upgrade is running" : "Remove this upgrade record"} onClick={() => act.remove(onClose)}>Remove</button>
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


/* ───────────────────────── merged upgrade: panel parts ───────────────────────── */

function RunSummary({ rec }) {
  const p = rec.execution?.progress || {};
  const v = rec.validation;
  const tone = v?.done ? (v.ok ? "ok" : "warn") : p.failing ? "bad" : "warn";
  return (
    <div className={`upa-verdict ${tone}`}>
      <div className="upa-score" style={{ fontSize: ".8rem" }}>{v?.done ? (v.ok ? "✓" : "!") : `${p.percent ?? 0}%`}</div>
      <div><b>{v?.done ? (v.ok ? "Upgrade done — post-upgrade check passed" : "Upgrade done — the post-upgrade check found differences") : rec.execution.completedAt ? "Upgrade complete — run the post-upgrade check" : p.failing ? `Upgrade needs attention: ${p.failing}` : `Upgrading to ${rec.targetVersion}`}</b>
        <p>{v?.done ? `Checked ${when(v.at)} by ${v.by}` : `${p.operators ? `operators ${p.operators.updated}/${p.operators.total} updated` : "starting"}${(() => { const n = new Set((p.stuck || []).map((x) => x.node)).size; return n ? ` · ${n} node${n > 1 ? "s" : ""} waiting` : ""; })()}${rec.execution.held ? " · held" : ""} · started ${when(rec.execution.startedAt)} by ${rec.execution.by}`}</p></div>
    </div>
  );
}

function StageTable({ rec }) {
  const its = rec.items || [];
  const open = its.filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open").length;
  const fixable = its.filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open" && ["auto", "window", "procure"].includes(i.fix?.mode)).length;
  const cur = rec.stage;
  const row = (k, label, text) => {
    const idx = STAGES.findIndex(([x]) => x === k), ci = cur === "done" ? 99 : STAGES.findIndex(([x]) => x === cur);
    const st = idx < ci ? "done" : idx === ci ? "now" : "—";
    return <tr key={k}><td>{idx + 1} {label}</td><td><span className={`upa-pill ${st === "done" ? "ok" : st === "now" ? "info" : ""}`}>{st}</span></td><td className="upa-muted">{text}</td></tr>;
  };
  return (
    <div className="upa-box"><div className="upa-k">Where this upgrade stands</div>
      <table className="upa-table"><tbody>
        {row("readiness", "Readiness", `${rec.platform?.total ?? 22} health checks + VM / app / operator impact · ${when(rec.at)}`)}
        {row("fix", "Fix blockers", open ? `${open} open · ${fixable} fixable here` : "nothing open")}
        {row("change", "Change", rec.change ? `${rec.change.number} · ${CHANGE[rec.change.status] || rec.change.state}` : "one ServiceNow change: impact + fixes + any risk accepted")}
        {row("window", "Window", rec.change?.plannedStart ? `starts ${rec.change.plannedStart} · re-checked 24 h before` : "re-checked 24 h before; a new blocker holds it")}
        {row("upgrade", "Upgrade", rec.execution?.startedAt ? `started ${when(rec.execution.startedAt)} · channel ${rec.execution.channel || "—"}` : "channel switch if needed, then the cluster version")}
        {row("monitor", "Monitor", rec.execution?.progress ? `${rec.execution.progress.percent}% · ${rec.execution.progress.message || ""}` : "operators, node pools, stuck drains")}
        {row("validate", "Validate", rec.validation?.done ? (rec.validation.ok ? "passed" : "differences found") : "apps and VMs vs before the upgrade; temporary changes undone")}
      </tbody></table>
    </div>
  );
}

function BlockerList({ rec, ia }) {
  const its = rec.items || [];
  if (!its.length) return <div className="upa-muted">This record was made before blockers had fixes. Re-run it to get the list with recommendations.</div>;
  const groups = [["Blockers — the upgrade should not start", (i) => i.severity === "blocker"], ["Would stall a node drain", (i) => i.severity === "drain"], ["Planned impact — VM restarts and short outages", (i) => i.severity === "impact"], ["Warnings", (i) => i.severity === "warning"]];
  return (<>
    {groups.map(([title, f]) => {
      const list = its.filter(f);
      if (!list.length) return null;
      return <div key={title}><div className="upa-k" style={{ marginTop: 8 }}>{title} · {list.filter((i) => i.status === "open").length} open</div>{list.map((it) => <ItemRow key={it.id} it={it} rec={rec} ia={ia} full />)}</div>;
    })}
    {(rec.windowChanges || []).length > 0 && <div className="upa-box"><div className="upa-k">Temporary changes for the window</div>{rec.windowChanges.map((w, i) => <div key={i} className="upa-muted">{w.op.op} {w.op.namespace ? `${w.op.namespace}/` : ""}{w.op.name} · {w.appliedAt ? `applied ${when(w.appliedAt)}` : "at the upgrade start"} · {w.restoredAt ? `restored ${when(w.restoredAt)}` : "restored after the post-upgrade check"}</div>)}</div>}
  </>);
}

const REQ = { awaiting_approval: ["warn", "Awaiting approval"], ordered: ["info", "Ordered"], issuing: ["info", "Issuing"], refreshing: ["info", "Refreshing"], waiting_pki: ["warn", "Waiting for PKI team"], installed: ["info", "Installed"], verifying: ["info", "Verifying"], done: ["ok", "Done"], failed: ["bad", "Failed"] };

function CertTab({ rec, cluster, focus }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [sel, setSel] = useState(focus || null);
  const [view, setView] = useState("certs");
  const [busy, setBusy] = useState(null);
  const [provider, setProvider] = useState("");
  const [pem, setPem] = useState("");
  const load = useCallback(() => call(`/api/certs${rec.change?.plannedStart ? `?windowAt=${encodeURIComponent(rec.change.plannedStart)}` : ""}`, cluster).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(e.message)), [cluster, rec.change?.plannedStart]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (focus) { setSel(focus); setView("certs"); } }, [focus]);
  if (err) return <div className="upa-muted">Could not read certificates: {err}</div>;
  if (!data) return <div className="upa-muted">Reading certificates on the cluster…</div>;
  const c = data.certs.find((x) => x.id === sel);
  const reqs = data.requests || [];
  const options = c ? [
    ...(c.owner.kind === "cert-manager" ? [{ id: "renew-cert-manager", name: `Renew through cert-manager (${c.owner.issuer || "issuer"})`, note: "cert-manager re-issues it with the same issuer" }] : []),
    ...(c.owner.kind === "external-secrets" ? [{ id: "refresh-external-secret", name: `Refresh from ${c.owner.store || "the secret manager"}`, note: "after the certificate is renewed there" }] : []),
    ...data.providers.filter((p) => p.enabled && c.owner.kind !== "cert-manager").map((p) => ({ id: p.id, name: p.name, note: p.kind === "digicert" ? (data.digicertKey ? "Direct API · order with a CSR made on the cluster" : "not connected: DIGICERT_API_KEY missing") : "ServiceNow request with the CSR attached", disabled: p.kind === "digicert" && !data.digicertKey })),
    ...data.issuers.filter((i) => !i.selfSigned && c.owner.kind !== "cert-manager").map((i) => ({ id: i.id, name: i.name, note: `${i.type} · ${i.ready ? "ready" : i.message || "not ready"} · renews itself from then on`, disabled: !i.ready })),
  ] : [];
  const chosen = provider || c?.suggested?.id || options.find((o) => !o.disabled)?.id || "";
  const request = async () => {
    setBusy("req");
    try { const r = await call("/api/certs/requests", cluster, "POST", { certId: c.id, providerId: chosen, assessmentId: rec.id }); showToast(`${r.id} created — an approver must approve it`, "ok"); setView("requests"); load(); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const act = async (r, a, body = {}) => {
    setBusy(r.id + a);
    try { const d = await call(`/api/certs/requests/${r.id}/${a}`, cluster, "POST", body); showToast(`${d.id}: ${(REQ[d.status] || [, d.status])[1]}`, d.status === "failed" ? "error" : "ok"); load(); }
    catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  return (<>
    <div className="upa-seg">{[["certs", `Certificates · ${data.checked}`], ["requests", `Requests · ${reqs.length}`]].map(([k, l]) => <button key={k} className={view === k ? "on" : ""} onClick={() => setView(k)}>{l}</button>)}</div>
    {view === "certs" && !c && (<>
      <div className="upa-muted" style={{ margin: "6px 0" }}>{data.blockers.length} blocker{data.blockers.length === 1 ? "" : "s"} · {data.warnings.length} expiring soon · {data.platform} platform certificates rotate themselves (not blockers){rec.change?.plannedStart ? ` · measured against the window ${rec.change.plannedStart}` : ""}</div>
      <table className="upa-table"><thead><tr><th>Certificate</th><th>Issuer</th><th>Managed by</th><th>Expires</th></tr></thead>
        <tbody>{data.certs.filter((x) => x.owner.kind !== "openshift").slice(0, 40).map((x) => (
          <tr key={x.id} className="upa-click" onClick={() => setSel(x.id)}><td><b>{x.name}</b><div className="upa-muted">{x.namespace}{x.used?.[0] ? ` · ${x.used[0].label}` : ""}</div></td><td>{x.issuerOrg || x.issuer}</td>
            <td><span className={`upa-pill ${x.owner.kind === "manual" ? "warn" : "info"}`}>{x.owner.label}</span></td>
            <td className={x.status === "blocker" ? "bad" : x.status === "warning" ? "warn" : ""}>{x.daysLeft < 0 ? "expired" : `${x.daysLeft} days`}</td></tr>))}
          <tr><td colSpan={4} className="upa-muted">{data.platform} OpenShift platform certificates (service CA, internal API server) — rotate themselves, not blockers</td></tr></tbody></table>
    </>)}
    {view === "certs" && c && (<>
      <button className="upa-link" onClick={() => setSel(null)}>← All certificates</button>
      <div className="upa-box" style={{ marginTop: 6 }}><div className="upa-k">{c.name} · trace</div>
        <div className="upa-kv">
          <div>Used by</div><div>{c.used?.length ? c.used.map((u) => u.label).join(" · ") : "a Secret, not referenced by the ingress, API server or a Route"}</div>
          <div>Subject / SANs</div><div className="upa-mono">{(c.sans?.length ? c.sans : [c.subject]).join(", ")}</div>
          <div>Issuer</div><div>{c.issuer}{c.issuerOrg && c.issuerOrg !== c.issuer ? ` (${c.issuerOrg})` : ""}</div>
          <div>Serial · key</div><div className="upa-mono">{String(c.serial).slice(0, 8)}…{String(c.serial).slice(-4)} · {c.key || "—"}</div>
          <div>Valid</div><div>{c.notBefore?.slice(0, 10)} → <b>{c.notAfter?.slice(0, 10)}</b> ({c.daysLeft < 0 ? "expired" : `${c.daysLeft} days left`})</div>
          <div>Where it came from</div><div>{c.owner.kind === "manual" ? `Uploaded by hand — no cert-manager, no External Secret owns it${c.owner.lastChangedBy ? ` · last changed by ${c.owner.lastChangedBy}${c.owner.lastChangedAt ? ` ${c.owner.lastChangedAt.slice(0, 10)}` : ""}` : ""}` : c.owner.kind === "cert-manager" ? `cert-manager Certificate ${c.owner.certificate} · issuer ${c.owner.issuer}${c.owner.renewalTime ? ` · renews ${c.owner.renewalTime.slice(0, 10)}` : ""}` : c.owner.kind === "external-secrets" ? `ExternalSecret ${c.owner.externalSecret} · store ${c.owner.store}` : c.owner.label}</div>
          {c.why && <><div>Status</div><div>{c.why}</div></>}
          {c.recommendation && <><div>Recommendation</div><div><b>{c.recommendation}</b></div></>}
        </div>
      </div>
      {c.owner.kind !== "openshift" && (
        <div className="upa-box"><div className="upa-k">Renew or procure</div>
          {options.map((o) => <label key={o.id} className={`upa-opt${chosen === o.id ? " on" : ""}${o.disabled ? " off" : ""}`}><input type="radio" name="prov" disabled={o.disabled} checked={chosen === o.id} onChange={() => setProvider(o.id)} /> <b>{o.name}</b>{c.suggested?.id === o.id && <span className="upa-pill info">recommended</span>}<div className="upa-muted">{o.note}</div></label>)}
          <div className="upa-muted" style={{ margin: "6px 0" }}>Common name <span className="upa-mono">{c.sans?.[0] || c.subject}</span> · RSA 2048 · the private key is generated on the cluster and stays in a Secret there; only the CSR goes to the provider. An approver must approve before anything is ordered or changed.</div>
          <button className="upa-btn p" disabled={!chosen || busy === "req"} onClick={request}>{busy === "req" ? "Requesting…" : "Request certificate (needs approval)"}</button>
        </div>
      )}
    </>)}
    {view === "requests" && (reqs.length ? reqs.map((r) => <CertRequest key={r.id} id={r.id} cluster={cluster} busy={busy} act={act} pem={pem} setPem={setPem} />) : <div className="upa-muted" style={{ marginTop: 8 }}>No certificate requests yet.</div>)}
  </>);
}

function CertRequest({ id, cluster, busy, act, pem, setPem }) {
  const [r, setR] = useState(null);
  useEffect(() => { call(`/api/certs/requests/${id}`, cluster).then(setR).catch(() => {}); }, [id, cluster, busy]);
  if (!r) return null;
  const [tone, label] = REQ[r.status] || ["", r.status];
  return (
    <div className="upa-box">
      <div className="upa-blk-h"><b>{r.id}</b> <span className={`upa-pill ${tone}`}>{label}</span> <span className="upa-muted">{r.target.namespace}/{r.target.name} · {r.provider.name}</span></div>
      <ol className="upa-ol">{(r.steps || []).map((s, i) => <li key={i} className={s.state === "failed" ? "bad" : ""}>{s.text} <span className="upa-muted">{when(s.at)}</span></li>)}</ol>
      {r.verification?.results?.length > 0 && <div className="upa-muted">TLS: {r.verification.results.map((v) => `${v.host} ${v.matches ? "✓ new certificate" : v.ok ? "old certificate still served" : v.error}`).join(" · ")}</div>}
      <div className="upa-blk-a">
        {r.status === "awaiting_approval" && <button className="upa-btn p" disabled={busy === r.id + "approve"} onClick={() => act(r, "approve")}>Approve and run</button>}
        {["ordered", "issuing", "refreshing", "verifying"].includes(r.status) && <button className="upa-btn" disabled={busy === r.id + "advance"} onClick={() => act(r, "advance")}>Check now</button>}
        {r.csr && <a className="upa-btn" href={clusterUrl(`/api/certs/requests/${r.id}/csr`, cluster)}>Download CSR</a>}
      </div>
      {r.status === "waiting_pki" && <div><textarea className="upa-input" rows={4} placeholder="Paste the certificate the PKI team returned (PEM)" value={pem} onChange={(e) => setPem(e.target.value)} /><button className="upa-btn p" disabled={!pem.includes("BEGIN CERTIFICATE") || busy === r.id + "upload"} onClick={() => act(r, "upload", { pem })}>Install certificate</button></div>}
    </div>
  );
}

const PHASES = [["control-plane", "Control plane"], ["canary", "Canary"], ["go-no-go", "Go / no-go"], ["workers", "Workers"], ["complete", "Done"]];

function ProgressTab({ rec, cluster, setRec }) {
  const [busy, setBusy] = useState(null);
  const ex = rec.execution;
  useEffect(() => {
    if (!ex?.startedAt || ex.completedAt) return undefined;
    const tick = () => call(`/api/upgrade/assessments/${rec.id}/progress`, cluster).then((d) => setRec({ ...d, starred: rec.starred })).catch(() => {});
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, [ex?.startedAt, ex?.completedAt, rec.id, cluster]);
  const post = async (path, body, label) => {
    setBusy(path);
    try { const d = await call(`/api/upgrade/assessments/${rec.id}/${path}`, cluster, "POST", body); setRec({ ...d, starred: rec.starred }); changed(); if (label) showToast(label, "ok"); return d; }
    catch (e) { showToast(e.message, "error"); throw e; } finally { setBusy(null); }
  };
  if (!ex?.startedAt) {
    const open = (rec.items || []).filter((i) => ["blocker", "drain"].includes(i.severity) && i.status === "open");
    const changeOk = rec.change && ["approved", "local"].includes(rec.change.status);
    const backup = rec.backup || rec.backupDetected;
    const backupOk = !!(backup || rec.change?.riskAccepted);
    const ready = changeOk && (!open.length || rec.change?.riskAccepted) && backupOk && rec.status === "current";
    const confirm = async () => {
      const path = window.prompt("Where is the etcd backup? (file path on the node or object-store URL)", "/home/core/assets/backup/snapshot_");
      if (path) await post("confirm-backup", { path }, "Backup confirmed").catch(() => {});
    };
    return (
      <div className="upa-box"><div className="upa-k">Safe start</div>
        <table className="upa-table"><tbody>
          <tr><td>{changeOk ? "✓" : "✕"}</td><td>Change {rec.change ? `${rec.change.number}: ${CHANGE[rec.change.status] || rec.change.state}` : "not raised yet"}</td></tr>
          <tr><td>{!open.length || rec.change?.riskAccepted ? "✓" : "✕"}</td><td>{open.length ? `${open.length} blocker(s) open${rec.change?.riskAccepted ? " — risk accepted on the change" : ""}` : "No open blockers"}</td></tr>
          <tr><td>{backupOk ? "✓" : "✕"}</td><td>etcd backup {rec.backup ? `confirmed by ${rec.backup.by}: ${rec.backup.path}` : rec.backupDetected ? `found: ${rec.backupDetected.kind === "oadp" ? "OADP backup" : "CronJob"} ${rec.backupDetected.name} · ${when(rec.backupDetected.at)}` : rec.change?.riskAccepted ? "not found — risk accepted on the change" : "not found"}{!backup && <> <button className="upa-link" onClick={confirm}>Confirm backup path…</button></>}</td></tr>
          <tr><td>✓</td><td>Worker pools paused first — the control plane and operators update before any worker reboots</td></tr>
          <tr><td>✓</td><td>Canary: one worker (fewest pods, no single-replica app) updates first; you decide go / no-go</td></tr>
          <tr><td>✓</td><td>{(rec.windowChanges || []).filter((w) => w.op.when === "upgrade-start").length} VM stop(s) at the start · {(rec.windowChanges || []).filter((w) => w.appliedAt).length} temporary change(s) in place · cluster state recorded to compare after</td></tr>
        </tbody></table>
        <button className="upa-btn p" disabled={!ready || !!busy} onClick={() => window.confirm(`Start upgrading ${rec.cluster} to ${rec.targetVersion}? OpenShift does not support going back.`) && post("start", {}, "Upgrade started").catch(() => {})}>{busy ? "Starting…" : `Start upgrade to ${rec.targetVersion}`}</button>
        {!ready && <span className="upa-muted" style={{ marginLeft: 8 }}>{!changeOk ? "Needs an approved change" : rec.status !== "current" ? "Open the latest record" : !backupOk ? "Confirm an etcd backup" : "Fix the blockers or accept the risk on the change"}</span>}
      </div>
    );
  }
  const p = ex.progress || {};
  const cur = Math.max(0, PHASES.findIndex(([k]) => k === (ex.phase || "control-plane")));
  const runFix = async (reason, { dryRun, alt }) => {
    const r = await fetch(clusterUrl(`/api/upgrade/assessments/${rec.id}/rollout-fix`, cluster), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reasonId: reason.id, dryRun, alt }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    if (!dryRun) { setRec({ ...d, starred: rec.starred }); changed(); }
    return d;
  };
  const stuckNodes = (Array.isArray(p.pools) ? p.pools : []).flatMap((x) => (Array.isArray(x.nodes) ? x.nodes : []).filter((n) => n.stuck).map((n) => ({ ...n, pool: x.name })));
  return (<>
    <RunSummary rec={rec} />
    {!ex.completedAt && <div className="upa-steps" style={{ borderRadius: 10, marginBottom: 8 }}>{PHASES.map(([k, l], i) => <div key={k} className={`upa-step${i < cur || ex.phase === "complete" ? " done" : i === cur ? " cur" : ""}`}><i>{i < cur || ex.phase === "complete" ? "✓" : i + 1}</i>{l}</div>)}</div>}
    {ex.held && (
      <div className="upa-blk bad"><b>Held · {when(ex.held.at)} by {ex.held.by}</b><div className="upa-muted">{ex.held.reason || "no reason given"} — worker pools paused: the node in progress finishes, no further reboots</div>
        <div className="upa-blk-a"><button className="upa-btn p" disabled={!!busy} onClick={() => post("resume", {}, "Resumed").catch(() => {})}>Resume</button></div></div>
    )}
    {ex.phase === "go-no-go" && ex.canaryResult && (
      <div className="upa-box"><div className="upa-k">Canary {ex.canaryResult.node} · go / no-go</div>
        <table className="upa-table"><tbody>{(ex.canaryResult.rows || []).map((r) => <tr key={r.check}><td>{r.check}</td><td>{/^\d{4}-\d\d-\d\dT/.test(r.detail || "") ? when(r.detail) : r.detail}</td><td><span className={`upa-st ${r.ok ? "ok" : "bad"}`}>{r.ok ? "✓" : "✕"}</span></td></tr>)}</tbody></table>
        <div className="upa-blk-a"><button className="upa-btn p" disabled={!!busy || !!ex.held && !ex.canaryResult.ok} onClick={() => post("go", {}, "Continuing with the worker pools").catch(() => {})}>Go — continue the worker pools</button>{!ex.held && <button className="upa-btn" disabled={!!busy} onClick={() => post("hold", { reason: "Canary review" }, "Held").catch(() => {})}>Hold</button>}</div>
      </div>
    )}
    <div className="upa-box"><div className="upa-k">Progress {p.at ? `· ${when(p.at)}` : ""}</div>
      <div className="upa-bar"><i className="ok" style={{ width: `${p.percent || 0}%` }} /></div>
      <div className="upa-muted" style={{ marginTop: 5 }}>{p.message}{p.operators ? ` · operators ${p.operators.updated}/${p.operators.total} on ${rec.targetVersion}` : ""}</div>
      {Array.isArray(ex.steps) && ex.steps.length > 0 && <details style={{ marginTop: 6 }}><summary className="upa-muted">Start steps ({ex.steps.length})</summary><ul className="upa-ol">{ex.steps.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}
      {p.operators?.degraded?.length > 0 && <div className="upa-muted">Degraded operators: {p.operators.degraded.join(", ")}</div>}
    </div>
    {(Array.isArray(p.pools) ? p.pools : []).filter((x) => x.machines > 0).sort((a, b) => (a.name === "master" ? 1 : 0) - (b.name === "master" ? 1 : 0)).map((pool) => <div key={pool.name} className="upa-box"><NodeTimeline pool={pool} canary={ex.canary?.node} /></div>)}
    {stuckNodes.map((n) => (
      <div key={n.name} className="upa-box"><div className="upa-k">Why {n.name} waits · {n.since} min</div>{(n.reasons || []).map((r) => <ReasonRow key={r.id} r={r} run={runFix} disabled={!!ex.completedAt} />)}</div>
    ))}
    {!ex.completedAt && !ex.held && ex.phase !== "go-no-go" && <button className="upa-btn upa-risk-btn" disabled={!!busy} onClick={() => { const reason = window.prompt("Hold: pause the worker pools — the node in progress finishes, no further reboots. Reason:", ""); if (reason !== null) post("hold", { reason }, "Held").catch(() => {}); }}>Hold the upgrade</button>}
    {ex.completedAt && !rec.validation?.done && <button className="upa-btn p" disabled={!!busy} onClick={() => post("validate", {}, "Post-upgrade check done").catch(() => {})}>{busy ? "Checking…" : "Run post-upgrade check and undo temporary changes"}</button>}
    {rec.validation?.done && (
      <div className="upa-box"><div className="upa-k">After the upgrade, compared with before</div>
        <table className="upa-table"><thead><tr><th>Check</th><th>Before</th><th>After</th><th></th></tr></thead><tbody>{rec.validation.rows.map((r) => <tr key={r.check}><td>{r.check}{r.detail ? <div className="upa-muted">{r.detail}</div> : null}</td><td>{r.before}</td><td>{r.after}</td><td><span className={`upa-st ${r.result === "worse" ? "bad" : "ok"}`}>{r.result === "worse" ? "worse" : "✓"}</span></td></tr>)}</tbody></table>
        {rec.validation.restored?.length > 0 && <div className="upa-muted">Temporary changes undone: {rec.validation.restored.map((r) => `${r.ok ? "✓" : "✕"} ${r.text}`).join(" · ")}</div>}
        {rec.change?.number && <div className="upa-muted">Results added to {rec.change.number} with the report attached.</div>}
      </div>
    )}
  </>);
}
