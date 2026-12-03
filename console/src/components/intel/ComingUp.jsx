import { useEffect, useMemo, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

// Prevent → Coming up: what is likely to go wrong on this cluster before it
// does, with why (the signals that agree), how sure, and how to prevent it.

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const WINDOWS = [["hour", "Next hour"], ["h6", "1 – 6 h"], ["h24", "6 – 24 h"], ["later", "Later"]];
const KINDS = { memory: "Memory", storage: "Storage", restarts: "Restarts", errors: "Errors", alert: "Alerts", capacity: "Capacity", certificate: "Certificates" };
const tone = (p) => (p.hours != null && p.hours <= 1 ? "now" : p.kind === "storage" || p.kind === "capacity" ? "amber" : p.kind === "certificate" ? "grey" : "violet");
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");

/** Measured series, the limit and the projection to it. */
function TrendChart({ p }) {
  const [hover, setHover] = useState(null);
  const s = p.series || [];
  if (s.length < 2) return <p className="gr-muted">No trend to draw.</p>;
  const W = 600, Hh = 180, pad = { l: 44, r: 12, t: 14, b: 22 };
  const t0 = s[0][0], tNow = s.at(-1)[0], tEnd = p.etaAt ? Math.max(tNow, Date.parse(p.etaAt)) : tNow;
  const span = Math.max(1, tEnd - t0);
  const maxV = Math.max(p.limit || 0, ...s.map(([, v]) => v)) * 1.08, minV = Math.min(...s.map(([, v]) => v)) * 0.9;
  const x = (t) => pad.l + ((t - t0) / span) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - minV) / Math.max(1e-9, maxV - minV)) * (Hh - pad.t - pad.b);
  const pts = s.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const ticks = [minV, (minV + maxV) / 2, maxV].map((v) => Math.round(v));
  return (
    <svg viewBox={`0 0 ${W} ${Hh}`} width="100%" height={Hh} role="img" aria-label={`${p.kind} trend with projection`}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const tx = t0 + (((e.clientX - r.left) / r.width) * W - pad.l) / (W - pad.l - pad.r) * span; let best = s[0]; for (const q of s) if (Math.abs(q[0] - tx) < Math.abs(best[0] - tx)) best = q; setHover(best); }}>
      {ticks.map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="cu-grid" /><text x={pad.l - 6} y={y(v) + 4} textAnchor="end" className="cu-ax">{v}</text></g>)}
      {p.limit != null && <><line x1={pad.l} x2={W - pad.r} y1={y(p.limit)} y2={y(p.limit)} className="cu-limit" /><text x={pad.l + 4} y={y(p.limit) + 14} className="cu-limit-t">limit {p.limit} {p.unit}</text></>}
      <polyline points={pts} className="cu-line" />
      {p.etaAt && p.limit != null && <><line x1={x(tNow)} y1={y(s.at(-1)[1])} x2={x(tEnd)} y2={y(p.limit)} className="cu-proj" /><circle cx={x(tEnd)} cy={y(p.limit)} r="5" className="cu-hit" /><text x={x(tEnd) - 4} y={y(p.limit) - 9} textAnchor="end" className="cu-limit-t">≈ {clock(p.etaAt)}</text></>}
      <line x1={x(tNow)} x2={x(tNow)} y1={pad.t} y2={Hh - pad.b} className="cu-now" /><text x={x(tNow)} y={Hh - 6} textAnchor="middle" className="cu-ax">now</text>
      {hover && <g><line x1={x(hover[0])} x2={x(hover[0])} y1={pad.t} y2={Hh - pad.b} className="cu-cross" /><circle cx={x(hover[0])} cy={y(hover[1])} r="4" className="cu-dot" />
        <rect x={Math.min(W - 130, x(hover[0]) + 8)} y={pad.t} width="120" height="22" rx="5" className="cu-tip" /><text x={Math.min(W - 130, x(hover[0]) + 8) + 8} y={pad.t + 15} className="cu-tip-t">{clock(new Date(hover[0]).toISOString())} · {hover[1]} {p.unit}</text></g>}
    </svg>
  );
}

