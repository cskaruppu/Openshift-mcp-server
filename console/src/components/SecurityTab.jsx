import { useState, useEffect, useCallback, useMemo } from "react";
import { showToast } from "../store/toastStore";

/*
 * Settings → Security
 *   Self-check    · the hub tests its own endpoints every hour (OWASP-tagged)
 *   Cluster trust · per-cluster credential and agent login (Off / Monitor / Enforce)
 *   Events        · blocked requests, credential use and mode changes
 *   AI screening  · where the model key lives, and Prisma AIRS runtime screening
 * Reads are open to any signed-in user; changes need the Admin role (the API
 * answers 403 otherwise, shown as a toast).
 */

async function api(path, opts = {}) {
  const r = await fetch(path, {
    credentials: "same-origin",
    ...opts,
    headers: { Accept: "application/json", ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const SUBS = [
  { key: "check", label: "Self-check" },
  { key: "trust", label: "Cluster trust" },
  { key: "events", label: "Events" },
  { key: "airs", label: "AI screening" },
];

const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "—");
const dayMonth = (iso) => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" }) : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function copy(text, what = "Command") {
  navigator.clipboard.writeText(text).then(
    () => showToast(`${what} copied`, "ok"),
    () => showToast("Copy failed", "err"),
  );
}

function useCountdown(expiresAt) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expiresAt) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const s = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return { seconds: s, text: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` };
}

/* ------------------------------------------------------------------ */
/*  Small pieces                                                       */
/* ------------------------------------------------------------------ */

function StatusIcon({ status }) {
  const map = { ok: ["✓", "sec-ic-ok"], warn: ["!", "sec-ic-warn"], fail: ["✕", "sec-ic-fail"], info: ["i", "sec-ic-info"] };
  const [glyph, cls] = map[status] || map.info;
  return <span className={`sec-ic ${cls}`} aria-label={status}>{glyph}</span>;
}

function Seg({ options, value, onChange, disabled }) {
  return (
    <div className="sec-seg" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={"sec-seg-btn" + (value === o.value ? ` on ${o.tone || ""}` : "")}
          disabled={disabled || o.disabled}
          title={o.title || ""}
          onClick={() => !o.disabled && onChange(o.value)}
        >{o.label}</button>
      ))}
    </div>
  );
}

function Ring({ ok, total }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const frac = total ? ok / total : 0;
  return (
    <svg className="sec-ring" width="64" height="64" viewBox="0 0 64 64" aria-label={`${ok} of ${total} checks passed`}>
      <circle cx="32" cy="32" r={r} fill="none" stroke="var(--border)" strokeWidth="6" />
      <circle cx="32" cy="32" r={r} fill="none" stroke={frac === 1 ? "var(--ok)" : frac >= 0.6 ? "var(--ok)" : "var(--warn)"} strokeWidth="6"
        strokeDasharray={`${c * frac} ${c}`} strokeLinecap="round" transform="rotate(-90 32 32)" />
      <text x="32" y="37" textAnchor="middle" className="sec-ring-text">{ok}/{total}</text>
    </svg>
  );
}

function CommandBox({ cmd }) {
  return (
    <div className="sec-cmd">
      <code><span className="sec-cmd-prompt">$ </span>{cmd}</code>
      <button type="button" className="sec-cmd-copy" onClick={() => copy(cmd)}>Copy</button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Self-check                                                         */
/* ------------------------------------------------------------------ */

function SelfCheck({ result, onOpenTrust }) {
  if (!result) return <div className="sec-empty">Running the first check…</div>;
  const action = (c) => {
    if (c.status === "ok" || c.status === "info") return null;
    if (c.id === "agent-login" || c.id === "own-credential") return <button type="button" className="sec-link" onClick={onOpenTrust}>Open cluster trust →</button>;
    if (c.id === "tls") return <span className="sec-hint">Fix: mount the router CA and set NODE_EXTRA_CA_CERTS, then remove HUB_TLS_SKIP_VERIFY.</span>;
    return null;
  };
  return (
    <div className="sec-list">
      {result.checks.map((c) => (
        <div key={c.id} className={`sec-check sec-check-${c.status}`}>
          <StatusIcon status={c.status} />
          <div className="sec-check-body">
            <div className="sec-check-title">{c.title}</div>
            <div className="sec-check-detail">{c.detail}</div>
            <div className="sec-check-foot">
              <div className="sec-tags">{(c.owasp || []).map((t, i) => <span key={t} className="sec-tag">{i === 0 ? "OWASP " : ""}{t}</span>)}</div>
              {action(c)}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Cluster trust                                                      */
/* ------------------------------------------------------------------ */

function MoveDialog({ data, onClose }) {
  const cd = useCountdown(data?.expiresAt);
  if (!data) return null;
  const rotate = data.kind === "rotate";
  return (
    <div className="sec-dialog-wrap" role="dialog" aria-modal="true" aria-label={rotate ? `Rotate ${data.cluster}'s credential` : `Move ${data.cluster} to its own credential`}>
      <div className="sec-dialog">
        <div className="sec-dialog-head">
          <div className="sec-dialog-title">{rotate ? `Rotate ${data.cluster}'s credential` : `Move ${data.cluster} to its own credential`}</div>
          <button type="button" className="sec-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="sec-step-label">1 · Store the new credential in the agent's secret (run on {data.cluster})</div>
        <CommandBox cmd={data.commands[0]} />
        <div className="sec-step-label">2 · Restart the agent</div>
        <CommandBox cmd={data.commands[1]} />
        <div className="sec-chips">
          <span className="sec-chip blue">One-time code {data.code}</span>
          {cd && <span className={"sec-chip " + (cd.seconds > 0 ? "blue" : "red")}>{cd.seconds > 0 ? `Expires in ${cd.text}` : "Expired: create a new one"}</span>}
          <span className="sec-chip blue">{data.cluster} only</span>
        </div>
        <div className="sec-note ok">
          <span>✓</span>
          <div>The credential goes straight from the hub into the cluster's secret, never through the browser. {rotate ? <>The <b>previous credential keeps working</b> until the hub sees the new one.</> : <><b>{data.cluster} keeps working on the shared token</b> until the hub sees it use the new one; then its card turns green.</>}{data.namespace !== "openshift-mcp" ? "" : " Change the namespace if the agent was installed elsewhere."}</div>
        </div>
      </div>
    </div>
  );
}

