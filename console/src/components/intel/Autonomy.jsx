import { useEffect, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

// Autonomy features, kept simple for a demo:
//  SafeToApply   — the fix tried in the Ops Twin, on each Needs you card
//  ChangeRisk    — Prevent → Change risk (deploy gate)
//  ServiceLevels — Prevent → Service levels (error budgets)
//  WarRoom       — inside Incident insights for SEV-1
//  LearningLoop  — Automation → Learning loop
//  AgentNetwork  — Automation → Agent network

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 409) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");
const ago = (iso) => { if (!iso) return "—"; const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const initials = (n) => (String(n).match(/[a-z0-9]+/gi) || ["?"]).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const icon = (ok) => (ok === true ? "✓" : ok === "warn" ? "!" : "✕");
const cls = (ok) => (ok === true ? "ok" : ok === "warn" ? "w" : "x");

export function Gauge({ value, size = 96, label }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const col = v >= 67 ? "#e5484d" : v >= 34 ? "#dea02e" : "#22a05a";
  return <div className="au-gauge" style={{ width: size, height: size, background: `conic-gradient(${col} 0 ${v}%, var(--vc-line) 0)` }}><b style={{ width: size - 22, height: size - 22 }}>{value ?? "—"}<small>{label}</small></b></div>;
}

/* ───────── 1. Safe to apply? (Needs you card) ───────── */
export function SafeToApply({ s, cluster }) {
  const [sim, setSim] = useState(s.simulation || null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const run = async () => { setBusy(true); try { setSim(await call(clusterUrl(`/api/intelligence/incident-sessions/${s.id}/simulate`, cluster), { method: "POST" })); } catch (e) { setSim({ verdict: "unknown", checks: [{ ok: "warn", text: e.message }] }); } setBusy(false); };
  useEffect(() => { if (s.remediation?.command && (!sim || Date.now() - Date.parse(sim.at || 0) > 10 * 60000)) run(); }, [s.id]);
  if (!s.remediation?.command) return null;
  const v = sim?.verdict;
  const tone = v === "safe" ? "ok" : v === "caution" ? "w" : v === "unsafe" ? "x" : "n";
  return (
    <div className={"au-safe " + tone}>
      <button className="au-safe-h" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
        <b>{busy && !sim ? "Simulating in Ops Twin…" : v === "safe" ? "✓ Safe to apply" : v === "caution" ? "! Safe with care" : v === "unsafe" ? "✕ Not safe as it is" : "Simulation not possible"}</b>
        {sim?.risk && <span>risk {sim.risk.score} · {sim.risk.level}</span>}
        {sim?.downtime && v !== "unknown" && <span>downtime: {sim.downtime}</span>}
        <span className="gr-muted">tried on a copy of the cluster{sim?.at ? ` · ${ago(sim.at)}` : ""}</span>
        <span className="ny-sp" /><span className="aio-link">{open ? "Hide" : "Details"}</span>
      </button>
      {open && sim && (
        <div className="au-safe-b">
          <ul className="au-checks">{(sim.checks || []).map((c, i) => <li key={i}><i className={cls(c.ok)}>{icon(c.ok)}</i>{c.text}</li>)}</ul>
          {sim.risk && <div className="au-risk"><Gauge value={sim.risk.score} size={78} label={sim.risk.level} /><ul>{sim.risk.reasons.map((r, i) => <li key={i}><span>{r.text}</span><b className={r.points < 0 ? "g" : ""}>{r.points > 0 ? "+" : ""}{r.points}</b></li>)}</ul></div>}
          <button className="vc-btn ghost sm" disabled={busy} onClick={run}>{busy ? "Simulating…" : "Simulate again"}</button>
        </div>
      )}
    </div>
  );
}

/* ───────── 2. Change risk ───────── */
export function ChangeRisk({ cluster }) {
  const [d, setD] = useState(null);
  const [f, setF] = useState({ namespace: "", workload: "", image: "" });
  const [busy, setBusy] = useState(false);
  const load = () => call(clusterUrl("/api/intelligence/change-risk", cluster)).then(setD).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster]);
  const check = async (e) => { e.preventDefault(); setBusy(true); try { await call(clusterUrl("/api/intelligence/change-risk", cluster), { method: "POST", body: f }); load(); } catch (er) { showToast(er.message, "err"); } setBusy(false); };
  const decide = async (id, decision) => { try { await call(clusterUrl(`/api/intelligence/change-risk/${id}/decide`, cluster), { method: "POST", body: { decision } }); showToast(`Recorded: ${decision}`, "ok"); load(); } catch (er) { showToast(er.message, "err"); } };
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading change risk…</div></div>;
  const [top, ...rest] = d.assessments || [];
  return (
    <div className="intel-section arx">
      <div className="arx-head"><div><div className="aq-title">Change risk · before deploy</div>
        <div className="kg-note">Each rollout scored 0–100 from this cluster's own change → incident history and what the change is. At {d.holdAt}+ the deploy gate holds it for a person or a canary.</div></div></div>
      <form className="vc-card au-form" onSubmit={check}>
        <input className="aq-in" placeholder="namespace" value={f.namespace} onChange={(e) => setF({ ...f, namespace: e.target.value })} aria-label="Namespace" required />
        <input className="aq-in" placeholder="deployment" value={f.workload} onChange={(e) => setF({ ...f, workload: e.target.value })} aria-label="Deployment" required />
        <input className="aq-in" style={{ flex: 2 }} placeholder="new image (optional), e.g. quay.io/shop/checkout:v3.0.0" value={f.image} onChange={(e) => setF({ ...f, image: e.target.value })} aria-label="New image" />
        <button className="vc-btn primary sm" disabled={busy}>{busy ? "Scoring…" : "Score this change"}</button>
      </form>
      {top && (
        <div className="vc-card au-cr">
          <div className="au-cr-top">
            <Gauge value={top.score} label={`${top.level} risk`} />
            <div>
              <b className="au-cr-t">{top.namespace}/{top.workload}{top.toImage && top.fromImage && top.toImage !== top.fromImage ? <> · {tagOf(top.fromImage)} → {tagOf(top.toImage)}</> : ""}</b>
              <div className="gr-muted">{top.found ? "" : "deployment not found on the cluster · "}{ago(top.at)} · {top.by}</div>
              <div style={{ marginTop: 6 }}>{top.humanDecision ? <span className={"kg-tag " + (top.humanDecision.decision === "block" ? "r" : "g")}>{top.humanDecision.decision} by {top.humanDecision.by}</span> : <span className={"kg-tag " + (top.decision === "hold" ? "r" : "g")}>{top.decision === "hold" ? "held for review" : "allowed"}</span>}</div>
            </div>
          </div>
          {top.precheck && <PrecheckResult rec={top.precheck} cluster={cluster} onChange={load} />}
          <div className="au-two">
            <div><div className="ny-k">Why</div><ul className="au-checks">{top.reasons.map((r, i) => <li key={i}><i className={r.tone === "good" ? "ok" : r.points >= 10 ? "x" : "w"}>{r.tone === "good" ? "✓" : "!"}</i>{r.text}<span className="gr-muted"> {r.points > 0 ? "+" : ""}{r.points}</span></li>)}</ul></div>
            <div><div className="ny-k">Recommended</div><p className="ny-big">{top.recommendation}</p>
              <div className="kg-form" style={{ marginTop: 10 }}><button className="vc-btn primary sm" onClick={() => decide(top.id, "canary")}>Deploy as canary</button><button className="vc-btn sm" onClick={() => decide(top.id, "approve")}>Approve anyway</button><button className="vc-btn ghost sm" onClick={() => decide(top.id, "block")}>Block</button></div>
              <div className="gr-muted" style={{ marginTop: 8 }}>The gate (<code>GET /api/intelligence/change-risk/gate?namespace=…&workload=…&image=…</code>) answers 200 / 409 and follows the decision for 24 h.</div></div>
          </div>
        </div>
      )}
      {rest.length > 0 && <div className="vc-card"><div className="ny-k">Earlier</div><table className="kg-t2"><tbody>{rest.slice(0, 10).map((x) => <tr key={x.id}><td><b>{x.namespace}/{x.workload}</b><div className="gr-muted">{tagOf(x.toImage)} · {ago(x.at)}</div></td><td><span className={"kg-tag " + (x.level === "high" ? "r" : x.level === "medium" ? "a" : "g")}>{x.score} {x.level}</span></td><td>{x.humanDecision ? `${x.humanDecision.decision} by ${x.humanDecision.by}` : x.decision}</td></tr>)}</tbody></table></div>}
      {!top && <p className="kg-note">No change scored yet. Score one above, or call the gate from your pipeline or an Argo CD PreSync hook.</p>}
      <PrecheckRuns cluster={cluster} />
    </div>
  );
}

