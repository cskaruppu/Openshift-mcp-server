import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";
import { RcaButtons } from "./Insights";

// Zero-touch incident remediation, on top of the incident orchestrator:
//  - AutoRemediation: the policy page (mode, fix types and trust, gates, scope,
//    safety, proposals that a second person approves, versions, kill switch)
//  - RcaEvidence: the evidence-first RCA inside an approval-inbox card
//  - PolicyNote: why a fix was held, or that it ran on its own
//  - AutoFixed: the incidents fixed without a person, with Undo

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const ago = (iso) => { if (!iso) return "—"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const BASE = "/api/intelligence/auto-remediation";
const TRUST_LABEL = { shadow: "Shadow", suggest: "Suggest", auto: "Auto" };
const MODE_HELP = {
  off: "Nothing runs on its own. Every fix waits in the approval inbox.",
  shadow: "The policy decides, but nothing runs on its own: each decision is recorded so you can see what would have happened.",
  on: "Fixes at the Auto level run on their own when every gate passes. Everything else waits for approval.",
};
const GATES = [
  ["fix-type", "Fix type allowed and at the Auto level"],
  ["cluster", "Cluster in scope"],
  ["namespace", "Namespace opted in (label)"],
  ["system", "Never system namespaces"],
  ["data-class", "Never PCI / restricted data"],
  ["blast-radius", "Never Tier 1 services"],
  ["window", "Inside the change window for the risk"],
  ["freeze", "No change freeze"],
  ["major", "No major incident open"],
  ["rate", "Rate limit per cluster"],
  ["repeat", "Not fixed in the last day already"],
  ["breaker", "Circuit breaker (recent rollbacks)"],
  ["confidence", "RCA confidence above the minimum, claims verified"],
  ["limits", "Within the fix type's limits"],
  ["slo", "Error budget not burning"],
];
const clone = (o) => JSON.parse(JSON.stringify(o));

export default function AutoRemediation({ cluster = "local" }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [yaml, setYaml] = useState(null);
  const [note, setNote] = useState("");
  const [openDiff, setOpenDiff] = useState(null);
  const load = () => call(clusterUrl(BASE, cluster)).then((j) => { setD(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [cluster]);

  if (err) return <div className="intel-section"><div className="vgf-empty">Auto-remediation not available: {err}</div></div>;
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading the auto-remediation policy…</div></div>;
  const P = d.policy, st = d.stats || {}, you = d.you || {};
  const pending = (d.proposals || []).filter((p) => p.status === "pending");
  const single = !!d.singleApprover;

  const propose = async (policy, why) => {
    setBusy(true);
    try {
      const r = await call(`${BASE}/propose`, { method: "POST", body: { policy, note: why } });
      showToast(r.applied ? `Saved — policy is now v${r.version}` : r.pr ? `Proposed — a second person must approve. Git PR #${r.pr.number} opened.` : "Proposed — a second person must approve it", "ok");
      setYaml(null); setNote(""); load();
    } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const proposeYaml = async () => {
    setBusy(true);
    try { const r = await call(`${BASE}/propose`, { method: "POST", body: { yaml, note: note || "Edited as YAML" } }); showToast(r.applied ? `Saved — policy is now v${r.version}` : "Proposed — a second person must approve it", "ok"); setYaml(null); setNote(""); load(); }
    catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const decide = async (id, approve) => {
    const reason = approve ? "" : (window.prompt("Why reject it?") || "");
    try { const r = await call(`${BASE}/proposals/${id}`, { method: "POST", body: { approve, reason } }); showToast(approve ? `Approved — policy is now v${r.version}` : "Rejected", "ok"); load(); }
    catch (e) { showToast(e.message, "err"); }
  };
  const pause = async () => {
    if (!window.confirm("Stop all automatic fixes now?\n\nThe mode becomes Off at once (no approval needed). Fixes keep waiting in the approval inbox. Turning it back on is a normal policy change.")) return;
    try { await call(`${BASE}/pause`, { method: "POST", body: { reason: "Kill switch from the console" } }); showToast("Auto-remediation stopped", "ok"); load(); }
    catch (e) { showToast(e.message, "err"); }
  };
  const setMode = (m) => { if (m === P.mode) return; const p = clone(P); p.mode = m; propose(p, `Mode ${P.mode} → ${m}`); };
  const setTrust = (ft, t) => { const p = clone(P); p.fixTypes[ft].trust = t; propose(p, `${d.fixTypes[ft]?.label || ft}: ${P.fixTypes[ft].trust} → ${t}`); };
  const toggleFix = (ft) => { const p = clone(P); p.fixTypes[ft].enabled = !p.fixTypes[ft].enabled; propose(p, `${d.fixTypes[ft]?.label || ft} ${p.fixTypes[ft].enabled ? "enabled" : "disabled"}`); };
  const editYaml = async () => {
    try { const r = await fetch(`${BASE}/policy.yaml`, { credentials: "same-origin" }); setYaml(await r.text()); } catch (e) { showToast(e.message, "err"); }
  };

  return (
    <div className="intel-section arx">
      <div className="arx-head">
        <div>
          <div className="aq-title">Auto-remediation policy <span className="kg-tag b">v{P.version}</span> <span className="kg-tag v" title={d.inherited ? "This cluster still uses the shared starting policy; its first change gives it its own" : "This cluster's own policy"}>{d.inherited ? "starting policy (not changed yet)" : "this cluster's policy"}</span></div>
          <div className="kg-note">Which incident fixes may run without a person, where, and when. {single ? "Admins change it directly (single approver)" : "Every change is proposed and approved by a second person"}; every change is versioned and exported as YAML{d.policyRepo && !single ? ` (and opened as a pull request on ${d.policyRepo})` : ""}.</div>
        </div>
        <div className="kg-form">
          <a className="vc-btn ghost sm" href={`${BASE}/policy.yaml`} download>Export YAML</a>
          {you.canManage && <button className="vc-btn sm" onClick={editYaml} disabled={busy}>Edit as code</button>}
          {you.canPause && P.mode !== "off" && <button className="vc-btn danger sm" onClick={pause}>■ Stop all automatic fixes</button>}
        </div>
      </div>

      <div className="arx-mode vc-card">
        <div className="arx-seg" role="radiogroup" aria-label="Mode">
          {["off", "shadow", "on"].map((m) => (
            <button key={m} role="radio" aria-checked={P.mode === m} className={P.mode === m ? `on ${m}` : ""} disabled={!you.canManage || busy} onClick={() => setMode(m)}>{m === "on" ? "On" : m === "off" ? "Off" : "Shadow"}</button>
          ))}
        </div>
        <div className="arx-mode-t"><b>{P.mode === "on" ? "On" : P.mode === "off" ? "Off" : "Shadow"}</b> — {MODE_HELP[P.mode]}{you.canManage ? (single ? " Changing it takes effect at once." : " Changing it creates a proposal that a second admin approves.") : ""}</div>
      </div>

      <div className="ua-kpis arx-kpis">
        <div className="ua-kpi ok"><b>{st.autoFixed ?? 0}</b><span>fixed without a person · 30 days</span></div>
        <div className={"ua-kpi" + (st.verifiedFirstTimePct != null && st.verifiedFirstTimePct < 90 ? " warn" : "")}><b>{st.verifiedFirstTimePct == null ? "—" : `${st.verifiedFirstTimePct}%`}</b><span>verified first time</span></div>
        <div className={"ua-kpi" + (st.rolledBack ? " warn" : "")}><b>{st.rolledBack ?? 0}</b><span>rolled back automatically</span></div>
        <div className="ua-kpi"><b>{st.held ?? 0}</b><span>held by a gate</span></div>
        <div className="ua-kpi"><b>{st.shadowWouldRun ?? 0}</b><span>would have run (shadow)</span></div>
        <div className="ua-kpi"><b>{st.mttrAutoMin == null ? "—" : `${st.mttrAutoMin} min`}</b><span>median time to fix (auto)</span></div>
      </div>

      {pending.length > 0 && (
        <div className="vc-card arx-props">
          <div className="vgf-label">Waiting for a second approver · {pending.length}</div>
          {pending.map((p) => (
            <div key={p.id} className="arx-prop">
              <div className="arx-prop-h">
                <div><b>{p.note || "Policy change"}</b><div className="gr-muted">{p.by} · {ago(p.at)} · from v{p.baseVersion}{p.pr ? <> · <a href={p.pr.url} target="_blank" rel="noreferrer">Git PR #{p.pr.number}</a></> : null}</div></div>
                <div className="kg-form">
                  <button className="vc-btn ghost sm" onClick={() => setOpenDiff(openDiff === p.id ? null : p.id)}>{openDiff === p.id ? "Hide change" : "Show change"}</button>
                  {you.canManage && <button className="vc-btn primary sm" disabled={p.by === you.name && !single} title={p.by === you.name && !single ? "You proposed it — a different person must approve" : ""} onClick={() => decide(p.id, true)}>Approve</button>}
                  {you.canManage && <button className="vc-btn ghost sm" onClick={() => decide(p.id, false)}>Reject</button>}
                </div>
              </div>
              {openDiff === p.id && <pre className="arx-diff">{(p.diff || []).filter((l) => l.op !== " ").map((l, i) => <div key={i} className={l.op === "+" ? "add" : "del"}>{l.op} {l.line}</div>)}</pre>}
            </div>
          ))}
        </div>
      )}

      {yaml != null && (
        <div className="vc-card">
          <div className="vgf-label">Policy as code — {single ? "saved as a new version at once" : "saved as a proposal; a second person approves it"}</div>
          <textarea className="arx-yaml" value={yaml} onChange={(e) => setYaml(e.target.value)} spellCheck={false} aria-label="Policy YAML" />
          <div className="kg-form" style={{ marginTop: 8 }}>
            <input className="aq-in" placeholder="What changes and why" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Change note" style={{ flex: 1 }} />
            <button className="vc-btn primary sm" disabled={busy} onClick={proposeYaml}>{single ? "Save" : "Propose"}</button>
            <button className="vc-btn ghost sm" onClick={() => setYaml(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="arx-grid">
        <div className="vc-card">
          <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Fix types and trust</div><span className="gr-muted">Shadow → Suggest → Auto · {P.promotion?.successesNeeded ?? 10} verified in a row to promote · drops a level after an automatic rollback</span></div>
          <table className="kg-t2 arx-ft"><thead><tr><th>Fix</th><th>Limits</th><th>Trust</th><th>Last 10 runs</th><th /></tr></thead><tbody>
            {Object.entries(d.fixTypes).map(([id, ft]) => {
              const cfg = P.fixTypes[id] || {}, t = d.trust?.[id] || {};
              return (
                <tr key={id} className={cfg.enabled ? "" : "arx-off"}>
                  <td><b>{ft.label}</b><div className="gr-muted">{ft.about} · risk {ft.risk}{ft.reversible ? "" : " · not reversible"}</div></td>
                  <td className="gr-muted">{Object.entries(cfg.limits || {}).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</td>
                  <td>
                    <div className="arx-ladder">{["shadow", "suggest", "auto"].map((l) => (
                      <button key={l} className={(cfg.trust === l ? "on " : "") + l} disabled={!you.canManage || busy || !cfg.enabled} onClick={() => cfg.trust !== l && setTrust(id, l)} title={`${single ? "Set" : "Propose"} ${TRUST_LABEL[l]}`}>{TRUST_LABEL[l]}</button>
                    ))}</div>
                    {t.readyToPromote && <div className="arx-promo">{t.streak} verified in a row — ready for {TRUST_LABEL[t.next]}</div>}
                  </td>
                  <td>
                    <div className="arx-dots" aria-label={`${t.verified || 0} verified, ${t.rollbacks || 0} rolled back`}>
                      {(t.last || []).slice().reverse().map((o, i) => <i key={i} className={o.result === "verified" ? "ok" : "bad"} title={`${o.result}${o.auto ? " · automatic" : ""} · ${ago(o.at)}`} />)}
                      {!(t.last || []).length && <span className="gr-muted">no runs yet</span>}
                    </div>
                    <div className="gr-muted">{t.verified || 0} verified · {t.rollbacks || 0} rolled back</div>
                  </td>
                  <td>{you.canManage && <button className="vc-btn ghost sm" disabled={busy} onClick={() => toggleFix(id)}>{cfg.enabled ? "Disable" : "Enable"}</button>}</td>
                </tr>
              );
            })}
          </tbody></table>
          <div className="kg-note">Each fix type is filed in ServiceNow as a standard (pre-approved) change; the incident gets the change record and the evidence.</div>
        </div>

        <div className="vc-card">
          <div className="vgf-label">Gates — every one must pass</div>
          <ul className="arx-gates">{GATES.map(([k, l]) => <li key={k}><i />{l}</li>)}</ul>
        </div>
      </div>

      <div className="arx-grid three">
        <div className="vc-card">
          <div className="vgf-label">Scope</div>
          <dl className="arx-kv">
            <div><dt>Clusters</dt><dd>{P.scope?.clusters?.include?.length ? P.scope.clusters.include.join(", ") : "all"}{P.scope?.clusters?.exclude?.length ? ` · not ${P.scope.clusters.exclude.join(", ")}` : ""}</dd></div>
            <div><dt>Namespaces</dt><dd>labelled <code>{P.scope?.namespaceLabel}</code>{P.scope?.namespaces?.length ? ` or ${P.scope.namespaces.join(", ")}` : ""}</dd></div>
            <div><dt>Never</dt><dd>{[P.scope?.never?.system && "system namespaces", P.scope?.never?.dataClass && "PCI / restricted data", P.scope?.never?.tier1 && "Tier 1 services"].filter(Boolean).join(" · ") || "—"}</dd></div>
          </dl>
        </div>
        <div className="vc-card">
          <div className="vgf-label">Windows and freezes</div>
          <dl className="arx-kv">
            <div><dt>Low risk</dt><dd>{P.windows?.low || "any"}</dd></div>
            <div><dt>Medium risk</dt><dd>{P.windows?.medium || "any"}</dd></div>
            <div><dt>Freezes</dt><dd>{(P.windows?.freezes || []).length ? P.windows.freezes.map((f) => `${f.name || "freeze"} ${String(f.from).slice(0, 10)} – ${String(f.to).slice(0, 10)}`).join(" · ") : "none"}</dd></div>
          </dl>
        </div>
        <div className="vc-card">
          <div className="vgf-label">Safety limits</div>
          <dl className="arx-kv">
            <div><dt>Per cluster</dt><dd>{P.safety?.maxPerHourPerCluster} automatic fixes an hour</dd></div>
            <div><dt>Circuit breaker</dt><dd>stop after {P.safety?.stopAfterRollbacks} rollbacks in {P.safety?.rollbackWindowHours} h</dd></div>
            <div><dt>RCA confidence</dt><dd>at least {P.safety?.minConfidence}{P.safety?.requireVerifiedClaims ? " · claims verified" : ""}</dd></div>
            <div><dt>Hold steady</dt><dd>{P.safety?.stabilitySeconds} s after the fix, then check again{Object.keys(P.slo || {}).length ? ` · SLO on ${Object.keys(P.slo).length} namespace(s)` : ""}</dd></div>
          </dl>
        </div>
      </div>

      <div className="arx-grid">
        <div className="vc-card">
          <div className="vgf-label">Recent decisions · {cluster === "local" ? "this cluster" : cluster}</div>
          {(d.recent || []).length ? <table className="kg-t2"><thead><tr><th>Incident</th><th>Decision</th><th>Why</th><th>When</th></tr></thead><tbody>
            {d.recent.slice(0, 15).map((a, i) => <tr key={i}><td>{a.title || a.target}<div className="gr-muted">{a.cluster} · {a.namespace}</div></td>
              <td><span className={"kg-tag " + (a.decision === "auto" ? "g" : a.decision === "hold" ? "a" : a.decision === "shadow" ? "v" : "b")}>{a.decision === "shadow" && a.wouldAuto ? "would run" : a.decision}</span></td>
              <td className="gr-muted">{a.reason}</td><td className="gr-muted">{ago(a.at)}</td></tr>)}
          </tbody></table> : <p className="kg-note">No decisions yet. They appear when a fix reaches the approval inbox.</p>}
        </div>
        <div className="vc-card">
          <div className="vgf-label">Versions</div>
          <ul className="arx-vers">{(d.versions || []).map((v) => <li key={v.version}><b>v{v.version}</b><span>{v.note || "—"}</span><small>{v.by}{v.selfApproved ? " · single approver" : v.approvedBy ? ` · approved by ${v.approvedBy}` : ""} · {ago(v.at)}</small></li>)}</ul>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── approval-inbox pieces ───────────────────────── */

/** Why a fix waits for a person, or that the policy ran it. */
export function PolicyNote({ s }) {
  const p = s.policyDecision;
  if (!p) return null;
  if (s.autoApproved) return <div className="arx-pn auto"><b>Fixed without a person</b> · policy v{p.policyVersion} · every gate passed{s.stability?.summary ? ` · ${s.stability.summary}` : ""}</div>;
  if (p.decision === "off") return null;
  const held = (p.gates || []).filter((g) => g.status === "hold");
  return (
    <div className={"arx-pn " + (p.decision === "shadow" ? "shadow" : "hold")}>
      <b>{p.decision === "shadow" ? (p.wouldAuto ? "Shadow: would have run on its own" : "Shadow: would have waited") : "Waiting for you"}</b> · {p.reason}
      {held.length > 1 && <span className="gr-muted"> (also: {held.slice(1).map((g) => g.label || g.id).join(", ")})</span>}
    </div>
  );
}

const hhmmss = (iso) => (iso ? String(iso).slice(11, 19) : "");
/** Log patterns: the workload's logs mined into templates (Drain); only the ones that changed. */
export function LogPatterns({ lp }) {
  if (!lp || !lp.changed) return null;
  const tpl = (t) => String(t).split("<*>").flatMap((part, i, a) => (i < a.length - 1 ? [part, <span key={i} className="lp-v">&lt;*&gt;</span>] : [part]));
  const max = Math.max(1, ...lp.changed.flatMap((t) => t.buckets || [0]));
  return (
    <div className="lp">
      <div className="vgf-label">Log patterns</div>
      <div className="lp-flow">
        <span><b>{lp.lines.toLocaleString()} log lines</b> {lp.window?.minutes ? `last ${lp.window.minutes} min` : ""} · {lp.pods} pod{lp.pods === 1 ? "" : "s"}</span><i>→</i>
        <span><b>Drain template mining</b> IPs, IDs, numbers masked as &lt;*&gt;</span><i>→</i>
        <span><b>{lp.templates} templates</b> {lp.baselineDays ? `vs ${lp.baselineDays}-day baseline` : "vs the logs before the incident"}</span><i>→</i>
        <span className={lp.changed.length ? "hot" : ""}><b>{lp.changed.filter((t) => t.status === "new").length} new · {lp.changed.filter((t) => t.status === "surging").length} surging</b> {lp.changed.some((t) => t.evidence) ? `evidence ${lp.changed.filter((t) => t.evidence).map((t) => t.evidence).join(", ")}` : ""}</span>
      </div>
      {lp.changed.length === 0 ? <p className="gr-muted">No new or surging log pattern: the logs look as usual.</p> : (
        <table className="lp-t"><thead><tr><th>#</th><th>Template</th><th>Count</th><th>Trend</th><th>Status</th></tr></thead>
          <tbody>{lp.changed.map((t) => (
            <tr key={t.id}><td><b>{t.evidence || "—"}</b></td>
              <td><div className="lp-tpl">{tpl(t.template)}</div>{t.example && <div className="lp-raw">e.g. {t.example}</div>}</td>
              <td><b>{t.count.toLocaleString()}</b></td>
              <td><span className="lp-spark">{(t.buckets || []).map((n, i) => <i key={i} className={t.status === "new" && n ? "hot" : ""} style={{ height: `${Math.max(2, Math.round((n / max) * 22))}px` }} />)}</span></td>
              <td><span className={"kg-tag " + (t.status === "new" ? "r" : "a")}>{t.status === "new" ? "New" : "Surging"}</span><div className="gr-muted">{t.basis}{t.firstAt ? ` · from ${hhmmss(t.firstAt)}` : ""}</div></td></tr>
          ))}
            {lp.unchanged > 0 && <tr><td className="gr-muted">—</td><td colSpan={4} className="gr-muted">{lp.unchanged} template{lp.unchanged === 1 ? "" : "s"} unchanged · hidden</td></tr>}
          </tbody></table>)}
      <div className="gr-muted">Variables are masked before anything is stored; only templates and counts reach the AI, never raw log lines.</div>
    </div>
  );
}

/** Evidence-first RCA: causes tested, numbered evidence, changes, confidence, feedback. */
export function RcaEvidence({ s, cluster, canWrite = true }) {
  const r = s.rca || {};
  const [fb, setFb] = useState(s.rcaFeedback || null);
  const [busy, setBusy] = useState(false);
  if (!r.hypotheses?.length && !r.evidenceItems?.length) return null;
  const send = async (correct) => {
    let actualCause = null;
    if (!correct) { actualCause = window.prompt("What was the real cause? (helps the RCA agent learn)") || null; }
    setBusy(true);
    try { setFb(await call(clusterUrl(`/api/intelligence/incident-sessions/${s.id}/rca-feedback`, cluster), { method: "POST", body: { correct, actualCause } })); showToast("Thanks — recorded for RCA accuracy", "ok"); }
    catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const lvl = r.confidenceScore >= 80 ? "ok" : r.confidenceScore >= 55 ? "w" : "bad";
  return (
    <details className="rcv">
      <summary>
        <span>Evidence</span>
        {r.confidenceScore != null && <span className={"rcv-conf " + lvl}>confidence {r.confidenceScore}</span>}
        <span className="gr-muted">{(r.hypotheses || []).filter((h) => h.status === "confirmed").length} cause(s) confirmed · {(r.hypotheses || []).filter((h) => h.status === "ruled_out").length} ruled out · {(r.evidenceItems || []).length} facts</span>
      </summary>
      <div className="rcv-body">
        {r.hypotheses?.length > 0 && (
          <div>
            <div className="vgf-label">Causes tested</div>
            <ul className="rcv-h">{r.hypotheses.map((h) => (
              <li key={h.id} className={h.status}><i>{h.status === "confirmed" ? "✓" : h.status === "ruled_out" ? "✕" : "?"}</i><div><b>{h.title}</b> <span className="gr-muted">{h.why}</span>{h.evidence?.length ? <span className="rcv-ids">{h.evidence.map((e) => <code key={e}>{e}</code>)}</span> : null}</div></li>
            ))}</ul>
          </div>
        )}
        {r.confidenceParts?.length > 0 && (
          <div>
            <div className="vgf-label">How the confidence was worked out</div>
            <ul className="rcv-parts">{r.confidenceParts.map((p, i) => <li key={i}><span>{p.label}</span><b className={p.points < 0 ? "neg" : ""}>{p.points > 0 ? "+" : ""}{p.points}</b></li>)}</ul>
            {r.claims && <div className="gr-muted">{r.claims.verified} of {r.claims.checked} AI claims matched the evidence{r.claims.removed?.length ? ` · removed: ${r.claims.removed.join("; ")}` : ""}{r.claims.rootCauseRejected ? " · the AI's root cause was not supported and was replaced" : ""}</div>}
          </div>
        )}
        {r.changes?.length > 0 && (
          <div>
            <div className="vgf-label">Changes before the incident</div>
            <ul className="rcv-ch">{r.changes.slice(0, 6).map((c, i) => <li key={i} className={c.onPath ? "on" : ""}>{c.text}{c.minutesBefore != null ? <span className="gr-muted"> · {c.minutesBefore} min before</span> : null}{c.onPath ? <span className="kg-tag a">on this workload</span> : null}</li>)}</ul>
          </div>
        )}
        {r.logPatterns && <LogPatterns lp={r.logPatterns} />}
        {r.evidenceItems?.length > 0 && (
          <div>
            <div className="vgf-label">Evidence</div>
            <ol className="rcv-ev">{r.evidenceItems.slice(0, 40).map((e) => <li key={e.id}><code>{e.id}</code><span>{e.text}</span></li>)}</ol>
          </div>
        )}
        <div className="rcv-foot">
          {fb ? <span className={"kg-tag " + (fb.correct ? "g" : "r")}>{fb.correct ? "Confirmed right" : "Marked wrong"} by {fb.by}{fb.actualCause ? ` — ${fb.actualCause}` : ""}</span>
            : canWrite && <><span>Was this RCA right?</span><button className="vc-btn sm" disabled={busy} onClick={() => send(true)}>Yes</button><button className="vc-btn ghost sm" disabled={busy} onClick={() => send(false)}>No</button></>}
          <a className="vc-btn ghost sm" href={clusterUrl(`/api/intelligence/incident-sessions/${s.id}/review`, cluster)} target="_blank" rel="noreferrer">Post-incident review draft</a>
          {s.gitops?.pr && <a className="vc-btn ghost sm" href={s.gitops.pr.url} target="_blank" rel="noreferrer">Git PR #{s.gitops.pr.number}</a>}
        </div>
      </div>
    </details>
  );
}

/** Incidents → Auto-fixed: what the policy fixed without a person, with Undo. */
export function AutoFixed({ sessions, cluster, canWrite }) {
  const [busy, setBusy] = useState(null);
  const [acc, setAcc] = useState(null);
  useEffect(() => { call(clusterUrl("/api/intelligence/rca-accuracy", cluster)).then(setAcc).catch(() => {}); }, [cluster]);
  const list = (sessions || []).filter((s) => s.autoApproved || s.policyDecision?.decision === "hold" || (s.policyDecision?.decision === "shadow" && s.policyDecision?.wouldAuto))
    .sort((a, b) => Date.parse(b.detectedAt || 0) - Date.parse(a.detectedAt || 0));
  const fixed = list.filter((s) => s.autoApproved), held = list.filter((s) => !s.autoApproved && s.policyDecision?.decision === "hold"), shadow = list.filter((s) => s.policyDecision?.decision === "shadow");
  const undo = async (s) => {
    if (!s.changeId) return;
    if (!window.confirm(`Undo the automatic fix on ${s.target}?\n\n${s.remediation?.command || ""}\n\nThe change is reverted and the incident re-opened for a person.`)) return;
    setBusy(s.id);
    try { await call(clusterUrl(`/api/intelligence/changes/${s.changeId}/revert`, cluster), { method: "POST", body: { actor: "operator", useNativeUndo: s.remediation?.action === "rollout_undo" } }); showToast("Fix undone", "ok"); }
    catch (e) { showToast(e.message, "err"); }
    setBusy(null);
  };
  const Row = ({ s }) => (
    <tr>
      <td><b>{s.title}</b><div className="gr-muted">{s.incidentNumber || s.id} · {s.namespace}/{s.target}</div></td>
      <td><code className="arx-cmd">{s.remediation?.command || "—"}</code></td>
      <td>{s.autoApproved
        ? <><span className={"kg-tag " + (s.state === "rolled_back" ? "r" : s.verification?.ok ? "g" : "b")}>{s.state === "rolled_back" ? "rolled back" : s.verification?.ok ? "verified" : s.state}</span><div className="gr-muted">{s.stability?.summary || s.verification?.summary || ""}</div></>
        : <><span className={"kg-tag " + (s.policyDecision?.decision === "shadow" ? "v" : "a")}>{s.policyDecision?.decision === "shadow" ? "would run" : "held"}</span><div className="gr-muted">{s.policyDecision?.reason}</div></>}</td>
      <td className="gr-muted">{s.gitops?.pr ? <a href={s.gitops.pr.url} target="_blank" rel="noreferrer">PR #{s.gitops.pr.number}</a> : s.gitops?.suggested ? "change Git by hand" : "—"}</td>
      <td className="gr-muted">{ago(s.resolvedAt || s.detectedAt)}</td>
      <td>
        <div className="kg-form">
          <RcaButtons s={s} cluster={cluster} />
          <a className="vc-btn ghost sm" href={clusterUrl(`/api/intelligence/incident-sessions/${s.id}/review`, cluster)} target="_blank" rel="noreferrer">Review</a>
          {s.autoApproved && s.changeId && canWrite && s.state !== "rolled_back" && <button className="vc-btn sm" disabled={busy === s.id} onClick={() => undo(s)}>{busy === s.id ? "…" : "Undo"}</button>}
        </div>
      </td>
    </tr>
  );
  return (
    <div className="intel-section arx">
      <div className="ua-kpis arx-kpis">
        <div className="ua-kpi ok"><b>{fixed.filter((s) => s.verification?.ok).length}</b><span>fixed without a person</span></div>
        <div className={"ua-kpi" + (fixed.some((s) => s.state === "rolled_back") ? " warn" : "")}><b>{fixed.filter((s) => s.state === "rolled_back").length}</b><span>rolled back automatically</span></div>
        <div className="ua-kpi"><b>{held.length}</b><span>held by a gate</span></div>
        <div className="ua-kpi"><b>{shadow.filter((s) => s.policyDecision?.wouldAuto).length}</b><span>would have run (shadow)</span></div>
        <div className="ua-kpi"><b>{acc?.accuracy == null ? "—" : `${acc.accuracy}%`}</b><span>RCAs confirmed right{acc?.rated ? ` · ${acc.right} of ${acc.rated}` : ""}</span></div>
      </div>
      <div className="vc-card">
        {list.length ? <table className="kg-t2"><thead><tr><th>Incident</th><th>Fix</th><th>Result</th><th>Git</th><th>When</th><th /></tr></thead>
          <tbody>{list.slice(0, 60).map((s) => <Row key={s.id} s={s} />)}</tbody></table>
          : <p className="kg-note">Nothing yet. Incidents appear here when the auto-remediation policy fixes them, holds them, or (in Shadow mode) would have fixed them. Set the policy in Automation → Auto-remediation.</p>}
      </div>
    </div>
  );
}
