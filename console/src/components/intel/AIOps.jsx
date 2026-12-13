import { useState } from "react";
import { clusterUrl } from "../../api/client";

// AI Intelligence → "AI Operations" layout: one path from signal to resolution
// (detect → diagnose → decide → fix → verify), four destinations instead of
// ten tabs, and the manager's view (noise, service levels, prevention,
// autonomy) beside the work. Pure presentation: the data and actions come from
// IntelligenceView, which renders the existing sections underneath.

const num = (n) => (n == null ? "—" : Number(n).toLocaleString());

export const OPS_TABS = [
  { key: "needs", label: "Needs you", hint: "now", title: "What needs a decision right now" },
  { key: "incidents", label: "Incidents", hint: "past", title: "What happened, why, and how it was fixed" },
  { key: "prevent", label: "Prevent", hint: "future", title: "What is likely to go wrong before it happens" },
  { key: "automation", label: "Automation", hint: "rules", title: "What the AI may do on its own, and how well it is doing" },
];

// Each tab's pages (the list on the left) and, where a page groups related
// views, its inner tabs. Every view lives in exactly one place.
export const OPS_SUBS = {
  needs: [],
  incidents: [
    { key: "all", label: "All incidents", inner: [
      { key: "list", label: "Incidents", tab: "allincidents" },
      { key: "fixes", label: "Fixes applied", tab: "autodetect", sub: "history" },
      { key: "register", label: "ServiceNow register", tab: "incidents" },
    ] },
    { key: "recurring", label: "Recurring problems", tab: "recurring" },
    { key: "signals", label: "Signals", inner: [
      { key: "alerts", label: "Alerts & AI insights", tab: "insights" },
      { key: "active", label: "Detected now", tab: "autodetect", sub: "active" },
      { key: "changes", label: "Cluster changes", tab: "timeline" },
      { key: "cross", label: "Seen on other clusters", tab: "correlation" },
    ] },
  ],
  prevent: [
    { key: "comingup", label: "Coming up", tab: "comingup" },
    { key: "changerisk", label: "Change risk", tab: "changerisk" },
    { key: "slo", label: "Service levels", tab: "slo" },
  ],
  automation: [
    { key: "autorem", label: "Auto-remediation", inner: [
      { key: "policy", label: "Policy", tab: "autoremediation" },
      { key: "detection", label: "Detection & tickets", tab: "autodetect", sub: "policy" },
      { key: "learning", label: "Learning loop", tab: "learning" },
      { key: "precheck", label: "Pre-deployment checks", tab: "precheck" },
    ] },
    { key: "rcaengine", label: "Root cause engine", tab: "rcaengine" },
    { key: "rules", label: "Playbooks & rules", inner: [
      { key: "rules", label: "Automation rules", tab: "rules" },
      { key: "playbook", label: "Playbooks", tab: "playbook" },
      { key: "kb", label: "Knowledge base", tab: "kb" },
      { key: "sop", label: "SOP library", tab: "soplibrary" },
    ] },
    { key: "performance", label: "Performance", inner: [
      { key: "overview", label: "Overview", tab: "performance" },
      { key: "quality", label: "AI accuracy", tab: "quality" },
      { key: "agents", label: "Agent network", tab: "agents" },
    ] },
  ],
};

/** The page and inner tab a (tab, sub, inner) choice resolves to. */
export function resolveOps(tab, sub, inner) {
  const subs = OPS_SUBS[tab] || [];
  const s = subs.find((x) => x.key === sub) || subs[0] || null;
  const i = s?.inner ? (s.inner.find((x) => x.key === inner) || s.inner[0]) : null;
  const target = i || s;
  return { sub: s?.key || null, inner: i?.key || null, tab: target?.tab || "autodetect", autoSub: tab === "needs" || !target ? "needs" : target.sub || null };
}

