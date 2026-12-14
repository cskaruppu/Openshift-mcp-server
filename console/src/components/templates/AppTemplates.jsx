// App Deployment Agent — bring your own templates.
//
// Templates tab   the catalog the platform team keeps in Git: type, version,
//                 parameters, built-in checks, owner, usage, state; a reviewer
//                 approves, rejects or retires a version here.
// Sources tab     where templates come from and where GitOps changes go.
// Deployments     (in SopAgent) OnboardingReview: template per tier, values
//                 with their source, validation, deterministic render — then
//                 DeliveryChoice: apply now, or a pull request for Argo CD.

import { useState, useEffect, useMemo, useCallback } from "react";
import { showToast } from "../../store/toastStore";

const withCluster = (path, cluster) => (cluster ? `${path}${path.includes("?") ? "&" : "?"}cluster=${encodeURIComponent(cluster)}` : path);

export async function tplApi(path, { method = "GET", body, cluster } = {}) {
  const r = await fetch(withCluster(path, cluster), {
    method, credentials: "same-origin",
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw Object.assign(new Error(d.error || `HTTP ${r.status}`), { data: d });
  return d;
}

/** Catalog + settings + tool versions, shared by the tabs and the Deployments flow. */
export function useTemplateInfo() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const reload = useCallback(async () => {
    try { setInfo(await tplApi("/api/app-templates")); setError(null); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { info, error, reload };
}

const fmt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const STATE = { approved: ["ok", "Approved"], proposed: ["warn", "Proposed"], rejected: ["bad", "Rejected"], retired: ["", "Retired"], removed: ["", "Removed from Git"] };
const SOURCE = { document: ["info", "document"], ai: ["info", "AI extracted"], assumption: ["warn", "AI assumption"], confirmed: ["ok", "assumption confirmed"], reviewer: ["ok", "reviewer"], template: ["", "template default"] };
const Chip = ({ kind = "", children, title }) => <span className={`byt-chip ${kind}`} title={title}>{children}</span>;
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > 60 ? s.slice(0, 57) + "…" : s; };

/** Tiny YAML for a values preview (plain objects, arrays, scalars). */
export function valuesYaml(obj, indent = 0) {
  const pad = "  ".repeat(indent);
  const scalar = (v) => (typeof v === "string" ? (/^[\w./:@-]+$/.test(v) && !/^(true|false|null|yes|no|\d+(\.\d+)?)$/i.test(v) ? v : JSON.stringify(v)) : JSON.stringify(v));
  if (Array.isArray(obj)) return obj.length ? obj.map((v) => (v && typeof v === "object" ? `${pad}-\n${valuesYaml(v, indent + 1)}` : `${pad}- ${scalar(v)}`)).join("\n") : `${pad}[]`;
  return Object.entries(obj || {}).map(([k, v]) => {
    if (v && typeof v === "object" && (Array.isArray(v) ? v.length : Object.keys(v).length)) {
      if (Array.isArray(v) && v.every((x) => typeof x !== "object")) return `${pad}${k}: [${v.map(scalar).join(", ")}]`;
      return `${pad}${k}:\n${valuesYaml(v, indent + 1)}`;
    }
    return `${pad}${k}: ${v && typeof v === "object" ? (Array.isArray(v) ? "[]" : "{}") : scalar(v)}`;
  }).join("\n");
}

/* ─────────────────────────────── Templates tab ─────────────────────────────── */

const PROTO = { grpc: "gRPC", http: "HTTP", tcp: "TCP" };
const getIn = (o, p) => String(p).split(".").reduce((c, k) => (c && typeof c === "object" ? c[k] : undefined), o);

export function TemplatesView({ info, error, reload }) {
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await tplApi("/api/app-templates/sync", { method: "POST" });
      showToast(`Synced ${String(r.commit).slice(0, 8)} · ${r.added} new, ${r.changed} changed, ${r.removed} removed`, "ok");
      await reload();
    } catch (e) { showToast("Sync failed: " + e.message, "err"); await reload(); } finally { setSyncing(false); }
  };
  if (error) return <div className="byt-err">Could not load templates: {error}</div>;
  if (!info) return <div className="byt-muted">Loading templates…</div>;
  const items = info.items || [];
  const fromGit = items.filter((t) => t.source?.kind === "git" && t.state !== "removed");
  const n = (s) => fromGit.filter((t) => t.state === s).length;
  return (
    <div className="byt">
      <div className="byt-row between">
        <div className="byt-muted">
          {info.source ? <>Source: <span className="byt-mono">{info.source.webUrl || info.source.repoUrl}</span>{info.source.path ? <> / <span className="byt-mono">{info.source.path}</span></> : null} · branch {info.source.ref} · commit <span className="byt-mono">{String(info.source.commit || "").slice(0, 8)}</span> · synced {fmt(info.syncedAt)} · {fromGit.length} template version{fromGit.length === 1 ? "" : "s"} from Git ({n("approved")} approved, {n("proposed")} proposed)</>
            : info.settings?.templatesRepoUrl ? <>Source: <span className="byt-mono">{info.settings.templatesRepoUrl}</span> · not synced yet</>
            : <>No template repository yet — set one under <b>Sources</b>, or add a template by hand.</>}
        </div>
        <div className="byt-row">
          <button className="byt-btn" onClick={sync} disabled={syncing || !info.settings?.templatesRepoUrl}>{syncing ? "Syncing…" : "Sync now"}</button>
          <button className="byt-btn p" onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "Add template"}</button>
        </div>
      </div>
      {info.lastError && <div className="byt-err">Last sync failed {fmt(info.lastError.at)}: {info.lastError.message}</div>}
      {(!info.tools?.helm || !info.tools?.kustomize) && (
        <div className="byt-warn">
          {!info.tools?.helm && "Helm is not installed in this server image — Helm charts cannot be checked or rendered. "}
          {!info.tools?.kustomize && "Kustomize is not installed — Kustomize bases cannot be checked or rendered. "}
          Rebuild the image with template tools (TEMPLATE_TOOLS=true, the default). OpenShift Templates need no tool.
        </div>
      )}
      {adding && <AddTemplate onDone={async () => { setAdding(false); await reload(); }} />}
      <div className="byt-scroll">
        <table className="byt-table">
          <thead><tr><th>Template</th><th>Type</th><th>Version</th><th>Parameters</th><th>Built-in checks</th><th>Owner</th><th>Used by</th><th>State</th></tr></thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.id} className={`click ${t.state === "proposed" ? "hl" : ""} ${open === t.id ? "on" : ""}`} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <td><b>{t.name}</b><div className="byt-muted">{t.description || "—"}</div></td>
                <td>{t.typeLabel}</td>
                <td className="byt-mono">{t.version}</td>
                <td>{t.parameters} · <span className="byt-muted">{t.schemaKind}</span></td>
                <td>
                  {t.checks?.cis ? <Chip kind={t.checks.cis.passed === t.checks.cis.total ? "ok" : "warn"}>CIS {t.checks.cis.passed}/{t.checks.cis.total}</Chip> : null}
                  {t.checks?.restricted !== undefined && t.checks?.restricted !== null ? <Chip kind={t.checks.restricted ? "ok" : "bad"}>restricted SCC</Chip> : null}
                  {t.checks && !t.checks.ok && <div className="byt-muted">{(t.checks.failing || []).join(", ")}</div>}
                </td>
                <td>{t.owner || "—"}</td>
                <td>{t.usedBy ? `${t.usedBy} app${t.usedBy === 1 ? "" : "s"}` : "—"}</td>
                <td><Chip kind={STATE[t.state]?.[0]}>{STATE[t.state]?.[1] || t.state}</Chip>{t.exception && <Chip kind="warn" title={t.exception.reason}>exception</Chip>}{t.note && t.state !== "approved" && <div className="byt-muted">{t.note}</div>}</td>
              </tr>
            ))}
            <tr className="muted-row"><td><b>TCS built-in generator</b><div className="byt-muted">used when no template fits, and for the namespace baseline</div></td><td>Built in</td><td className="byt-mono">—</td><td>any tier</td><td><Chip kind="ok">CIS</Chip><Chip kind="ok">restricted SCC</Chip></td><td>TCS</td><td>fallback</td><td><Chip>Always on</Chip></td></tr>
          </tbody>
        </table>
      </div>
      {open && <TemplateDetail id={open} onChanged={reload} />}
      <div className="byt-note">A template is used only when <b>Approved</b>. Every version is checked on sync: its schema must not expose a security setting, it must render offline, and every pod must pass the restricted SCC and the CIS workload controls on its default render — or it stays <b>Proposed</b>. Changed content under the same version number goes back to Proposed.</div>
    </div>
  );
}

