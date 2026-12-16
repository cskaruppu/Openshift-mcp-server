import { useEffect, useState, useCallback } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

/*
 * Node rollouts in AI Chat: any node pool roll (upgrade, KubeletConfig,
 * MachineConfig, CA or pull secret), node by node, with why a node waits and
 * the fix. NodeTimeline and ReasonRow are shared with the upgrade Progress tab.
 */

const when = (iso) => { try { return new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); } catch { return iso || ""; } };
const hm = (iso) => { try { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
export const openRollout = (id) => window.dispatchEvent(new CustomEvent("rol:open", { detail: { id } }));
const changed = () => window.dispatchEvent(new CustomEvent("rol:changed"));

async function call(path, cluster, method = "GET", body) {
  const r = await fetch(clusterUrl(path, cluster), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

const STEPS = [["cordon", "Cordon"], ["drain", "Drain"], ["reboot", "Reboot"], ["ready", "Ready"], ["pods", "Pods back"]];
function bars(n) {
  // cordon, drain, reboot, ready, pods
  const s = { cordon: "", drain: "", reboot: "", ready: "", pods: "" };
  const stuck = n.stuck ? "st" : "now";
  if (n.phase === "done") return ["ok", "ok", "ok", "ok", n.pods.total === 0 || n.pods.ready >= n.pods.total ? "ok" : "now"];
  if (n.phase === "waiting") return ["", "", "", "", ""];
  if (n.phase === "updating") return [stuck, "", "", "", ""];
  if (n.phase === "draining" || n.phase === "degraded") return ["ok", stuck, "", "", ""];
  if (n.phase === "drained") return ["ok", "ok", stuck, "", ""];
  if (n.phase === "rebooting") return ["ok", "ok", stuck, "", ""];
  return Object.values(s);
}

/** Node-by-node timeline for one pool. */
export function NodeTimeline({ pool, canary }) {
  if (!pool) return null;
  // Records saved before the node timeline existed have pool counts only.
  if (!Array.isArray(pool.nodes)) {
    return <div className="upa-muted">{pool.name} pool · {pool.updated ?? 0} / {pool.machines ?? 0} nodes updated{pool.paused ? " · paused" : ""}{pool.degraded ? " · degraded" : ""} — node detail appears at the next refresh</div>;
  }
  return (
    <div>
      <div className="upa-k">{pool.name} pool · {pool.updated} / {pool.machines}{pool.paused ? " · paused" : ""}{pool.degraded ? ` · degraded: ${pool.degraded}` : ""} · usual ~{pool.usualMin} min per node</div>
      <div className="rol-tl">
        <div className="h">Node</div>{STEPS.map(([k, l]) => <div key={k} className="h">{l}</div>)}<div className="h">Time</div>
        {pool.nodes.map((n0) => {
          const n = { ...n0, times: n0.times || {}, pods: n0.pods || { ready: 0, total: 0, blocking: 0 } };
          const b = bars(n);
          const waiting = n.phase === "waiting";
          return [
            <div key={`${n.name}-n`} className="c"><span className={`rol-dot ${n.stuck ? "bad" : n.phase === "done" ? "ok" : waiting ? "" : "info"}`} />{n.stuck ? <b>{n.name}</b> : n.name}{canary === n.name && <div><span className="upa-pill info">canary</span></div>}</div>,
            ...(waiting
              ? [<div key={`${n.name}-w`} className="c upa-muted" style={{ gridColumn: "span 5" }}>waiting · {n.pods.total} pods to move</div>]
              : b.map((x, i) => <div key={`${n.name}-${i}`} className="c"><div className={`rol-bar ${x}`} />{i === 0 && n.times.cordonedAt ? <span className="upa-muted">{hm(n.times.cordonedAt)}</span> : i === 3 && n.times.readyAt ? <span className="upa-muted">{hm(n.times.readyAt)}</span> : i === 4 && n.phase === "done" ? <span className="upa-muted">{n.pods.ready}/{n.pods.total}</span> : null}</div>)),
            <div key={`${n.name}-t`} className={`c${n.stuck ? " bad" : ""}`}>{n.phase === "done" ? (n.times.minutes ? `${n.times.minutes} min` : "✓") : waiting ? "—" : n.since != null ? `${n.since} min${n.stuck ? "+" : ""}` : "…"}</div>,
          ];
        })}
      </div>
    </div>
  );
}

/** One stuck reason with its fix (dry run first, then apply). `run(reason, {dryRun, alt})` calls the right endpoint. */
export function ReasonRow({ r, run, disabled }) {
  const [busy, setBusy] = useState(false);
  const [pv, setPv] = useState(null);
  const go = async (opts) => {
    setBusy(true);
    try {
      const d = await run(r, opts);
      if (opts.dryRun) setPv({ ok: true, text: d.output, alt: !!opts.alt }); else { setPv(null); showToast("Applied — recorded as a temporary change", "ok"); }
    } catch (e) { if (opts.dryRun) setPv({ ok: false, text: e.message }); else showToast(e.message, "error"); } finally { setBusy(false); }
  };
  const f = r.fix || {};
  return (
    <div className={`upa-blk ${r.severity === "blocker" ? "bad" : "warn"}`}>
      <div className="upa-blk-h"><b>{r.severity === "blocker" ? "✕" : "!"} {r.title}</b><span className="upa-pill">{r.kind}</span></div>
      <div className="upa-muted">{r.detail}</div>
      {r.recommendation && <div className="upa-rec"><b>Recommended:</b> {r.recommendation}</div>}
      {pv && <pre className={`upa-term${pv.ok ? "" : " bad"}`}>{`# dry run — nothing applied yet\n${pv.ok ? "✓ " : "✕ "}${pv.text}`}</pre>}
      {!disabled && <div className="upa-blk-a">
        {f.op && (pv?.ok && !pv.alt
          ? <button className="upa-btn p" disabled={busy} onClick={() => go({ dryRun: false })}>{busy ? "Applying…" : "Apply for the rollout"}</button>
          : <button className="upa-btn p" disabled={busy} onClick={() => go({ dryRun: true })}>{busy ? "Checking…" : `${f.label} · dry run`}</button>)}
        {r.alt?.op && r.alt.mode !== "admin" && (pv?.ok && pv.alt
          ? <button className="upa-btn" disabled={busy} onClick={() => go({ dryRun: false, alt: true })}>Apply: {r.alt.label}</button>
          : <button className="upa-btn" disabled={busy} onClick={() => go({ dryRun: true, alt: true })}>{r.alt.label} · dry run</button>)}
        {r.alt?.mode === "admin" && <button className="upa-btn upa-risk-btn" disabled={busy} onClick={() => window.confirm(`${r.alt.label.replace("…", "")} ${r.pod || ""}? Administrators only; its cleanup will not run.`) && go({ dryRun: false, alt: true })}>{r.alt.label}</button>}
        {f.mode === "guided" && <details className="upa-guided"><summary>Open guided steps</summary><ol className="upa-ol">{(f.steps || []).map((x, i) => <li key={i}><code>{x}</code></li>)}</ol></details>}
      </div>}
      {f.restore && <div className="upa-muted">Temporary: {f.restore}</div>}
    </div>
  );
}

function useRollout(id, cluster) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const load = useCallback(() => (id ? call(`/api/rollouts/${id}`, cluster).then((d) => { setR(d); setErr(null); }).catch((e) => setErr(e.message)) : null), [id, cluster]);
  useEffect(() => { load(); const on = () => load(); window.addEventListener("rol:changed", on); return () => window.removeEventListener("rol:changed", on); }, [load]);
  useEffect(() => { if (!r || r.status === "done") return undefined; const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load, r?.status]);
  return { r, err, setR, reload: load };
}

const STATUS = { running: ["info", "rolling"], stuck: ["bad", "stuck"], held: ["warn", "held"], done: ["ok", "done"] };

function useRolloutActions(r, cluster, setR) {
  const [busy, setBusy] = useState(null);
  const hold = async () => {
    const reason = window.prompt("Hold the pool: the node in progress finishes, no further node reboots. Reason:", "");
    if (reason === null) return;
    setBusy("hold");
    try { setR(await call(`/api/rollouts/${r.id}/hold`, cluster, "POST", { reason })); changed(); showToast("Pool held", "ok"); } catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const resume = async () => {
    setBusy("resume");
    try { setR(await call(`/api/rollouts/${r.id}/resume`, cluster, "POST", {})); changed(); showToast("Pool resumed", "ok"); } catch (e) { showToast(e.message, "error"); } finally { setBusy(null); }
  };
  const fix = async (reason, { dryRun, alt }) => {
    const d = await call(`/api/rollouts/${r.id}/fix`, cluster, "POST", { reasonId: reason.id, dryRun, alt });
    if (!dryRun) { setR(d); changed(); }
    return d;
  };
  return { busy, hold, resume, fix };
}

/** The card in the conversation. */
export function RolloutCard({ data, cluster }) {
  const { r, err, setR } = useRollout(data?.id, cluster);
  const act = useRolloutActions(r || {}, cluster, setR);
  if (err && !r) return <div className="upa-card"><div className="upa-muted" style={{ padding: 14 }}>Could not load {data?.id}: {err}</div></div>;
  if (!r) return <div className="upa-card"><div className="upa-muted" style={{ padding: 14 }}>Loading {data?.id}…</div></div>;
  const pool = r.view?.pools?.[0];
  const stuck = Array.isArray(pool?.nodes) ? pool.nodes.find((n) => n.stuck) : null;
  const [tone, label] = STATUS[r.status] || ["", r.status];
  return (
    <div className="upa-card">
      <div className="upa-card-h"><span className="ttl">Node rollout · {r.pool} pool</span><span className="upa-pill info">{r.trigger?.kind} {r.trigger?.name}</span><span className={`upa-pill ${tone}`}>{label}</span><span className="upa-id">{r.id} · {when(r.startedAt)}</span></div>
      <div className="upa-muted" style={{ padding: "8px 14px" }}>{r.trigger?.detail ? `${r.trigger.detail} · ` : ""}{r.trigger?.changedVia ? `changed via ${r.trigger.changedVia} · ` : ""}every node is cordoned, drained and rebooted, one at a time{r.upgradeId ? ` · part of upgrade ${r.upgradeId}` : ""}</div>
      <div className={`upa-verdict ${r.status === "stuck" ? "bad" : r.status === "done" ? "ok" : "warn"}`}>
        <div className="upa-score" style={{ fontSize: ".82rem" }}>{pool?.updated ?? 0}/{pool?.machines ?? 0}</div>
        <div><b>{r.status === "done" ? `Done — every node on the new config` : stuck ? `${stuck.name} ${stuck.phase === "rebooting" ? "not back after reboot" : "draining"} for ${stuck.since} min — ${stuck.reasons?.length || 0} reason${stuck.reasons?.length === 1 ? "" : "s"}` : r.status === "held" ? `Held by ${r.held?.by}${r.held?.reason ? `: ${r.held.reason}` : ""}` : "Rolling"}</b>
          <p>Usual time per node on this pool: ~{pool?.usualMin} min{stuck ? " · the other nodes wait behind it" : ""}</p></div>
      </div>
      {stuck && <div className="upa-body">{(stuck.reasons || []).slice(0, 2).map((x) => <ReasonRow key={x.id} r={x} run={act.fix} />)}{(stuck.reasons || []).length > 2 && <button className="upa-link" onClick={() => openRollout(r.id)}>+{stuck.reasons.length - 2} more</button>}</div>}
      <div className="upa-foot">
        <button className="upa-btn p" onClick={() => openRollout(r.id)}>Open details</button>
        {r.status !== "done" && (r.status === "held" ? <button className="upa-btn" disabled={!!act.busy} onClick={act.resume}>Resume</button> : <button className="upa-btn upa-risk-btn" disabled={!!act.busy} onClick={act.hold}>Hold the pool</button>)}
        {r.incident?.number && <span className="upa-pill warn">{r.incident.number} raised — linked</span>}
        <span className="upa-meta">checked every minute</span>
      </div>
    </div>
  );
}

/** Details beside the chat. */
export function RolloutPanel({ id, cluster, onClose }) {
  const { r, err, setR } = useRollout(id, cluster);
  const act = useRolloutActions(r || {}, cluster, setR);
  const [tab, setTab] = useState("nodes");
  useEffect(() => setTab("nodes"), [id]);
  const pool = r?.view?.pools?.[0];
  const reasons = (Array.isArray(pool?.nodes) ? pool.nodes : []).flatMap((n) => (n.reasons || []).map((x) => ({ ...x, node: n.name })));
  const [tone, label] = r ? STATUS[r.status] || ["", r.status] : ["", ""];
  return (
    <aside className="upa-panel" aria-label="Node rollout">
      <div className="upa-ph">
        <div className="row"><b>Node rollout</b>{r && <span className={`upa-pill ${tone}`}>{label}</span>}<button className="upa-x" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="m">{id}{r ? ` · ${r.pool} · ${r.trigger?.kind} ${r.trigger?.name}` : ""}</div>
      </div>
      <div className="upa-tabs">{[["nodes", "Nodes"], ["stuck", `Stuck ${reasons.length}`], ["changes", "Changes"], ["history", "History"]].map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      <div className="upa-pb">
        {!r && <div className="upa-muted">{err ? `Could not load: ${err}` : "Loading…"}</div>}
        {r && tab === "nodes" && (<>
          <NodeTimeline pool={pool} />
          <div className="upa-box" style={{ marginTop: 10 }}><div className="upa-k">What started it</div><div className="upa-muted">{r.trigger?.kind} <b>{r.trigger?.name}</b>{r.trigger?.detail ? ` — ${r.trigger.detail}` : ""}{r.trigger?.changedVia ? ` · changed via ${r.trigger.changedVia}` : ""}{r.trigger?.at ? ` · ${when(r.trigger.at)}` : ""}</div><div className="upa-muted">{r.fromConfig} → {r.toConfig}</div></div>
        </>)}
        {r && tab === "stuck" && (reasons.length ? reasons.map((x) => <ReasonRow key={x.id} r={x} run={act.fix} disabled={r.status === "done"} />) : <div className="upa-muted">No node is waiting longer than usual.</div>)}
        {r && tab === "changes" && ((r.windowChanges || []).length ? r.windowChanges.map((w, i) => <div key={i} className="upa-box"><div className="upa-muted">{w.op.op} {w.op.namespace ? `${w.op.namespace}/` : ""}{w.op.name}{w.op.resource ? ` ${w.op.resource} → ${w.op.value}` : ""}{w.op.replicas ? ` → ${w.op.replicas} replicas` : ""} · applied {when(w.appliedAt)} by {w.by} · {w.restoredAt ? `restored ${when(w.restoredAt)}` : "restored when the pool is done"}</div></div>) : <div className="upa-muted">No temporary changes.</div>)}
        {r && tab === "history" && <table className="upa-table"><tbody>{[...(r.history || [])].reverse().map((h, i) => <tr key={i}><td className="upa-muted" style={{ whiteSpace: "nowrap" }}>{when(h.at)}</td><td>{h.text}</td></tr>)}</tbody></table>}
      </div>
      {r && r.status !== "done" && (
        <div className="upa-pf">
          {r.status === "held" ? <button className="upa-btn p" disabled={!!act.busy} onClick={act.resume}>Resume</button> : <button className="upa-btn upa-risk-btn" disabled={!!act.busy} onClick={act.hold}>Hold the pool</button>}
          {r.incident?.number && <span className="upa-pill warn">{r.incident.number} — linked incident</span>}
        </div>
      )}
    </aside>
  );
}

/** "Node rollouts" in the chat sidebar. */
export function RolloutSidebar({ cluster, activeId }) {
  const [list, setList] = useState([]);
  const load = useCallback(() => call("/api/rollouts", cluster).then((d) => setList((d.rollouts || []).slice(0, 8))).catch(() => setList([])), [cluster]);
  useEffect(() => { load(); const t = setInterval(load, 60_000); window.addEventListener("rol:changed", load); return () => { clearInterval(t); window.removeEventListener("rol:changed", load); }; }, [load]);
  if (!list.length) return null;
  return (
    <div className="upa-side">
      <div className="ac-hist-label">Node rollouts</div>
      {list.map((r) => {
        const [tone, label] = STATUS[r.status] || ["", r.status];
        return (
          <div key={r.id} role="button" tabIndex={0} className={`upa-si${r.id === activeId ? " on" : ""}`} onClick={() => openRollout(r.id)} onKeyDown={(e) => e.key === "Enter" && openRollout(r.id)}>
            <div className="upa-si-row"><span className={`upa-dot ${tone === "bad" ? "bad" : tone === "ok" ? "ok" : "warn"}`} /><b>{r.id.replace(/^ROL-\d{4}-/, "ROL-")}</b>&nbsp;· {r.pool} {r.updated}/{r.machines} <span className={`upa-pill ${tone}`} style={{ marginLeft: "auto" }}>{label}</span></div>
            <span className="m">{r.trigger?.kind} {r.trigger?.name}{r.stuckNode ? ` · ${r.stuckNode} ${r.stuckMin} min` : ""}</span>
          </div>
        );
      })}
    </div>
  );
}