function Details({ p, busy, onAct }) {
  return (
    <div className="cu-det">
      <div className="cu-det-g">
        <section className="vc-card">
          <div className="ny-k">{p.metric ? `Measured · ${p.metric}` : "Measured"}</div>
          {p.series ? <TrendChart p={p} /> : <p className="ny-big">{p.detail}</p>}
        </section>
        <section className="vc-card">
          <div className="ny-k">Why we think so <span>{p.signals.length} signal{p.signals.length === 1 ? "" : "s"} agree · confidence {p.confidence}</span></div>
          <ol className="cu-sig">
            {p.signals.map((s, i) => <li key={i}><b>{s.label}</b> {s.text}<div className="gr-muted">{s.source}</div><span className={"cu-str " + s.strength}>{s.strength}</span></li>)}
          </ol>
        </section>
      </div>
      <div className="cu-det-g">
        <section className="vc-card">
          <div className="ny-k">Prevent it</div>
          <p className="ny-big"><b>{p.suggestion?.text}</b></p>
          {p.suggestion?.basis && <ul className="cu-basis">{p.suggestion.basis.map((b, i) => <li key={i}>{b}</li>)}</ul>}
          {p.suggestion?.canPrevent && <p className="gr-muted">Prevent now prepares the exact fix, runs a dry run, opens the ServiceNow ticket, applies it with your approval and verifies it. Undo stays available.</p>}
          <div className="kg-form" style={{ marginTop: 8 }}>
            {p.suggestion?.canPrevent && <button className="vc-btn primary sm" disabled={busy} onClick={() => onAct(p, "prevent")}>{busy ? "Preparing…" : "Prevent now"}</button>}
            <button className="vc-btn sm" onClick={() => onAct(p, "snooze", { hours: 4 })}>Snooze 4 h</button>
            <button className="vc-btn ghost sm" onClick={() => onAct(p, "dismiss")}>Not a problem</button>
          </div>
        </section>
        <section className="vc-card">
          <div className="ny-k">If nothing is done</div>
          <p className="ny-big">{p.etaAt ? `In about ${p.eta} (≈ ${clock(p.etaAt)}): ` : ""}{p.ifNothing}</p>
          {p.pastIncidents?.length > 0 && <p className="gr-muted">Before: {p.pastIncidents.map((x) => x.number || new Date(x.at).toLocaleDateString()).join(", ")}</p>}
        </section>
      </div>
    </div>
  );
}