/* ───────── Pre-deployment checks ───────── */
const ST = { pass: ["ok", "✓ Pass"], fail: ["x", "✗ Fails"], warn: ["w", "⚠ Risk"], unknown: ["n", "? Not checked"] };
const VERDICT = { hold: ["Hold", "r"], warn: ["Warning", "a"], allow: ["Allowed", "g"] };
/** One pre-deployment check: verdict, each check, what to do, and the actions (override, safe value, undo). */
export function PrecheckResult({ rec, cluster, onChange }) {
  const [busy, setBusy] = useState(null);
  const act = async (kind) => {
    let body = {};
    if (kind === "override") { const reason = window.prompt("Reason for the override (recorded in Audit):"); if (!reason) return; body = { reason }; }
    else if (!window.confirm(kind === "apply-safe" ? `Set the memory limit of ${rec.workload} to ${rec.safeMemory}? (dry run first)` : `Undo the change on ${rec.workload}? (dry run first)`)) return;
    setBusy(kind);
    try { await call(clusterUrl(`/api/intelligence/change-risk/precheck/${rec.id}/${kind}`, cluster), { method: "POST", body }); showToast(kind === "override" ? "Override recorded" : kind === "apply-safe" ? `Memory set to ${rec.safeMemory}` : "Change undone", "ok"); onChange?.(); } catch (e) { showToast(e.message, "err"); }
    setBusy(null);
  };
  const fails = rec.checks.filter((c) => c.status === "fail");
  const [vl, vc] = VERDICT[rec.verdict] || VERDICT.allow;
  const head = fails.length ? fails[0].detail : rec.verdict === "warn" ? "No check failed; some risks to review." : "Every check passed.";
  return (
    <div className={"pc-box " + vc}>
      <div className="pc-head"><span className={"kg-tag " + vc}>{vl}{rec.mode === "warn" && fails.length ? " · warn mode" : ""}</span><b>{fails.length ? (rec.verdict === "hold" ? "Held: " : "Warning: ") : ""}{head}</b>
        <span className="ny-sp" /><span className="gr-muted">pre-deployment check · {rec.source}{rec.by ? ` · ${rec.by}` : ""}</span></div>
      <div className="au-two">
        <table className="kg-t2"><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody>
          {rec.checks.map((c) => { const [k, l] = ST[c.status] || ST.unknown; return <tr key={c.id}><td>{c.label}</td><td><span className={"pc-st " + k}>{l}</span></td><td>{c.detail}</td></tr>; })}
        </tbody></table>
        <div>{rec.todo?.length > 0 && <><div className="ny-k">What to do</div><ol className="pc-todo">{rec.todo.map((t, i) => <li key={i}>{t}</li>)}</ol></>}
          <div className="kg-form">
            {rec.safeMemory && <button className="vc-btn primary sm" disabled={!!busy} onClick={() => act("apply-safe")}>{busy === "apply-safe" ? "Applying…" : `Apply the safe value (${rec.safeMemory})`}</button>}
            {rec.source === "admission" && (rec.change?.prevImage || rec.change?.prevMem) && rec.verdict !== "hold" && <button className="vc-btn sm" disabled={!!busy} onClick={() => act("undo")}>Undo the change</button>}
            {rec.verdict === "hold" && !rec.override && <button className="vc-btn sm" disabled={!!busy} onClick={() => act("override")}>Override with reason (Admin)</button>}
          </div>
          {rec.override && <p className="gr-muted">Overridden by {rec.override.by}: “{rec.override.reason}”</p>}
          {rec.action && <p className="gr-muted">{rec.action.kind === "apply-safe" ? "Safe value applied" : "Undone"} by {rec.action.by}</p>}
        </div>
      </div>
    </div>
  );
}
function PrecheckRuns({ cluster }) {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(null);
  const load = () => call(clusterUrl("/api/intelligence/change-risk/precheck", cluster)).then(setD).catch(() => setD({ runs: [] }));
  useEffect(() => { load(); }, [cluster]);
  useEffect(() => { try { const id = new URLSearchParams(window.location.search).get("precheck"); if (id) setOpen(id); } catch { /* ignore */ } }, []);
  const runs = (d?.runs || []).filter((r) => r.source !== "ui");
  if (!runs.length) return <p className="kg-note">Pre-deployment checks from pipelines and OpenShift appear here. Mode: <b>{d?.settings?.mode || "warn"}</b> — Automation → Auto-remediation → Pre-deployment checks.</p>;
  const sel = runs.find((r) => r.id === open);
  return (
    <div className="vc-card"><div className="ny-k">Pre-deployment checks <span>pipelines and OpenShift · mode {d.settings?.mode}</span></div>
      {sel && <PrecheckResult rec={sel} cluster={cluster} onChange={load} />}
      <table className="kg-t2"><thead><tr><th>When</th><th>Change</th><th>From</th><th>Result</th></tr></thead><tbody>
        {runs.slice(0, 15).map((r) => { const [vl, vc] = VERDICT[r.verdict] || VERDICT.allow; return (
          <tr key={r.id} className={"sop-row" + (r.id === open ? " dp-cur" : "")} onClick={() => setOpen(r.id === open ? null : r.id)}>
            <td>{ago(r.at)}</td><td><b>{r.namespace}/{r.workload}</b><div className="gr-muted">{r.change.imageChanged && r.change.prevImage ? `${tagOf(r.change.prevImage)} → ${tagOf(r.change.image)}` : r.change.memoryChanged ? `memory ${r.change.prevMem || "none"} → ${r.change.memLimit || "none"}` : "pod template changed"}</div></td>
            <td>{r.source}{r.by ? <div className="gr-muted">{r.by}</div> : null}</td><td><span className={"kg-tag " + vc}>{vl}</span>{r.fails.length ? <div className="gr-muted">{r.fails.join(", ")}</div> : null}</td></tr>); })}
      </tbody></table></div>
  );
}