function TemplateDetail({ id, onChanged }) {
  const [t, setT] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(null);
  const load = useCallback(async () => { try { setT(await tplApi(`/api/app-templates/t/${encodeURIComponent(id)}`)); } catch (e) { showToast(e.message, "err"); } }, [id]);
  useEffect(() => { setT(null); setReason(""); load(); }, [load]);
  const act = async (decision) => {
    setBusy(decision);
    try {
      if (decision === "recheck") await tplApi(`/api/app-templates/t/${encodeURIComponent(id)}/recheck`, { method: "POST" });
      else await tplApi(`/api/app-templates/t/${encodeURIComponent(id)}/decision`, { method: "POST", body: { decision, reason } });
      showToast(`${id}: ${decision === "recheck" ? "checked again" : decision}`, "ok");
      setReason(""); await load(); await onChanged?.();
    } catch (e) { showToast(e.message, "err"); } finally { setBusy(null); }
  };
  if (!t) return <div className="byt-box byt-muted">Loading {id}…</div>;
  const params = [];
  const walk = (s, pre) => { for (const [k, v] of Object.entries(s?.properties || {})) { const p = pre ? `${pre}.${k}` : k; if (v?.type === "object" && v.properties && pre.split(".").length < 2) walk(v, p); else params.push({ p, type: v?.type || (v?.enum ? "enum" : "—"), def: v?.default !== undefined ? v.default : getIn(t.defaults, p), desc: v?.description || v?.title || "", gen: v?.["x-generated"] }); } };
  walk(t.schema || {}, "");
  const failed = (t.checks?.items || []).some((i) => !i.ok);
  return (
    <div className="byt-box byt-detail">
      <div className="byt-row between">
        <div><b>{t.name} {t.version}</b> <Chip kind={STATE[t.state]?.[0]}>{STATE[t.state]?.[1] || t.state}</Chip> <span className="byt-muted">{t.typeLabel} · owner {t.owner || "—"}{t.source?.kind === "git" ? <> · <span className="byt-mono">{t.source.root}</span> @ <span className="byt-mono">{String(t.source.commit || "").slice(0, 8)}</span></> : t.source?.kind === "upload" ? ` · uploaded by ${t.source.by}` : ""}</span></div>
        <span className="byt-muted byt-mono">{String(t.digest || "").slice(0, 19)}…</span>
      </div>
      <div className="byt-g2">
        <div>
          <p className="byt-k">Checks{t.checks?.checkedAt ? ` · ${fmt(t.checks.checkedAt)}` : ""}{t.checks?.renderer ? ` · ${t.checks.renderer}` : ""}</p>
          {(t.checks?.items || []).map((i) => (
            <div key={i.id} className={`byt-check ${i.ok ? "ok" : "bad"}`}><b>{i.ok ? "✓" : "✕"} {i.label}</b><div className="byt-muted">{i.detail}</div></div>
          ))}
          {t.exception && <div className="byt-warn">Approved as an exception by {t.exception.by} ({fmt(t.exception.at)}): {t.exception.reason}</div>}
          <p className="byt-k" style={{ marginTop: 10 }}>Fits</p>
          <div className="byt-muted">
            {t.match?.images?.length ? <>images {t.match.images.join(", ")} · </> : null}
            {t.match?.protocols?.length ? <>protocols {t.match.protocols.join(", ")} · </> : null}
            {t.match?.roles?.length ? <>roles {t.match.roles.join(", ")}</> : null}
            {t.match?.exposed !== undefined ? <> · {t.match.exposed ? "exposed only" : "internal only"}</> : null}
            {t.match?.inferred ? <> · <i>inferred from the name — declare it in tcs-template.yaml</i></> : null}
          </div>
        </div>
        <div>
          <p className="byt-k">{params.length} values the AI may set</p>
          <div className="byt-scroll small">
            <table className="byt-table compact">
              <thead><tr><th>Value</th><th>Type</th><th>Default</th></tr></thead>
              <tbody>{params.map((x) => <tr key={x.p}><td className="byt-mono" title={x.desc}>{x.p}</td><td>{x.gen ? "generated" : x.type}</td><td className="byt-mono">{x.def === undefined ? "—" : short(x.def)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="byt-actions">
        <input className="byt-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={failed ? "Reason (required to approve a version whose checks failed — at least 15 characters)" : "Reason (required to reject)"} />
        {["proposed", "rejected"].includes(t.state) && <button className="byt-btn p" disabled={!!busy} onClick={() => act("approve")}>{busy === "approve" ? "Approving…" : failed ? "Approve as exception" : "Approve"}</button>}
        {t.state === "proposed" && <button className="byt-btn" disabled={!!busy} onClick={() => act("reject")}>Reject</button>}
        {t.state === "approved" && <button className="byt-btn" disabled={!!busy} onClick={() => act("retire")}>Retire</button>}
        {["rejected", "retired"].includes(t.state) && <button className="byt-btn" disabled={!!busy} onClick={() => act("reopen")}>Reopen</button>}
        <button className="byt-btn" disabled={!!busy} onClick={() => act("recheck")}>{busy === "recheck" ? "Checking…" : "Check again"}</button>
      </div>
      {(t.history || []).length > 0 && (
        <details className="byt-hist"><summary>History ({t.history.length})</summary>
          {[...t.history].reverse().map((h, i) => <div key={i} className="byt-muted">{fmt(h.at)} · {h.by} · {h.action}{h.text && h.text !== h.action ? ` — ${h.text}` : ""}</div>)}
        </details>
      )}
    </div>
  );
}

function AddTemplate({ onDone }) {
  const [mode, setMode] = useState("yaml");
  const [yaml, setYaml] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      let body;
      if (mode === "yaml") body = { yaml };
      else {
        const buf = await file.arrayBuffer();
        let bin = ""; const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        body = { tgz: btoa(bin) };
      }
      const r = await tplApi("/api/app-templates/upload", { method: "POST", body });
      showToast(`Added ${r.added.map((t) => `${t.name} ${t.version}`).join(", ")} — waiting for a reviewer`, "ok");
      await onDone();
    } catch (e) { showToast("Add failed: " + e.message, "err"); } finally { setBusy(false); }
  };
  return (
    <div className="byt-box">
      <div className="byt-seg">
        <button className={mode === "yaml" ? "on" : ""} onClick={() => setMode("yaml")}>Paste an OpenShift Template</button>
        <button className={mode === "tgz" ? "on" : ""} onClick={() => setMode("tgz")}>Upload a Helm chart (.tgz)</button>
      </div>
      {mode === "yaml"
        ? <textarea className="byt-code" rows={8} value={yaml} onChange={(e) => setYaml(e.target.value)} spellCheck={false} placeholder={"apiVersion: template.openshift.io/v1\nkind: Template\nmetadata:\n  name: my-template\n  annotations:\n    tcs.io/version: 1.0.0\nparameters: …\nobjects: …"} />
        : <input type="file" accept=".tgz,.tar.gz" onChange={(e) => setFile(e.target.files?.[0] || null)} />}
      <div className="byt-row" style={{ marginTop: 8 }}>
        <button className="byt-btn p" disabled={busy || (mode === "yaml" ? !yaml.trim() : !file)} onClick={submit}>{busy ? "Checking…" : "Add and check"}</button>
        <span className="byt-muted">Templates added by hand are checked like any other and always wait for a reviewer. Keep them in Git for the full trail.</span>
      </div>
    </div>
  );
}

/* ──────────────────────────────── Sources tab ──────────────────────────────── */

export function SourcesView({ info, reload }) {
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (info?.settings && !f) setF({ ...info.settings }); }, [info, f]);
  if (!f) return <div className="byt-muted">Loading…</div>;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      const keys = ["templatesRepoUrl", "templatesBranch", "templatesPath", "appsRepoUrl", "appsBranch", "appsPath", "argoNamespace", "argoProject", "argoAutoSync", "approval", "syncMinutes"];
      await tplApi("/api/app-templates/settings", { method: "PUT", body: Object.fromEntries(keys.map((k) => [k, f[k]])) });
      showToast("Sources saved", "ok"); setF(null); await reload();
    } catch (e) { showToast("Save failed: " + e.message, "err"); } finally { setBusy(false); }
  };
  const Tok = ({ t }) => !t ? null : t.configured ? <Chip kind="ok">token configured ({t.env})</Chip> : <Chip kind="bad" title={`Add ${t.env} to the server's Kubernetes Secret`}>no token — add {t.env}</Chip>;
  return (
    <div className="byt byt-sources">
      <div className="byt-box">
        <p className="byt-k">Template repository · where the platform team keeps approved templates</p>
        <label>Repository URL <input className="byt-input" value={f.templatesRepoUrl || ""} onChange={set("templatesRepoUrl")} placeholder="https://github.com/your-org/app-templates.git" /></label>
        <div className="byt-g3">
          <label>Branch <input className="byt-input" value={f.templatesBranch || ""} onChange={set("templatesBranch")} placeholder="default branch" /></label>
          <label>Folder <input className="byt-input" value={f.templatesPath || ""} onChange={set("templatesPath")} placeholder="repository root" /></label>
          <label>Sync every (minutes, 0 = manual) <input className="byt-input" type="number" min="0" max="1440" value={f.syncMinutes ?? 60} onChange={set("syncMinutes")} /></label>
        </div>
        <Tok t={info.settings?.templatesToken} />
      </div>
      <div className="byt-box">
        <p className="byt-k">GitOps repository · where onboarding pull requests go</p>
        <label>Repository URL <input className="byt-input" value={f.appsRepoUrl || ""} onChange={set("appsRepoUrl")} placeholder="https://github.com/your-org/apps.git" /></label>
        <div className="byt-g3">
          <label>Branch <input className="byt-input" value={f.appsBranch || ""} onChange={set("appsBranch")} placeholder="default branch" /></label>
          <label>Folder <input className="byt-input" value={f.appsPath || ""} onChange={set("appsPath")} placeholder="apps" /></label>
          <label>Argo CD namespace <input className="byt-input" value={f.argoNamespace || ""} onChange={set("argoNamespace")} /></label>
        </div>
        <div className="byt-g3">
          <label>Argo CD project <input className="byt-input" value={f.argoProject || ""} onChange={set("argoProject")} /></label>
          <label className="byt-inline"><input type="checkbox" checked={!!f.argoAutoSync} onChange={set("argoAutoSync")} /> Argo CD syncs automatically after merge</label>
        </div>
        <Tok t={info.settings?.appsToken} />
      </div>
      <div className="byt-box">
        <p className="byt-k">Approval</p>
        <label className="byt-inline"><input type="radio" name="appr" checked={f.approval !== "reviewer"} onChange={() => setF({ ...f, approval: "checks" })} /> Approve a version from Git automatically when every check passes</label>
        <label className="byt-inline"><input type="radio" name="appr" checked={f.approval === "reviewer"} onChange={() => setF({ ...f, approval: "reviewer" })} /> Every new version waits for a reviewer</label>
        <div className="byt-muted">A version whose checks fail always waits — only an administrator can approve it, with a recorded reason. Pre-release versions (1.2.0-rc1) always wait for a reviewer and never replace a stable release in matching.</div>
      </div>
      <div className="byt-row between">
        <span className="byt-muted">Template tools in this server: Helm {info.tools?.helm || "not installed"} · Kustomize {info.tools?.kustomize || "not installed"} · OpenShift Templates built in. Tokens are read from the server's secret and never shown here.</span>
        <button className="byt-btn p" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save sources"}</button>
      </div>
    </div>
  );
}