export default function ComingUp({ cluster, onIncident, onChanged }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [win, setWin] = useState("soon");
  const [kind, setKind] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);
  const [loading, setLoading] = useState(false);
  const load = async (fresh = false) => {
    setLoading(true);
    try { setD(await call(clusterUrl(`/api/intelligence/forecast${fresh ? "?fresh=1" : ""}`, cluster))); setErr(null); } catch (e) { setErr(e.message); }
    setLoading(false);
  };
  useEffect(() => { setD(null); load(); const t = setInterval(() => load(), 120_000); return () => clearInterval(t); }, [cluster]);
  const act = async (p, action, extra = {}) => {
    if (action === "prevent" && !window.confirm(`Prevent: ${p.title}\n\n${p.suggestion?.text || ""}\n\nThe fix is prepared, dry-run and applied with your approval, then verified.`)) return;
    setBusy(p.id);
    try {
      const r = await call(clusterUrl("/api/intelligence/forecast/act", cluster), { method: "POST", body: { id: p.id, action, actor: "operator", ...extra } });
      showToast(action === "prevent" ? r.note : action === "snooze" ? "Snoozed for 4 h" : "Marked as not a problem — it counts against accuracy", "ok");
      if (action === "prevent" && r.sessionId) onIncident?.(r.sessionId);
      setOpen(null); await load(); onChanged?.();
    } catch (e) { showToast(e.message, "err"); }
    setBusy(null);
  };
  const list = useMemo(() => (d?.predictions || []).filter((p) => (win === "soon" ? p.soon : win === "all" ? true : p.window === win) && (!kind || p.kind === kind)), [d, win, kind]);
  const a = d?.accuracy;
  return (
    <div className="intel-section cu">
      <div className="cu-h">
        <div><div className="aq-title">Coming up</div>
          <div className="kg-note">What is likely to go wrong on this cluster before it happens. Measured from Prometheus and the cluster, checked against the incident history.</div></div>
        {a && <span className="gr-muted cu-acc">{a.preventedWeek} prevented this week · {a.pct != null ? `right ${a.pct}% (${a.right} of ${a.rated})` : "accuracy builds as predictions come true"}</span>}
        <button className="vc-btn ghost sm" disabled={loading} onClick={() => load(true)}>{loading ? "Checking…" : "Check now"}</button>
      </div>
      {err && <div className="aio-err">{err}</div>}
      {!d && !err && <div className="vgf-empty">Reading trends from Prometheus…</div>}
      {d && <>
        <div className="cu-wins" role="tablist" aria-label="When">
          <button role="tab" aria-selected={win === "soon"} className={win === "soon" ? "on" : ""} onClick={() => setWin("soon")}><b>{d.counts.soon}</b><span>Act on now</span><small>next {d.settings.soonHours} h · confidence {d.settings.minConfidence}+ · 2 signals</small></button>
          {WINDOWS.map(([k, l]) => <button key={k} role="tab" aria-selected={win === k} className={win === k ? "on" : ""} onClick={() => setWin(k)}><b>{d.counts.byWindow[k]}</b><span>{l}</span></button>)}
        </div>
        <div className="ist-flt" role="toolbar" aria-label="Type">
          <button className={"ist-chip" + (!kind ? " on" : "")} onClick={() => setKind(null)}>All types</button>
          {Object.entries(d.counts.byKind).map(([k, n]) => <button key={k} className={"ist-chip" + (kind === k ? " on" : "")} onClick={() => setKind(kind === k ? null : k)}>{KINDS[k] || k} {n}</button>)}
        </div>
        {!list.length && <div className="ny-calm"><b>{win === "soon" ? "Nothing to act on now." : "Nothing in this window."}</b><span>{d.counts.all ? `${d.counts.all} other prediction${d.counts.all === 1 ? "" : "s"} below the bar — see the other windows.` : "No trend on this cluster points to a problem."}</span></div>}
        {list.map((p) => (
          <article key={p.id} className={"cu-card " + tone(p)}>
            <div className="cu-row">
              <div className="cu-eta"><b>{p.hours == null ? "if a node fails" : p.hours <= 0 ? "now" : `in ${p.eta}`}</b><small>{p.what}</small></div>
              <div className="cu-main">
                <b className="cu-title">{p.title}</b>
                <div className="gr-muted">{p.detail}</div>
                <div className="cu-chips">{p.signals.map((s, i) => <span key={i} className={"cu-chip " + s.key}>{s.label}</span>)}</div>
              </div>
              <div className="cu-conf" title={`Confidence ${p.confidence} of 100`}><b>{p.confidence}</b><span className="cu-bar"><i style={{ width: `${p.confidence}%` }} /></span></div>
              <div className="cu-fix"><span>{p.suggestion?.text}</span></div>
              <div className="cu-act">
                {p.suggestion?.canPrevent && <button className="vc-btn primary sm" disabled={busy === p.id} onClick={() => act(p, "prevent")}>{busy === p.id ? "…" : "Prevent now"}</button>}
                <button className="vc-btn sm" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>{open === p.id ? "Hide" : "Details"}</button>
              </div>
            </div>
            {open === p.id && <Details p={p} busy={busy === p.id} onAct={act} />}
          </article>
        ))}
        {(d.hidden?.snoozed > 0 || d.hidden?.dismissed > 0 || d.errors?.length > 0) && (
          <p className="gr-muted cu-foot">{[d.hidden.snoozed && `${d.hidden.snoozed} snoozed`, d.hidden.dismissed && `${d.hidden.dismissed} marked not a problem`, d.errors?.length && `not measured: ${d.errors.map((e) => e.split(":")[0]).join(", ")}`].filter(Boolean).join(" · ")} · checked {clock(d.at)}</p>
        )}
      </>}
    </div>
  );
}