/** Settings: mode (Off / Warn / Enforce, a change needs a second admin), namespaces, checks, pipeline call. */
export function PrecheckSettings({ cluster }) {
  const [d, setD] = useState(null);
  const [ns, setNs] = useState("");
  const load = () => call(clusterUrl("/api/intelligence/change-risk/precheck", cluster)).then((j) => { setD(j); setNs((j.settings?.namespaces || []).join(", ")); }).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster]);
  const save = async (patch) => { try { const r = await call(clusterUrl("/api/intelligence/change-risk/precheck/settings", cluster), { method: "PUT", body: patch }); showToast(r.pending && patch.mode ? `Mode ${patch.mode} proposed — a second admin approves it` : "Saved", "ok"); load(); } catch (e) { showToast(e.message, "err"); } };
  const approve = async (reject) => { try { await call(clusterUrl("/api/intelligence/change-risk/precheck/settings/approve", cluster), { method: "POST", body: { reject } }); showToast(reject ? "Proposal rejected" : "Mode changed", "ok"); load(); } catch (e) { showToast(e.message, "err"); } };
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading pre-deployment checks…</div></div>;
  const st = d.settings, can = d.canManage;
  const MODES = [["off", "Off"], ["warn", "Warn"], ["enforce", "Enforce"]];
  const host = typeof window !== "undefined" ? window.location.origin : "https://<console>";
  return (
    <div className="intel-section arx">
      <div className="arx-head"><div><div className="aq-title">Pre-deployment checks</div>
        <div className="kg-note">Catch a broken change before it rolls out: a missing image, a memory limit below what the workload uses, a probe on the wrong port. Start in Warn; Enforce refuses failing changes.</div></div></div>
      <div className="vc-card pc-set">
        <div className="pc-row"><b>Mode</b><div className="pc-seg">{MODES.map(([k, l]) => <button key={k} className={st.mode === k ? "on " + k : ""} disabled={!can || st.mode === k} onClick={() => save({ mode: k })}>{l}</button>)}</div>
          <span className="gr-muted">{st.mode === "off" ? "Not checked." : st.mode === "warn" ? "Show and record, never block." : "Refuse changes that fail a check."} A change of mode needs a second admin.</span></div>
        {st.pending && <div className="pc-pending">Mode <b>{st.pending.mode}</b> proposed by {st.pending.by} · {ago(st.pending.at)}{can && <><button className="vc-btn primary sm" onClick={() => approve(false)}>Approve</button><button className="vc-btn ghost sm" onClick={() => approve(true)}>Reject</button></>}</div>}
        <div className="pc-row"><b>Namespaces</b><input className="aq-in" style={{ flex: 1 }} value={ns} disabled={!can} onChange={(e) => setNs(e.target.value)} placeholder="every application namespace (leave empty), or only these: online-boutique, shop" aria-label="Namespaces" />
          {can && <button className="vc-btn sm" onClick={() => save({ namespaces: ns.split(/[\s,]+/).filter(Boolean) })}>Save</button>}</div>
        <div className="pc-row" style={{ alignItems: "flex-start" }}><b>Checks</b><div className="pc-checks">{d.checks.map((c) => <label key={c.id}><input type="checkbox" checked={st.checks[c.id] !== false} disabled={!can} onChange={(e) => save({ checks: { [c.id]: e.target.checked } })} /> {c.label}</label>)}</div></div>
        <div className="pc-row" style={{ alignItems: "flex-start" }}><b>From a pipeline</b><div style={{ flex: 1 }}>
          <code className="ny-cmd">{`curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TOKEN" "${host}/api/intelligence/change-risk/gate?namespace=online-boutique&workload=redis-cart&image=redis:no-such-tag"`}</code>
          <span className="gr-muted">200 = go ahead · 409 = held (a failing check in Enforce, or a high change risk).</span></div></div>
        <div className="pc-row" style={{ alignItems: "flex-start" }}><b>In OpenShift</b><div style={{ flex: 1 }}>
          <span className="gr-muted">Install the admission webhook with <code>DEPLOY_PRECHECK=true ./deploy/dashboard/deploy.sh</code>, It checks every application namespace (system namespaces are skipped); leave one out with <code>oc label ns &lt;name&gt; tcs.com/precheck=false</code>. If the console is down, changes are never blocked.</span></div></div>
      </div>
    </div>
  );
}
const tagOf = (img) => { const s = String(img || "").split("@")[0]; const i = s.lastIndexOf(":"); return i > s.lastIndexOf("/") ? s.slice(i + 1) : "latest"; };