/** AI Intelligence header: title, cluster, status and the 4 tabs. */
export function OpsHeader({ cluster, counts, monitoring, autoAct, opsTab, onTab, onRefresh, onFreshStart }) {
  return (
    <div className="ai2-head">
      <div className="ai2-top">
        <h2>AI Intelligence</h2>
        <span className="ai2-cl">{cluster === "local" ? "This cluster" : cluster}</span>
        <span className="ai2-sp" />
        <span className="ai2-st"><span className={"aio-dot " + (monitoring ? "on" : "off")} />{monitoring ? "Watching · every 60 s" : "Monitoring off"}</span>
        <span className="ai2-st">{autoAct ? "Tickets automatic · fixes need approval" : "Shadow mode"}</span>
        <button className="vc-btn ghost sm" onClick={onRefresh}>Refresh</button>
        {onFreshStart && <button className="vc-btn ghost sm" onClick={onFreshStart} title="Archive this cluster's incidents up to now and count again from now">Start fresh…</button>}
      </div>
      <div className="ai2-tabs" role="tablist" aria-label="AI Intelligence">
        {OPS_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={opsTab === t.key} className={opsTab === t.key ? "on" : ""} onClick={() => onTab(t.key)} title={t.title}>
            {t.label}
            {counts[t.key] ? <span className={"ai2-cnt " + t.key}>{num(counts[t.key])}</span> : null}
            <span className="ai2-hint">· {t.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The pages of a tab, on the left. */
export function OpsRail({ opsTab, opsSub, counts = {}, onSub }) {
  const subs = OPS_SUBS[opsTab] || [];
  if (!subs.length) return null;
  return (
    <nav className="ai2-rail" aria-label="Pages">
      {subs.map((s) => (
        <button key={s.key} className={opsSub === s.key ? "on" : ""} aria-current={opsSub === s.key ? "page" : undefined} onClick={() => onSub(s.key)}>
          <span>{s.label}</span>{counts[s.key] != null && <small>{counts[s.key]}</small>}
        </button>
      ))}
    </nav>
  );
}

/** Inner tabs of a page that groups related views. */
export function OpsInner({ opsTab, opsSub, opsInner, onInner }) {
  const s = (OPS_SUBS[opsTab] || []).find((x) => x.key === opsSub);
  if (!s?.inner) return null;
  return (
    <div className="ai2-inner" role="tablist" aria-label={s.label}>
      {s.inner.map((i) => <button key={i.key} role="tab" aria-selected={opsInner === i.key} className={opsInner === i.key ? "on" : ""} onClick={() => onInner(i.key)}>{i.label}</button>)}
    </div>
  );
}

export function OpsSide({ funnel, levels, predictions, autonomy, onPrevent, onAutomation }) {
  const top = Math.max(1, funnel[0]?.value || 1);
  const quiet = funnel[0]?.value ? Math.max(0, Math.round((1 - (funnel[funnel.length - 1].value || 0) / funnel[0].value) * 100)) : null;
  return (
    <aside className="aio-side">
      <div className="aio-card">
        <div className="aio-lbl">Noise reduction <span>now</span></div>
        <div className="aio-big">{quiet == null ? "—" : `${quiet}%`}<span>of signals never needed a person</span></div>
        <div className="aio-funnel">
          {funnel.map((f, i) => (
            <div key={f.label} className="aio-fr"><span>{f.label}</span><i className={`l${i}`} style={{ width: `${Math.max(2, Math.round(((f.value || 0) / top) * 100))}%` }} /><b>{num(f.value)}</b></div>
          ))}
        </div>
      </div>
      <div className="aio-card">
        <div className="aio-lbl">Service levels <span>last 30 days</span></div>
        <dl className="aio-kv">{levels.map((l) => <div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl>
      </div>
      <div className="aio-card">
        <div className="aio-lbl">Prevent <button className="aio-link" onClick={onPrevent}>All predictions</button></div>
        {predictions.length ? predictions.slice(0, 3).map((p, i) => (
          <div key={i} className="aio-pi"><span className={"aio-ic " + (p.tone || "w")}>{p.tone === "i" ? "i" : "!"}</span><div>{p.title}<small>{p.sub}</small></div></div>
        )) : <p className="aio-muted">Nothing predicted to break. Predictions run on usage trends and capacity.</p>}
      </div>
      <div className="aio-card">
        <div className="aio-lbl">Automation <button className="aio-link" onClick={onAutomation}>Change</button></div>
        <div className="aio-aut">{autonomy.map((a) => <div key={a.label}><span>{a.label}</span><span className={"aio-lv " + a.level}>{{ auto: "Automatic", approve: "Approval", off: "Off", never: "Never" }[a.level]}</span></div>)}</div>
      </div>
    </aside>
  );
}

// Incident register clean-up: preview what would be closed (duplicates of a
// newer open record, and records with no activity for N days), then close.

export function RegisterCleanup({ cluster, open, shown, canAdmin, onDone }) {
  const [openPanel, setOpenPanel] = useState(false);
  const [days, setDays] = useState(7);
  const [dup, setDup] = useState(true);
  const all = false; // AI Intelligence is one cluster's section
  const [pv, setPv] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);
  const q = (d = days, du = dup, a = all) => `/api/incidents/cleanup?olderThanDays=${d}&duplicates=${du}${a ? "&cluster=all" : ""}`;
  const preview = async (d = days, du = dup, a = all) => {
    setBusy(true); setErr(null); setDone(null);
    try {
      const r = await fetch(a ? q(d, du, a) : clusterUrl(q(d, du, a), cluster), { credentials: "same-origin", headers: { Accept: "application/json" } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Preview failed (${r.status})`);
      setPv(j);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const run = async () => {
    if (!pv?.toClose) return;
    if (!window.confirm(`Close ${pv.toClose.toLocaleString()} incident records${all ? " on every cluster" : ""}?\n\n${pv.duplicates} duplicates of a newer open record and ${pv.stale} with no activity for ${days}+ days. ${pv.keep.toLocaleString()} stay open.\n\nThe records are kept as closed, with a note; ServiceNow is not changed.`)) return;
    setBusy(true); setErr(null);
    try {
      const r = await fetch(all ? q() : clusterUrl(q(), cluster), { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ olderThanDays: days, duplicates: dup, ...(all ? { cluster: "all" } : {}) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Clean-up failed (${r.status})`);
      setDone(j); setPv(null); onDone?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="aio-note aio-clean">
      <div className="aio-clean-h">
        <span>Showing the newest {shown} of <b>{Number(open || 0).toLocaleString()}</b> open incident records. Most old ones are duplicates or have had no activity for a long time.</span>
        <button className="aio-btn" onClick={() => { setOpenPanel((v) => !v); if (!pv) preview(); }}>{openPanel ? "Hide clean-up" : "Clean up the register…"}</button>
      </div>
      {openPanel && (
        <div className="aio-clean-b">
          <div className="aio-clean-opts">
            <label>Close records with no activity for
              <select value={days} onChange={(e) => { const d = Number(e.target.value); setDays(d); preview(d); }}>{[3, 7, 14, 30, 90].map((d) => <option key={d} value={d}>{d} days</option>)}</select>
            </label>
            <label><input type="checkbox" checked={dup} onChange={(e) => { setDup(e.target.checked); preview(days, e.target.checked); }} /> and duplicates of a newer open record (the newest stays open)</label>
          </div>
          {err && <div className="aio-err">{err}</div>}
          {busy && !pv && <div className="aio-muted">Reading the register…</div>}
          {pv && (<>
            <p className="aio-clean-sum"><b>{pv.toClose.toLocaleString()}</b> of {pv.open.toLocaleString()} open records would be closed: {pv.duplicates.toLocaleString()} duplicates, {pv.stale.toLocaleString()} with no activity for {days}+ days. <b>{pv.keep.toLocaleString()}</b> stay open.</p>
            {pv.groups.length > 0 && (
              <table className="aio-clean-t">
                <thead><tr><th>Raised by</th><th>Title</th><th>Records</th><th>Duplicates</th><th>Inactive</th><th>From – to</th></tr></thead>
                <tbody>{pv.groups.slice(0, 8).map((g, i) => <tr key={i}><td>{g.source}</td><td>{g.title}</td><td><b>{g.count}</b></td><td>{g.duplicates}</td><td>{g.stale}</td><td>{String(g.oldest).slice(0, 10)} – {String(g.newest).slice(0, 10)}</td></tr>)}</tbody>
              </table>
            )}
            <div className="aio-clean-a">
              <button className="aio-btn primary" disabled={!canAdmin || busy || !pv.toClose} title={canAdmin ? "" : "Needs the Admin role"} onClick={run}>{busy ? "Closing…" : `Close ${pv.toClose.toLocaleString()} records`}</button>
              <span className="aio-muted">Records are kept as closed with a note and a timeline entry, and recorded in the audit trail. ServiceNow tickets are not changed. Closed records older than 90 days are removed by the normal retention.</span>
            </div>
          </>)}
          {done && <p className="aio-ok">Closed {done.closed.toLocaleString()} records ({done.duplicates} duplicates, {done.stale} inactive). {done.keptOpen.toLocaleString()} remain open.</p>}
        </div>
      )}
    </div>
  );
}