/* ───────────────────────── Deployments: values review ───────────────────────── */

export function OnboardingReview({ run, setRun, info, onRendered, rendered, onViewYaml }) {
  const [sel, setSel] = useState(() => (run.tiers.find((t) => !t.validation?.ok || t.assumptions?.length) || run.tiers.find((t) => t.template) || run.tiers[0])?.tier);
  const [busy, setBusy] = useState(null);
  const [edit, setEdit] = useState(null); // { path, value }
  const [fix, setFix] = useState({});    // `${tier}|${path}` → value
  const [show, setShow] = useState(null); // "yaml" | "diff"
  const tp = run.tiers.find((t) => t.tier === sel) || run.tiers[0];
  const approved = (info?.items || []).filter((t) => t.state === "approved");
  const invalid = run.tiers.filter((t) => !t.validation?.ok);
  const open = run.tiers.reduce((n, t) => n + (t.assumptions?.length || 0), 0);
  const templated = run.tiers.filter((t) => t.template).length;
  const r = run.render;

  const change = async (tier, body, label) => {
    setBusy(label || "change");
    try { setRun(await tplApi(`/api/app-templates/runs/${run.id}/tier`, { method: "POST", cluster: run.cluster, body: { tier, ...body } })); }
    catch (e) { showToast(e.message, "err"); } finally { setBusy(null); }
  };
  const parse = (v) => { const s = String(v).trim(); if (/^-?\d+$/.test(s)) return Number(s); if (s === "true" || s === "false") return s === "true"; if (/^[[{]/.test(s)) { try { return JSON.parse(s); } catch { /* text */ } } return s; };
  const render = async () => {
    setBusy("render");
    try {
      const d = await tplApi(`/api/app-templates/runs/${run.id}/render`, { method: "POST", cluster: run.cluster });
      setRun(d.run); onRendered(d);
      showToast(`Rendered ${d.run.render.totals.objects} objects from ${d.run.render.totals.templated} template tier(s)`, "ok");
    } catch (e) {
      showToast("Render stopped: " + e.message, "err");
      try { setRun(await tplApi(`/api/app-templates/runs/${run.id}`, { cluster: run.cluster })); } catch { /* keep */ }
    } finally { setBusy(null); }
  };
  const fixes = (run.history || []).filter((h) => h.kind === "fix");
  const lines = useMemo(() => valuesYaml(tp?.values || {}).split("\n").filter(Boolean).length, [tp]);

  return (
    <div className="byt byt-review">
      <div className="byt-row between">
        <div><b>Onboarding {run.appName}</b> <span className="byt-muted">from <span className="byt-mono">{run.source?.name || run.source?.url || "pasted text"}</span> → {run.cluster}/{run.namespace} · values read by {run.extractedBy === "ai" ? "the model from prose" : "the table reader"} · AI fills values only, never YAML</span></div>
        <span className="byt-mono byt-muted">{run.id}</span>
      </div>
      <p className="byt-k">{run.tiers.length} tiers matched · {templated} to your templates · {run.tiers.length - templated} to the built-in generator</p>
      <div className="byt-tiers">
        {run.tiers.map((t) => {
          const st = !t.validation?.ok ? "bad" : t.assumptions?.length ? "warn" : "ok";
          return (
            <button key={t.tier} className={`byt-tier ${sel === t.tier ? "on" : ""}`} onClick={() => { setSel(t.tier); setEdit(null); }}>
              <span className={`byt-dot ${st}`} /><b>{t.tier}</b>
              <span className="tpl">{t.template ? `${t.template.name} ${t.template.version}` : "built-in generator"}</span>
              <span className="m">{PROTO[t.protocol] || t.protocol} · {t.expose ? "exposed" : "internal"} · {t.match?.reason?.replace(/ · .*$/, "")}</span>
            </button>
          );
        })}
      </div>

      {tp && (
        <div className="byt-g2 wide">
          <div className="byt-box">
            <p className="byt-k">{tp.tier} · {tp.template ? `values for ${tp.template.name} ${tp.template.version}` : "built with the built-in generator"}</p>
            <div className="byt-scroll small">
              <table className="byt-table compact">
                <thead><tr><th>Value</th><th>Set to</th><th>Source</th></tr></thead>
                <tbody>
                  {(tp.rows || []).map((x) => (
                    <tr key={x.path}>
                      <td className="byt-mono">{x.path}</td>
                      <td className="byt-mono" title={JSON.stringify(x.value)}>{short(x.value)}</td>
                      <td><Chip kind={SOURCE[x.source]?.[0]}>{SOURCE[x.source]?.[1] || x.source}</Chip> <span className="byt-muted">{x.note}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(tp.notApplied || []).length > 0 && <div className="byt-muted" style={{ marginTop: 6 }}>In the document, no place in this template: {tp.notApplied.map((n) => `${n.fact} (${short(n.value)})`).join(", ")} — the template decides these.</div>}
            {edit && (
              <div className="byt-row" style={{ marginTop: 8 }}>
                <input className="byt-input mono" list="byt-paths" value={edit.path} onChange={(e) => setEdit({ ...edit, path: e.target.value })} placeholder="value path, e.g. replicas" />
                <datalist id="byt-paths">{(tp.rows || []).map((x) => <option key={x.path} value={x.path} />)}</datalist>
                <input className="byt-input mono" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} placeholder="new value" />
                <button className="byt-btn p" disabled={!edit.path || busy} onClick={async () => { await change(tp.tier, { set: { [edit.path]: parse(edit.value) } }, "edit"); setEdit(null); }}>Save</button>
                <button className="byt-btn" onClick={() => setEdit(null)}>Cancel</button>
              </div>
            )}
            <div className="byt-row" style={{ marginTop: 8 }}>
              {tp.template && !edit && <button className="byt-btn" onClick={() => setEdit({ path: "", value: "" })} disabled={["pr_open", "pr_merged"].includes(run.status)}>Edit a value</button>}
              <select className="byt-input" value={tp.template?.id || "builtin"} disabled={!!busy || ["pr_open", "pr_merged"].includes(run.status)} onChange={(e) => change(tp.tier, { template: e.target.value }, "template")}>
                <option value="builtin">Built-in generator</option>
                {approved.map((t) => <option key={t.id} value={t.id}>{t.name} {t.version} ({t.typeLabel})</option>)}
              </select>
              {(tp.assumptions || []).length > 0 && <button className="byt-btn p" disabled={!!busy} onClick={() => change(tp.tier, { confirm: "all" }, "confirm")}>Confirm {tp.assumptions.length} assumption{tp.assumptions.length > 1 ? "s" : ""}</button>}
              {(tp.assumptions || []).length > 0 && <span className="byt-muted">{tp.assumptions.length} AI assumption{tp.assumptions.length > 1 ? "s" : ""} to confirm</span>}
            </div>
          </div>
          <div className="byt-box">
            <p className="byt-k">values.yaml · what gets rendered and reviewed</p>
            {tp.template
              ? <pre className="byt-yaml">{`# ${tp.template.name} ${tp.template.version} · ${tp.tier}\n${valuesYaml(tp.values || {}) || "# template defaults only"}`}</pre>
              : <pre className="byt-yaml">{"# built-in generator\n# hardened Deployment, Service, ServiceAccount and\n# network rules from the document's tables"}</pre>}
            {tp.template && <div className="byt-muted">{lines} lines to review{r ? ` · renders ${r.tiers.find((x) => x.tier === tp.tier)?.count || 0} objects` : ""} — the template writes the YAML.</div>}
          </div>
        </div>
      )}

      <div className="byt-g2">
        <div>
          <p className="byt-k">Validation · {run.tiers.length} tiers{invalid.length ? ` · ${invalid.length} stopped before render` : ""}</p>
          {invalid.length === 0
            ? <div className="byt-okbox"><b>✓ {run.tiers.length} tiers valid</b> <span className="byt-muted">every value matches its template's schema</span></div>
            : <div className="byt-okbox"><b>✓ {run.tiers.length - invalid.length} tiers valid</b> <span className="byt-muted">every value matches its template's schema</span></div>}
          {invalid.flatMap((t) => t.validation.errors.map((e) => {
            const key = `${t.tier}|${e.path}`;
            const unknown = /^Unknown value|cannot be set from values/.test(e.message);
            return (
              <div key={key} className="byt-errbox">
                <b>✕ {t.tier} · {e.message}</b>
                <div className="byt-muted">{e.detail} {e.fix}</div>
                <div className="byt-row" style={{ marginTop: 6 }}>
                  {unknown
                    ? <button className="byt-btn" disabled={!!busy} onClick={() => change(t.tier, { unset: [e.path] }, "fix")}>Drop {e.path}</button>
                    : e.path ? <>
                      <input className="byt-input mono grow" value={fix[key] ?? ""} onChange={(ev) => setFix({ ...fix, [key]: ev.target.value })} placeholder={`new value for ${e.path}`} />
                      <button className="byt-btn p" disabled={!!busy || fix[key] === undefined || fix[key] === ""} onClick={() => change(t.tier, { set: { [e.path]: parse(fix[key]) } }, "fix")}>Set</button>
                    </> : null}
                  <button className="byt-btn" onClick={() => setSel(t.tier)}>Change template</button>
                </div>
              </div>
            );
          }))}
          {fixes.length > 0 && <div className="byt-row wrap" style={{ marginTop: 6 }}>{fixes.slice(-6).map((h, i) => <Chip key={i} kind="ok" title={`${h.by} · ${fmt(h.at)}`}>Fixed by {h.by}: {h.text.replace(/ \(fixes:.*$/, "")}</Chip>)}</div>}
          <div className="byt-box" style={{ marginTop: 8 }}>
            <p className="byt-k">What the AI can and cannot change</p>
            <ul className="byt-ul"><li>Fills values the schema declares; nothing else</li><li>Cannot add Kubernetes objects or fields the template does not render</li><li>Security settings live in the template, not in values</li></ul>
          </div>
        </div>
        <div>
          <p className="byt-k">Render{r ? ` · ${fmt(r.at)} by ${r.by}` : ""}</p>
          {!r && (
            <div className="byt-box">
              <div className="byt-muted" style={{ marginBottom: 8 }}>
                {invalid.length ? `Fix the ${invalid.length} tier(s) on the left first.` : open ? `Confirm ${open} assumption(s) first.` : "Every tier is valid. Render runs each template offline with the reviewed values; the same values always give the same fingerprint."}
              </div>
              <button className="byt-btn p" disabled={!!busy || invalid.length > 0 || open > 0} onClick={render}>{busy === "render" ? "Rendering…" : `Render ${run.tiers.length} tiers`}</button>
            </div>
          )}
          {r && (
            <>
              <div className="byt-scroll small">
                <table className="byt-table compact">
                  <thead><tr><th>Tier</th><th>Rendered with</th><th>Objects</th><th>Fingerprint</th></tr></thead>
                  <tbody>
                    {r.tiers.map((t) => <tr key={t.tier} title={(t.notes || []).join("\n")}><td>{t.tier}</td><td className="byt-mono nowrap" title={t.tool}>{t.template ? `${t.tool.split(" ")[0]} · ${t.template.name} ${t.template.version}` : "built-in generator"}</td><td>{t.count}</td><td className="byt-mono">{t.fingerprint.slice(0, 13)}…{t.fingerprint.slice(-2)}</td></tr>)}
                    <tr><td colSpan={2}><b>All {r.totals.tiers} tiers</b> <span className="byt-muted">+ namespace baseline</span></td><td><b>{r.totals.objects}</b></td><td><Chip kind="ok">same values → same fingerprint</Chip></td></tr>
                  </tbody>
                </table>
              </div>
              <div className="byt-row wrap" style={{ marginTop: 8 }}>
                <Chip kind={r.checks.cis.passed === r.checks.cis.total ? "ok" : "warn"} title={(r.checks.cis.failing || []).join("\n")}>CIS {r.checks.cis.passed}/{r.checks.cis.total}</Chip>
                <Chip kind={r.checks.restricted.ok ? "ok" : "bad"} title={(r.checks.restricted.findings || []).map((f) => `${f.object}: ${f.issue}`).join("\n")}>restricted SCC{r.checks.restricted.ok ? "" : ` · ${r.checks.restricted.findings.length} finding(s)`}</Chip>
                {r.checks.dryRun ? <Chip kind={r.checks.dryRun.ok ? "ok" : "bad"}>server-side dry run {r.checks.dryRun.ok ? "passed" : "failed"}</Chip> : <Chip>dry run: below</Chip>}
              </div>
              <div className="byt-row" style={{ marginTop: 8 }}>
                <button className="byt-btn" disabled={!rendered} onClick={() => onViewYaml?.()}>View rendered YAML</button>
                <button className="byt-btn" onClick={() => setShow(show === "yaml" ? null : "yaml")}>{show === "yaml" ? "Hide render notes" : "Render notes"}</button>
                <button className="byt-btn" disabled={!r.previous} onClick={() => setShow(show === "diff" ? null : "diff")} title={r.previous ? "" : "No earlier render of this application on this cluster"}>Diff vs last deploy</button>
                {rendered && <span className="byt-muted">The checks, dry run and deploy below run on this render.</span>}
              </div>
              {show === "yaml" && <div className="byt-box" style={{ marginTop: 8 }}>{r.tiers.flatMap((t) => (t.notes || []).map((n, i) => <div key={t.tier + i} className="byt-muted">{t.tier}: {n}</div>))}{r.tiers.every((t) => !(t.notes || []).length) && <div className="byt-muted">Nothing changed after render.</div>}</div>}
              {show === "diff" && r.previous && (
                <div className="byt-box" style={{ marginTop: 8 }}>
                  <p className="byt-k">Against {r.previous.id} · {fmt(r.previous.at)}</p>
                  {r.previous.tiers.map((t) => <div key={t.tier} className="byt-muted"><Chip kind={t.change === "same" ? "" : t.change === "new" ? "info" : "warn"}>{t.change}</Chip> {t.tier}</div>)}
                  {r.previous.removed.length > 0 && <div className="byt-muted">Removed: {r.previous.removed.join(", ")}</div>}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Deployments: apply or pull request ───────────────────────── */

export function DeliveryChoice({ run, setRun, info, yamlEdited, onApply, applyBusy, cluster }) {
  const [busy, setBusy] = useState(false);
  const s = info?.settings || {};
  const pr = run.pr;
  const openPr = async () => {
    setBusy(true);
    try {
      const d = await tplApi(`/api/app-templates/runs/${run.id}/pr`, { method: "POST", cluster: run.cluster });
      setRun(d);
      showToast(`Pull request #${d.pr?.number} opened${d.change?.number ? ` · ${d.change.number}` : ""}`, "ok");
    } catch (e) { showToast("Pull request failed: " + e.message, "err"); } finally { setBusy(false); }
  };
  const refresh = async () => { try { setRun(await tplApi(`/api/app-templates/runs/${run.id}/pr`, { cluster: run.cluster })); } catch (e) { showToast(e.message, "err"); } };
  const prBlocked = !s.appsRepoUrl ? "Set a GitOps repository under Sources first" : s.appsToken && !s.appsToken.configured ? `No Git token for ${s.appsToken.host} (${s.appsToken.env})` : yamlEdited ? "The YAML was edited after render — a pull request carries the reviewed values, not hand edits. Reset to the rendered YAML, or change the values above." : null;
  return (
    <div className="byt byt-deliver">
      <p className="byt-k">Deploy · apply now, or a pull request for Argo CD · the same reviewed values either way</p>
      {String(cluster || "local").toLowerCase() !== String(run.cluster || "local").toLowerCase() && <div className="byt-warn small">This onboarding was planned for {run.cluster}; the cluster selected below is {cluster}. Match them, or plan again for {cluster}.</div>}
      <div className="byt-g2">
        <div className={`byt-opt ${!pr ? "on" : ""}`}>
          <h4>Apply now</h4>
          <div className="byt-muted">Server-side apply to <b>{cluster === "local" ? "hub cluster" : cluster} / {run.namespace}</b> · ServiceNow change raised · four-level verification · one-click rollback. Run the dry run first.</div>
          <button className="byt-btn" disabled={applyBusy || run.status === "pr_open"} onClick={onApply} title={run.status === "pr_open" ? "A pull request is open — Argo CD deploys this after merge" : ""}>Deploy</button>
        </div>
        <div className={`byt-opt ${pr ? "on" : ""}`}>
          <h4>Pull request to Git (GitOps)</h4>
          <div className="byt-muted">Commits the <b>values files</b> and Argo CD Applications to <span className="byt-mono">{s.appsRepoUrl || "the GitOps repository"}</span>{s.appsPath ? <> under <span className="byt-mono">{s.appsPath}/</span></> : null}. Chart sources are pinned to the approved template commit. Argo CD syncs after the pull request is merged; Secrets are never committed.</div>
          {!pr && <button className="byt-btn p" disabled={busy || !!prBlocked || !run.render} onClick={openPr} title={prBlocked || ""}>{busy ? "Opening…" : "Open pull request"}</button>}
          {!pr && prBlocked && <div className="byt-warn small">{prBlocked}</div>}
        </div>
      </div>
      {pr && (
        <div className="byt-pr">
          <div className="h">
            <Chip kind="info">{/gitlab/i.test(pr.repo || "") ? "MR" : "PR"} #{pr.number}</Chip>
            <span>Onboard {run.appName} ({run.tiers.length} tiers) · from requirement document</span>
            <span className="r"><Chip kind={pr.state === "merged" ? "ok" : pr.state === "closed" ? "bad" : "warn"}>{pr.state === "open" ? "Awaiting review" : pr.state}</Chip>{pr.checks && pr.checks !== "none" && <Chip kind={pr.checks === "success" ? "ok" : pr.checks === "failure" ? "bad" : "warn"}>CI {pr.checks}</Chip>}</span>
          </div>
          <div className="b">
            <table className="byt-table compact">
              <thead><tr><th>File</th><th>Change</th></tr></thead>
              <tbody>
                {pr.files.map((f) => <tr key={f.path}><td className="byt-mono">{f.path}</td><td>{f.action === "update" ? "updated" : "+"}{f.lines} lines{/argocd-application/.test(f.path) ? " · chart refs pinned to approved versions" : ""}</td></tr>)}
                <tr><td colSpan={2} className="byt-muted">Pull request description: requirement document, template per tier, assumptions the reviewer confirmed, CIS and dry-run results{run.change?.number ? `, ServiceNow change ${run.change.number}` : ""}.{pr.secretsNotCommitted?.length ? ` ${pr.secretsNotCommitted.length} Secret(s) not committed — create them with your secret manager: ${pr.secretsNotCommitted.join(", ")}.` : ""}</td></tr>
              </tbody>
            </table>
            <div className="byt-row" style={{ marginTop: 8 }}>
              <a className="byt-btn" href={pr.url} target="_blank" rel="noreferrer">Open in Git ↗</a>
              <button className="byt-btn" onClick={refresh}>Refresh status</button>
              <span className="byt-muted">Opened by {pr.openedBy} · {fmt(pr.openedAt)}{pr.checkedAt ? ` · checked ${fmt(pr.checkedAt)}` : ""}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