/* ───────── 3. Service levels ───────── */
export function ServiceLevels({ cluster }) {
  const [d, setD] = useState(null);
  const [edit, setEdit] = useState(null);
  const load = () => call(clusterUrl("/api/intelligence/slo", cluster)).then(setD).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster]);
  const save = async () => { try { setD(await call(clusterUrl("/api/intelligence/slo", cluster), { method: "PUT", body: { services: edit } })); setEdit(null); showToast("Saved", "ok"); } catch (e) { showToast(e.message, "err"); } };
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading service levels…</div></div>;
  const fmtLeft = (m) => (m == null ? "" : m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`);
  return (
    <div className="intel-section arx">
      <div className="arx-head"><div><div className="aq-title">Service levels</div>
        <div className="kg-note">Decisions by customer impact, not alert count. A budget burning {d.fastBurn}× or faster makes the incident SEV-1 and holds changes; Needs you is ordered by burn.{d.saved ? "" : " These services are suggested from the namespaces with incidents — edit them to set your own targets."}</div></div>
        <div className="kg-form">{!edit && <button className="vc-btn sm" onClick={() => setEdit(d.services.map(({ service, namespace, tier, objectivePct, query }) => ({ service, namespace, tier, objectivePct, query })))}>Edit services</button>}</div></div>
      {edit ? (
        <div className="vc-card">
          <table className="kg-t2"><thead><tr><th>Service</th><th>Namespace</th><th>Tier</th><th>Target %</th><th>Error-ratio query (optional, Prometheus)</th><th /></tr></thead><tbody>
            {edit.map((x, i) => <tr key={i}>{["service", "namespace", "tier", "objectivePct", "query"].map((k) => <td key={k}><input className="aq-in" style={{ width: "100%" }} value={x[k] ?? ""} onChange={(e) => setEdit(edit.map((y, j) => (j === i ? { ...y, [k]: e.target.value } : y)))} aria-label={k} /></td>)}<td><button className="vc-btn ghost sm" onClick={() => setEdit(edit.filter((_, j) => j !== i))}>Remove</button></td></tr>)}
          </tbody></table>
          <div className="kg-form" style={{ marginTop: 8 }}><button className="vc-btn sm" onClick={() => setEdit([...edit, { service: "", namespace: "", tier: 2, objectivePct: 99.5, query: "" }])}>Add service</button><button className="vc-btn primary sm" onClick={save}>Save</button><button className="vc-btn ghost sm" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      ) : (
        <div className="vc-card">{d.services.length ? <table className="kg-t2 au-slo"><thead><tr><th>Service</th><th>Target</th><th>Now</th><th>Error budget left (30 d)</th><th>Burn</th><th>Automation</th></tr></thead><tbody>
          {d.services.map((x) => <tr key={x.namespace + x.service}>
            <td><b>{x.service}</b><div className="gr-muted">{x.namespace}{x.tier ? ` · Tier ${x.tier}` : ""} · {x.source === "prometheus" ? "Prometheus" : "from incidents"}</div></td>
            <td>{x.objectivePct}%</td>
            <td className={"au-" + x.status}><b>{x.sliPct}%</b></td>
            <td style={{ minWidth: 200 }}><div className="au-bar"><i className={x.status} style={{ width: `${Math.max(2, x.budgetLeftPct)}%` }} /></div><div className="gr-muted">{x.budgetLeftPct}% left{x.exhaustInMin != null ? <> · <b className="au-crit">used up in ~{fmtLeft(x.exhaustInMin)} at this rate</b></> : ""}</div></td>
            <td className={"au-" + x.status}><b>{x.burn}×</b></td>
            <td><span className={"kg-tag " + (x.status === "crit" ? "r" : x.status === "warn" ? "a" : "g")}>{x.action}</span></td>
          </tr>)}</tbody></table> : <p className="kg-note">No services yet — click Edit services.</p>}</div>
      )}
    </div>
  );
}

/* ───────── 4. War room (inside Incident insights) ───────── */
export function WarRoom({ d, cluster, onChange }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/intelligence/incident-sessions/${d.id}`;
  const say = async (e) => { e.preventDefault(); if (!text.trim()) return; setBusy(true); try { await call(clusterUrl(`${base}/warroom`, cluster), { method: "POST", body: { text } }); setText(""); onChange?.(); } catch (er) { showToast(er.message, "err"); } setBusy(false); };
  const status = async (action) => { setBusy(true); try { await call(clusterUrl(`${base}/status-update`, cluster), { method: "POST", body: { action, text: d.statusUpdate?.text } }); onChange?.(); showToast(action === "publish" ? "Status update published" : "Draft ready", "ok"); } catch (er) { showToast(er.message, "err"); } setBusy(false); };
  const msgs = d.warroom || [], sum = d.warroomSummary || {}, su = d.statusUpdate;
  return (
    <section className="vc-card au-wr">
      <div className="ny-k">War room · {d.severity} <span>posted to Teams / Slack and as work notes on the ServiceNow incident</span></div>
      <div className="au-wr-g">
        <div>
          <div className="au-msgs">{msgs.length ? msgs.map((m, i) => <div key={i} className="au-m"><span className={"au-av " + (m.who === "AI" ? "ai" : "p")}>{m.who === "AI" ? "AI" : initials(m.who)}</span><div><span className="gr-muted">{hm(m.at)}{m.who !== "AI" ? ` · ${m.who}` : ""}</span><div>{m.text}</div></div></div>) : <p className="gr-muted">The war room opens when a SEV-1 incident is raised.</p>}</div>
          <form onSubmit={say} className="kg-form" style={{ marginTop: 8 }}><input className="aq-in" style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Post an update to the war room" aria-label="War room message" /><button className="vc-btn sm" disabled={busy}>Post</button></form>
        </div>
        <div>
          <table className="kg-t2"><tbody>
            <tr><td>Impact</td><td>{sum.impact || "—"}</td></tr><tr><td>Owner</td><td>{sum.owner || "on call"}</td></tr>
            <tr><td>Status</td><td><span className="kg-tag b">{sum.status || d.state}</span></td></tr><tr><td>Next</td><td>{sum.next || "—"}</td></tr>
          </tbody></table>
          <div className="au-su"><b>Customer status update</b>
            {su?.text ? <p>“{su.text}”</p> : <p className="gr-muted">No draft yet.</p>}
            <div className="kg-form"><button className="vc-btn sm" disabled={busy} onClick={() => status("draft")}>{su?.text ? "Redraft with AI" : "Draft with AI"}</button>{su?.text && !su.publishedBy && <button className="vc-btn primary sm" disabled={busy} onClick={() => status("publish")}>Publish</button>}{su?.publishedBy && <span className="kg-tag g">published by {su.publishedBy}</span>}{su?.publishedBy && su.onTicket && <span className="kg-tag b">on the ServiceNow incident</span>}{su?.publishedBy && su.onTicket === false && <span className="kg-tag a" title={su.ticketError || ""}>not on ServiceNow</span>}</div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ───────── 5. Learning loop ───────── */
export function LearningLoop({ cluster }) {
  const [d, setD] = useState(null);
  const load = () => call(clusterUrl("/api/intelligence/learning", cluster)).then(setD).catch((e) => showToast(e.message, "err"));
  useEffect(() => { load(); }, [cluster]);
  const decide = async (id, approve) => { try { await call(clusterUrl(`/api/intelligence/learning/${id}`, cluster), { method: "POST", body: { approve } }); load(); } catch (e) { showToast(e.message, "err"); } };
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading the learning loop…</div></div>;
  const tr = d.trend || [], last = [...tr].reverse().find((m) => m.pct != null);
  const W = 420, H = 120, P = tr.filter((m) => m.pct != null);
  const x = (i) => 20 + (i * (W - 40)) / Math.max(1, tr.length - 1), y = (v) => H - 20 - (v / 100) * (H - 34);
  const S = { shadow: ["v", "shadow"], ready: ["a", "ready — approve to activate"], active: ["g", "active"], retired: ["b", "retired"] };
  return (
    <div className="intel-section arx">
      <div><div className="aq-title">Learning loop</div><div className="kg-note">A permanent fix adopted from an incident's insights becomes know-how: it watches in Shadow, and after {d.promoteAfter} matches a person can make it Active — then it is the known fix on that problem's cards and the root cause engine uses it.</div></div>
      <div className="au-flow">{[["Incident", "comes back"], ["Insights", "permanent fix"], ["Adopt", "one click"], ["Shadow", `${d.promoteAfter} matches`], ["Active", "after approval"]].map(([a, b], i) => <div key={a} className={"au-st" + (i === 2 ? " hl" : "")}><b>{a}</b>{b}</div>)}</div>
      <div className="arx-grid">
        <div className="vc-card"><div className="ny-k">Learned on this cluster</div>
          {d.items.length ? <table className="kg-t2"><thead><tr><th>Learned</th><th>From</th><th>Matches</th><th>Status</th><th /></tr></thead><tbody>
            {d.items.map((i) => <tr key={i.id}><td><b>{i.title}</b><div className="gr-muted">{i.detail}</div></td><td>{i.from}<div className="gr-muted">{i.by} · {ago(i.at)}</div></td><td>{i.runs.length}</td>
              <td><span className={"kg-tag " + S[i.status][0]}>{S[i.status][1]}</span></td>
              <td><div className="kg-form">{i.status === "ready" && <button className="vc-btn primary sm" onClick={() => decide(i.id, true)}>Activate</button>}{i.status !== "retired" && <button className="vc-btn ghost sm" onClick={() => decide(i.id, false)}>Retire</button>}</div></td></tr>)}
          </tbody></table> : <p className="kg-note">Nothing learned yet. Open Insights on an incident and click “Adopt as automation” on its permanent fix.</p>}</div>
        <div className="vc-card"><div className="ny-k">Handled without a person <span>per month</span></div>
          {P.length >= 1 ? <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Share of incidents handled without a person">
            {[0, 50, 100].map((v) => <g key={v}><line x1="20" x2={W - 10} y1={y(v)} y2={y(v)} stroke="var(--vc-line)" /><text x="0" y={y(v) + 4} fontSize="10" fill="var(--vc-ink-3)">{v}%</text></g>)}
            <polyline fill="none" stroke="#22a05a" strokeWidth="2.5" points={tr.map((m, i) => (m.pct == null ? null : `${x(i)},${y(m.pct)}`)).filter(Boolean).join(" ")} />
            {tr.map((m, i) => m.pct != null && <circle key={i} cx={x(i)} cy={y(m.pct)} r="3.5" fill="#22a05a"><title>{`${m.month}: ${m.pct}% of ${m.total}`}</title></circle>)}
            {tr.map((m, i) => <text key={`t${i}`} x={x(i)} y={H - 4} fontSize="10" textAnchor="middle" fill="var(--vc-ink-3)">{m.month.slice(5)}</text>)}
          </svg> : <p className="gr-muted">Appears once there are incidents.</p>}
          {last && <p className="ins-say"><b>{last.pct}%</b> of {last.total} incidents in {last.month} were fixed automatically or cleared on their own.</p>}</div>
      </div>
    </div>
  );
}

/* ───────── 6. Agent network ───────── */
export function AgentNetwork({ cluster }) {
  const [d, setD] = useState(null);
  const [sel, setSel] = useState(0);
  useEffect(() => { call(clusterUrl("/api/intelligence/agents", cluster)).then(setD).catch((e) => showToast(e.message, "err")); }, [cluster]);
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading the agent network…</div></div>;
  const conv = d.conversations[sel];
  return (
    <div className="intel-section arx">
      <div><div className="aq-title">Agent network</div><div className="kg-note">How TCS Agentic AI works with the agents of your other tools. Every exchange for an incident is kept with it and in Audit.</div></div>
      <div className="au-agents">{d.agents.map((a) => <div key={a.id} className={"au-ag" + (a.id === "self" ? " self" : "") + (a.connected ? "" : " off")}><b>{a.name}</b><span>{a.role}</span><small>{a.connected ? "● connected" : "○ not connected"} · {a.detail}</small></div>)}</div>
      <div className="vc-card">
        <div className="ny-k">Conversation {conv ? `for ${conv.incidentNumber || conv.title}` : ""}
          {d.conversations.length > 1 && <select value={sel} onChange={(e) => setSel(Number(e.target.value))} aria-label="Incident">{d.conversations.map((c, i) => <option key={c.id} value={i}>{c.incidentNumber || c.id} · {c.title}</option>)}</select>}</div>
        {conv ? <table className="kg-t2"><tbody>{conv.log.map((l, i) => <tr key={i}><td className="gr-muted" style={{ width: 80, whiteSpace: "nowrap" }}>{hm(l.at)}</td><td style={{ width: 240 }}><b>{l.from} → {l.to}</b></td><td>{l.text}{l.result ? <> → <i>{l.result}</i></> : null}</td></tr>)}</tbody></table>
          : <p className="kg-note">Conversations appear as incidents are handled.</p>}
      </div>
    </div>
  );
}