function ClusterCard({ c, onMode, onMove, onRotate, onRevoke, busy }) {
  const agent = c.agent;
  const own = c.credentialInUse === "own";
  const capable = !!agent?.authCapable;
  const actual = agent?.mode || null;
  const needs = [!own && "credential", !capable && "agent"].filter(Boolean);
  const g = c.readiness || {};
  let badge;
  if (c.pendingJoin) badge = ["Waiting to join", "blue"];
  else if (c.fallbackAt && c.desiredMode === "monitor" && Date.now() - Date.parse(c.fallbackAt) < 86400_000) badge = ["Fell back to Monitor", "red"];
  else if (actual === "enforce") badge = ["Enforced", "green"];
  else if (needs.length) badge = [`Needs ${plural(needs.length, "step")}`, "amber"];
  else if (actual === "monitor") badge = ["Monitoring", "blue"];
  else if (actual === "off") badge = ["Login off", "amber"];
  else badge = ["Not reported", "grey"];
  const counters = agent?.counters || {};
  const hubTotal = (counters.hubOk || 0) + (counters.hubBad || 0);
  const pct = hubTotal ? Math.round(((counters.hubOk || 0) / hubTotal) * 100) : null;
  const hours = g.hours != null ? g.hours : (c.monitorSince ? (Date.now() - Date.parse(c.monitorSince)) / 3600_000 : 0);
  const gate = c.gateHours || 24;
  const enforceLabel = g.ready ? "Enforce" : g.remainingHours ? `Enforce · in ${g.remainingHours} h` : "Enforce";
  const live = c.status === "live" || c.status === "registered" || c.status === "healthy";
  return (
    <div className="sec-cluster">
      <div className="sec-cluster-head">
        <span className={"sec-dot " + (live ? "ok" : c.pendingJoin ? "blue" : "grey")} />
        <span className="sec-cluster-name">{c.name}</span>
        {c.platform && <span className="sec-cluster-plat">{c.platform === "openshift" ? "OpenShift" : c.platform}</span>}
        <span className={`sec-badge ${badge[1]}`}>{badge[0]}</span>
      </div>
      {c.pendingJoin ? (
        <div className="sec-row-note">Install code created{c.createdAt ? ` ${dayMonth(c.createdAt)}` : ""}. The card fills in once the agent connects; it starts in Monitor.</div>
      ) : (
        <div className="sec-kv">
          <span>Credential</span>
          <span className={own ? "" : "sec-amber"}>
            {own ? <>Own credential ✓{c.credential?.issuedAt ? <span className="sec-muted"> · issued {dayMonth(c.credential.issuedAt)}</span> : null}{c.credential?.rotating ? <span className="sec-muted"> · rotating</span> : null}</>
              : c.credentialInUse === "shared" ? "Shared hub token (older setup)" : "Not reported yet"}
          </span>
          <span>Agent login</span>
          <span>
            {capable ? (
              <Seg
                value={agent?.pinned ? actual : c.desiredMode}
                disabled={busy || agent?.pinned}
                onChange={(m) => onMode(c, m)}
                options={[
                  { value: "off", label: "Off", tone: "amber" },
                  { value: "monitor", label: "Monitor", tone: "blue" },
                  { value: "enforce", label: enforceLabel, tone: "green", disabled: !g.ready && c.desiredMode !== "enforce", title: g.ready ? "" : g.reason || "" },
                ]}
              />
            ) : <span className="sec-muted">Older agent: cannot check credentials yet</span>}
          </span>
          {capable && actual === "enforce" && <>
            <span>Hub calls accepted</span><span>{pct == null ? "—" : `${pct}%`}<span className="sec-muted"> · {(counters.hubOk || 0).toLocaleString()} in 24 h</span></span>
            <span>Refused, 24 h</span><span>{counters.refused || 0}<span className="sec-muted"> · {counters.hubBad ? `${counters.hubBad} from the hub` : "all from outside the hub"}</span></span>
          </>}
          {capable && actual !== "enforce" && <>
            <span>Would be refused</span><span>{counters.hubBad || 0} hub calls<span className="sec-muted"> · {(counters.noCred || 0) + (counters.badCred || 0)} outside calls</span></span>
          </>}
          {capable && actual === "monitor" && own && !agent?.pinned && <>
            <span>Ready to enforce</span>
            <span className="sec-bar-row">
              <span className="sec-bar"><span style={{ width: `${Math.min(100, (hours / gate) * 100)}%` }} /></span>
              <span className="sec-muted">{Math.min(gate, Math.floor(hours))} of {gate} h</span>
            </span>
          </>}
        </div>
      )}
      {!c.pendingJoin && (
        <div className="sec-cluster-foot">
          {agent?.pinned && <div className="sec-row-note">AGENT_AUTH={agent.mode} is set on this cluster and overrides the hub (break-glass).</div>}
          {capable && actual === "enforce" && !agent?.pinned && (
            <div className="sec-row-note"><span className="sec-dot ok" /> Automatic fallback armed · break-glass: <code>AGENT_AUTH=monitor</code></div>
          )}
          {capable && actual === "monitor" && own && !g.ready && g.reason && <div className="sec-row-note">{g.reason}.</div>}
          {!!needs.length && (
            <div className="sec-actions">
              {!own && <button type="button" className="sec-btn primary" disabled={busy} onClick={() => onMove(c)}>1 · Move to own credential</button>}
              {!capable && (
                <button type="button" className="sec-btn" onClick={() => showToast(`Redeploy the agent on ${c.name} (cluster ⋮ → Redeploy, or deploy/mcp/deploy.sh). The new version starts in Monitor and keeps its credential.`, "info")}>
                  {own ? "Update agent" : "2 · Update agent"}
                </button>
              )}
            </div>
          )}
          {own && (
            <div className="sec-actions subtle">
              <button type="button" className="sec-btn small" disabled={busy} onClick={() => onRotate(c)}>Rotate credential</button>
              <button type="button" className="sec-btn small danger" disabled={busy} onClick={() => onRevoke(c)}>Revoke</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ClusterTrust({ overview, clusters, refresh, selfCheck }) {
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null);
  const run = async (fn) => {
    setBusy(true);
    try { await fn(); await refresh(); } catch (e) { showToast(e.message, "err"); } finally { setBusy(false); }
  };
  const onMode = (c, mode) => run(async () => {
    await api(`/api/security/clusters/${encodeURIComponent(c.name)}/mode`, { method: "POST", body: JSON.stringify({ mode }) });
    showToast(`${c.name}: agent login set to ${mode}. Applied with the next heartbeat.`, "ok");
  });
  const onMove = (c) => run(async () => {
    const d = await api(`/api/security/clusters/${encodeURIComponent(c.name)}/move`, { method: "POST" });
    setDialog({ ...d, kind: "move" });
  });
  const onRotate = (c) => run(async () => {
    if (!window.confirm(`Create a new credential for ${c.name}? The current one keeps working until the cluster uses the new one.`)) return;
    const d = await api(`/api/security/clusters/${encodeURIComponent(c.name)}/rotate`, { method: "POST" });
    setDialog({ ...d, kind: "rotate" });
  });
  const onRevoke = (c) => run(async () => {
    if (!window.confirm(`Revoke ${c.name}'s credential? Its agent is cut off until it gets a new credential or the shared token. Use this for a compromised cluster.`)) return;
    await api(`/api/security/clusters/${encodeURIComponent(c.name)}/revoke`, { method: "POST" });
    showToast(`${c.name}'s credential revoked`, "ok");
  });
  const setLegacy = (mode) => run(async () => {
    await api("/api/security/legacy-endpoints", { method: "POST", body: JSON.stringify({ mode }) });
    showToast(`Older agent endpoints: ${mode}`, "ok");
  });

  const cl = overview?.clusters || {};
  const hubHardened = selfCheck?.checks ? ["login", "hub-token", "admin", "agent-only"].every((id) => selfCheck.checks.find((c) => c.id === id)?.status === "ok") : null;
  const phase2Done = cl.total > 0 && cl.enforce === cl.total;
  const legacy = overview?.legacy || {};
  const sharedLeft = (clusters || []).filter((c) => c.credentialInUse === "shared").map((c) => c.name);

  return (
    <>
      <div className="sec-rollout">
        <div className="sec-rollout-title">Safe rollout: nothing is cut off</div>
        <ul>
          <li><b>Monitor before Enforce.</b> An agent first logs requests without a credential, and blocks nothing.</li>
          <li><b>Enforce unlocks after {overview?.gateHours || 24} h clean</b>: zero hub calls would have been refused.</li>
          <li><b>Automatic fallback.</b> If an enforcing agent refuses the hub, the hub moves it back to Monitor and raises an event.</li>
          <li><b>No cut-off.</b> An old credential stays valid until that cluster is seen using the new one.</li>
        </ul>
        <div className="sec-phases">
          <div className={"sec-phase " + (hubHardened ? "done" : "")}>
            <div className="sec-phase-n">PHASE 1</div><div className="sec-phase-t">Hub hardened</div>
            <div className="sec-phase-s">{hubHardened == null ? "Checking…" : hubHardened ? "✓ Done" : "See Self-check"}</div>
          </div>
          <div className={"sec-phase " + (phase2Done ? "done" : hubHardened ? "current" : "")}>
            <div className="sec-phase-n">PHASE 2</div><div className="sec-phase-t">Agent login</div>
            <div className="sec-phase-s">{cl.enforce || 0} of {cl.total || 0} clusters</div>
          </div>
          <div className={"sec-phase " + (phase2Done ? "current" : "")}>
            <div className="sec-phase-n">PHASE 3</div><div className="sec-phase-t">Change hub token</div>
            <div className="sec-phase-s">{phase2Done ? "Ready: rotate MCP_API_TOKEN" : "After phase 2"}</div>
          </div>
        </div>
      </div>

      {overview && !overview.credentialsAvailable && (
        <div className="sec-note warn"><span>!</span><div>Per-cluster credentials need the hub database or <code>HUB_CREDENTIAL_KEY</code>; until then clusters keep the shared token.</div></div>
      )}

      <div className="sec-h">Clusters</div>
      {!clusters ? <div className="sec-empty">Loading…</div> : !clusters.length ? <div className="sec-empty">No cluster has connected yet.</div> : (
        clusters.map((c) => <ClusterCard key={c.name} c={c} busy={busy} onMode={onMode} onMove={onMove} onRotate={onRotate} onRevoke={onRevoke} />)
      )}
      {!!sharedLeft.length && <div className="sec-foot-note">Working today stays working: {sharedLeft.join(", ")} keep{sharedLeft.length === 1 ? "s" : ""} using the shared token until step 1 is done.</div>}

      <div className="sec-card">
        <div className="sec-card-head">
          <div className="sec-card-title">Older agent endpoints</div>
          <span className={"sec-badge " + (legacy.mode === "enforce" ? "green" : "blue")}>{legacy.mode === "enforce" ? "Enforced" : "Monitoring"}</span>
        </div>
        <div className="sec-card-text">
          <code>/api/agent/register</code>, <code>heartbeat</code> and <code>report</code> served the first agent build without a login.
          {" "}{legacy.unsigned24h ? `${plural(legacy.unsigned24h, "unsigned call")} in the last 24 h: update those agents before enforcing.` : "Nothing used them without a credential in the last 24 h."}
        </div>
        <Seg value={legacy.mode || "monitor"} disabled={busy} onChange={(m) => setLegacy(m)} options={[{ value: "monitor", label: "Monitor", tone: "blue" }, { value: "enforce", label: "Enforce", tone: "green" }]} />
      </div>

      <MoveDialog data={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Events                                                             */
/* ------------------------------------------------------------------ */

const EVENT_FILTERS = [
  { key: "", label: "All" },
  { key: "blocked", label: "Blocked" },
  { key: "credentials", label: "Credentials" },
  { key: "modes", label: "Mode changes" },
];
const EVENT_TONE = { blocked: "red", fallback: "red", ignored: "amber", logged: "amber", credential: "blue", join: "blue", mode: "green", config: "blue", check: "blue" };

function Events() {
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState(null);
  const load = useCallback(() => {
    api(`/api/security/events?limit=150${filter ? `&type=${filter}` : ""}`).then((d) => setRows(d.events || [])).catch((e) => { setRows([]); showToast(e.message, "err"); });
  }, [filter]);
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, [load]);
  return (
    <>
      <div className="sec-filters">
        {EVENT_FILTERS.map((f) => (
          <button key={f.key || "all"} type="button" className={"sec-filter" + (filter === f.key ? " on" : "")} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>
      {!rows ? <div className="sec-empty">Loading…</div> : !rows.length ? <div className="sec-empty">Nothing recorded{filter ? " for this filter" : ""} yet.</div> : (
        <div className="sec-events">
          {rows.map((e) => {
            const [kind, ...rest] = String(e.title).split(" · ");
            const hasKind = rest.length > 0 && kind.length < 40;
            const meta = [e.detail, e.path && !String(e.detail).includes(e.path) ? e.path : null, e.client && e.client !== "unknown" ? `client ${e.client}` : null, e.user ? `by ${e.user}` : null].filter(Boolean).join(" · ");
            return (
              <div key={e.id} className="sec-event">
                <span className="sec-event-time" title={e.at}>{hhmm(e.lastAt || e.at)}</span>
                <div className="sec-event-body">
                  <div className="sec-event-title">
                    {hasKind ? <><span className={`sec-tone-${EVENT_TONE[e.type] || "blue"}`}>{kind}</span> · {rest.join(" · ")}</> : <span>{e.title}</span>}
                    {e.count > 1 && <span className="sec-count">×{e.count}</span>}
                    {e.severity === "critical" && <span className="sec-badge red small">critical</span>}
                  </div>
                  {meta && <div className="sec-event-meta">{meta}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  AI screening                                                       */
/* ------------------------------------------------------------------ */

function AIScreening() {
  const [airs, setAirs] = useState(null);
  const [form, setForm] = useState({ mode: "off", endpoint: "", apiKey: "", profile: "", failMode: "allow" });
  const [llm, setLlm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState(null);

  const load = useCallback(() => {
    api("/api/security/airs").then((a) => { setAirs(a); setForm({ mode: a.mode, endpoint: a.endpoint || "", apiKey: "", profile: a.profile || "", failMode: a.failMode || "allow" }); }).catch(() => {});
    fetch("/api/settings/llm", { credentials: "same-origin" }).then((r) => r.json()).then(setLlm).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (patch = {}) => {
    setBusy(true);
    try {
      const body = { ...form, ...patch };
      if (!body.apiKey) delete body.apiKey;
      const a = await api("/api/security/airs", { method: "PUT", body: JSON.stringify(body) });
      setAirs(a);
      setForm((f) => ({ ...f, ...patch, apiKey: "" }));
      showToast("Prisma AIRS settings saved", "ok");
    } catch (e) { showToast(e.message, "err"); } finally { setBusy(false); }
  };
  const runTest = async () => {
    setBusy(true); setTest(null);
    try {
      if (form.apiKey || form.endpoint !== (airs?.endpoint || "") || form.profile !== (airs?.profile || "")) await save();
      const r = await api("/api/security/airs/test", { method: "POST" });
      setTest({ ok: true, msg: `Connected in ${r.ms} ms · verdict ${r.action}${r.category ? ` (${r.category})` : ""}` });
    } catch (e) { setTest({ ok: false, msg: e.message }); } finally { setBusy(false); }
  };

  const defProv = llm?.defaultProvider || llm?.defaults?.provider;
  const prov = defProv && llm?.providers?.[defProv];
  const provName = { azure: "Azure OpenAI", openai: "OpenAI", anthropic: "Anthropic", ollama: "Ollama", private: "Private AI" }[defProv] || defProv;
  const stats = airs?.stats || {};
  const status = !airs ? null : !airs.configured ? ["Not connected", "amber"] : airs.mode === "block" ? ["Blocking", "green"] : airs.mode === "monitor" ? ["Monitoring", "blue"] : ["Configured · off", "grey"];

  return (
    <>
      <div className="sec-card">
        <div className="sec-card-head">
          <div className="sec-card-title">Model credentials</div>
          <span className="sec-badge green">Hub only</span>
        </div>
        <div className="sec-kv">
          <span>{provName ? `${provName} key` : "Model key"}</span><span className="sec-mono">{prov?.apiKey ? prov.apiKey.replace(/^\*+/, "••••••••") : defProv === "private" ? "On-prem models, no key" : "Not configured"}</span>
          <span>Agents receive</span><span className="sec-mono">hub-managed</span>
          <span>Allowed endpoints</span><span>Configured providers only</span>
        </div>
      </div>

      <div className="sec-card">
        <div className="sec-card-head">
          <div className="sec-card-title">Prisma AIRS runtime screening</div>
          {status && <span className={`sec-badge ${status[1]}`}>{status[0]}</span>}
        </div>
        <div className="sec-card-text">Checks each prompt (with the tool results the model is about to read) before the model, and each answer after it, at the hub. Agents are covered because all their model calls pass through the hub.</div>

        <label className="sec-label">Mode</label>
        <Seg value={form.mode} disabled={busy} onChange={(mode) => save({ mode })} options={[{ value: "off", label: "Off" }, { value: "monitor", label: "Monitor", tone: "blue" }, { value: "block", label: "Block", tone: "green" }]} />

        <label className="sec-label" htmlFor="sec-airs-endpoint">API endpoint</label>
        <input id="sec-airs-endpoint" className="sec-input" value={form.endpoint} placeholder="From your Prisma AIRS tenant, e.g. https://service.api.aisecurity.paloaltonetworks.com" onChange={(e) => setForm({ ...form, endpoint: e.target.value })} />

        <label className="sec-label" htmlFor="sec-airs-key">API key (stored on the hub)</label>
        <input id="sec-airs-key" className="sec-input" type="password" autoComplete="off" value={form.apiKey} placeholder={airs?.apiKey || "Paste key"} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />

        <label className="sec-label" htmlFor="sec-airs-profile">AI security profile</label>
        <input id="sec-airs-profile" className="sec-input" value={form.profile} placeholder="e.g. tcs-agentic-ops" onChange={(e) => setForm({ ...form, profile: e.target.value })} />

        <label className="sec-label">If Prisma AIRS does not answer in {Math.round((airs?.timeoutMs || 2000) / 1000)} s</label>
        <Seg value={form.failMode} disabled={busy} onChange={(failMode) => setForm({ ...form, failMode })} options={[{ value: "allow", label: "Allow and log", tone: "blue" }, { value: "block", label: "Block", tone: "amber" }]} />

        <div className="sec-actions">
          <button type="button" className="sec-btn primary" disabled={busy} onClick={runTest}>Test connection</button>
          <button type="button" className="sec-btn" disabled={busy} onClick={() => save()}>Save</button>
          <span className="sec-muted">Off by default; nothing changes until you turn it on.</span>
        </div>
        {test && <div className={"sec-note " + (test.ok ? "ok" : "warn")}><span>{test.ok ? "✓" : "!"}</span><div>{test.msg}</div></div>}
        {airs?.configured && (
          <div className="sec-stats">
            <span><b>{stats.scanned || 0}</b> scanned</span>
            <span><b>{stats.flagged || 0}</b> flagged</span>
            <span><b>{stats.blocked || 0}</b> blocked</span>
            <span><b>{stats.errors || 0}</b> no answer</span>
            {stats.lastVerdict && <span className="sec-muted">last {stats.lastVerdict.action} at {hhmm(stats.lastVerdict.at)}</span>}
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Tab                                                                */
/* ------------------------------------------------------------------ */

export default function SecurityTab() {
  const [sub, setSub] = useState("check");
  const [overview, setOverview] = useState(null);
  const [checks, setChecks] = useState(null);
  const [clusters, setClusters] = useState(null);
  const [running, setRunning] = useState(false);

  const refresh = useCallback(async () => {
    const [o, c] = await Promise.all([api("/api/security/overview").catch(() => null), api("/api/security/clusters").catch(() => null)]);
    if (o) setOverview(o);
    if (c) setClusters(c.clusters || []);
  }, []);

  useEffect(() => {
    refresh();
    api("/api/security/checks").then(setChecks).catch((e) => showToast(e.message, "err"));
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  const runNow = async () => {
    setRunning(true);
    try { setChecks(await api("/api/security/check", { method: "POST" })); await refresh(); showToast("Self-check finished", "ok"); }
    catch (e) { showToast(e.message, "err"); }
    finally { setRunning(false); }
  };

  const summary = checks?.summary || overview?.selfCheck?.summary;
  const scored = summary ? (summary.ok || 0) + (summary.warn || 0) + (summary.fail || 0) : 0;
  const cl = overview?.clusters || {};
  const totals = useMemo(() => ({ ok: summary?.ok || 0, total: scored }), [summary, scored]);

  return (
    <div className="sec-tab">
      <div className="sec-hero">
        <div className="sec-hero-top">
          <Ring ok={totals.ok} total={totals.total} />
          <div className="sec-hero-text">
            <div className="sec-hero-title">Platform security</div>
            <div className="sec-hero-sub">
              {checks ? `${totals.ok} of ${totals.total} checks passed${summary?.fail ? ` · ${summary.fail} failing` : ""} · checked ${hhmm(checks.ranAt)} · runs every hour` : "Checking…"}
            </div>
            <div className="sec-hero-sub">The hub tests its own endpoints the way an attacker would.</div>
          </div>
          <button type="button" className="sec-btn primary" disabled={running} onClick={runNow}>{running ? "Checking…" : "Run check now"}</button>
        </div>
        <div className="sec-stat-row">
          <div className="sec-stat"><div className="sec-stat-v">{cl.enforce || 0} / {cl.total || 0}</div><div className="sec-stat-l">clusters enforce agent login</div></div>
          <div className="sec-stat"><div className="sec-stat-v">{overview?.blocked24h ?? "—"}</div><div className="sec-stat-l">requests blocked, last 24 h</div></div>
          <div className="sec-stat"><div className="sec-stat-v green">Hub only</div><div className="sec-stat-l">where the model key lives</div></div>
        </div>
      </div>

      <div className="sec-subtabs" role="tablist">
        {SUBS.map((s) => (
          <button key={s.key} type="button" role="tab" aria-selected={sub === s.key} className={"sec-subtab" + (sub === s.key ? " on" : "")} onClick={() => setSub(s.key)}>{s.label}</button>
        ))}
      </div>

      {sub === "check" && <SelfCheck result={checks} onOpenTrust={() => setSub("trust")} />}
      {sub === "trust" && <ClusterTrust overview={overview} clusters={clusters} refresh={refresh} selfCheck={checks} />}
      {sub === "events" && <Events />}
      {sub === "airs" && <AIScreening />}
    </div>
  );
}
