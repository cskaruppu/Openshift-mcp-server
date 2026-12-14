import { useEffect, useRef, useState } from "react";
import { clusterUrl } from "../../api/client";
import { showToast } from "../../store/toastStore";

// SOP library (RAG): fixes grounded in your own SOPs and architecture documents.
//  - SopFixPlan:       incident page → Fix: checked three ways, steps quoting the
//                      SOP, confidence from parts, rollback, commands hidden
//  - SopLibrary:       Automation → Playbooks & rules → SOP library
//  - KnowledgeSources: Settings → Integrations (Git repository, ServiceNow knowledge)

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const day = (iso) => (iso ? String(iso).slice(0, 10) : "—");
const SRC = { git: "Git", servicenow: "ServiceNow KB", upload: "Upload", drafted: "Drafted by AI" };
const ENG = { private: "Private AI Factory", azure: "Azure OpenAI", default: "AI" };
const ACCESS = { restricted: "🔒 restricted", confidential: "🔒 confidential · private AI only" };
const stLabel = (r) => (r.status === "draft" ? "draft · waiting for owner" : r.status === "quarantined" ? "needs review · not used" : r.drift || "current");
const stClass = (r) => (r.status === "draft" ? "archived" : r.status === "quarantined" || r.drift === "out of date" ? "escalated" : "resolved");
const MATCH = { declared: "SOP declares this alert", strong: "matched by content", weak: "only a weak match — not used", none: "no SOP matched" };
const PART = [["documented", "Documented"], ["proven", "Proven"], ["applies", "Applies now"], ["dryRun", "Dry run · Ops Twin"], ["reversible", "Reversible"]];

/* ───────────── incident page → Fix ───────────── */

/** How the SOP was found: each retrieval signal's best SOP and score, and the fused result. */
export function HowFound({ r }) {
  const chosen = r.match?.sop;
  return (
    <details className="sop-how" open={!!r.match?.template?.exact}>
      <summary>How the SOP was found <span className="gr-muted">{r.signals.length} signal{r.signals.length === 1 ? "" : "s"} · fused by rank (RRF){r.match?.template?.exact ? " · log signature matched" : ""}</span></summary>
      <table className="lp-t"><thead><tr><th>Signal</th><th>Best SOP</th><th style={{ width: 160 }}>Score</th></tr></thead>
        <tbody>{r.signals.map((x) => (
          <tr key={x.signal} className={x.sop && x.sop === chosen ? "on" : ""}><td>{x.label}</td><td>{x.sop ? `${x.sop}${x.title && x.title !== x.sop ? ` · ${x.title}` : ""}` : <span className="gr-muted">none</span>}{x.signal === "template" && x.signature && <div className="lp-tpl sm">{x.signature.template}</div>}</td>
            <td><div className="sop-bar"><i className={x.signal === "template" ? "g" : ""} style={{ width: `${Math.round((x.score || 0) * 100)}%` }} /></div><span className="gr-muted">{(x.score || 0).toFixed(2)}{x.exact ? " · exact template" : ""}</span></td></tr>))}
          <tr><td colSpan={2}><b>Fused → {chosen || "no SOP"}</b></td><td><span className={"kg-tag " + (r.match?.strength === "declared" || r.match?.strength === "strong" ? "g" : "a")}>{r.match?.strength === "declared" ? "Declared" : r.match?.strength === "strong" ? "Strong match" : r.match?.strength === "weak" ? "Weak — not used" : "None"}</span></td></tr>
        </tbody></table>
    </details>
  );
}

/** SOP → Log signatures: written in Symptoms, learned from verified fixes (approved first). */
export function LogSignatures({ d, cluster, canWrite = true }) {
  const [list, setList] = useState(d.signatures || []);
  const [busy, setBusy] = useState(null);
  useEffect(() => { setList(d.signatures || []); }, [d.id]);
  const act = async (sig, action) => {
    setBusy(sig.id);
    try { const j = await call(clusterUrl(`/api/sop-library/doc/${encodeURIComponent(d.id)}/signatures/${sig.id}`, cluster), { method: "POST", body: { action } }); setList(j.signatures); showToast(`Signature ${action === "approve" ? "approved" : action === "reject" ? "rejected" : action === "remove" ? "removed" : "restored"}`, "ok"); }
    catch (e) { showToast(e.message, "err"); }
    setBusy(null);
  };
  const shown = list.filter((s) => s.state !== "rejected");
  const tpl = (t) => String(t).split("<*>").flatMap((part, i, a) => (i < a.length - 1 ? [part, <span key={i} className="lp-v">&lt;*&gt;</span>] : [part]));
  return (
    <section className="vc-card" style={{ marginTop: 12 }}>
      <div className="ny-k">Log signatures <span>log templates that identify this problem · a third search signal next to keywords and meaning</span></div>
      {!shown.length ? <p className="gr-muted">None yet. Paste the error lines into the SOP's <b>Symptoms</b> section (as a code block), or approve one learned from a verified fix.</p> : (
        <table className="lp-t"><thead><tr><th>Log signature (template)</th><th>Source</th><th>Matched</th><th>State</th><th /></tr></thead>
          <tbody>{shown.map((s) => (
            <tr key={s.id} className={s.state === "proposed" ? "prop" : s.state === "removed" ? "off" : ""}>
              <td><div className="lp-tpl">{tpl(s.template)}</div></td>
              <td>{s.source === "sop" ? "Written in the SOP (Symptoms)" : s.proposedFrom ? `Learned from ${s.proposedFrom}` : "Learned from a verified fix"}</td>
              <td>{s.matched ? <><b>{s.matched} incident{s.matched === 1 ? "" : "s"}</b><div className="gr-muted">last {day(s.lastMatched)}</div></> : <span className="gr-muted">not yet</span>}</td>
              <td><span className={"kg-tag " + (s.state === "active" ? "g" : s.state === "proposed" ? "a" : "")}>{s.state === "active" ? "Active" : s.state === "proposed" ? "Proposed" : "Removed"}</span>{s.decidedBy && <div className="gr-muted">{s.state === "removed" ? "removed" : "approved"} by {s.decidedBy}</div>}{s.state === "proposed" && <div className="gr-muted">needs a reviewer</div>}</td>
              <td style={{ whiteSpace: "nowrap" }}>{canWrite && (s.state === "proposed" ? <><button className="vc-btn primary sm" disabled={busy === s.id} onClick={() => act(s, "approve")}>Approve</button> <button className="vc-btn ghost sm" disabled={busy === s.id} onClick={() => act(s, "reject")}>Reject</button></>
                : s.state === "active" ? <button className="vc-btn ghost sm" disabled={busy === s.id} onClick={() => act(s, "remove")}>Remove</button>
                  : <button className="vc-btn ghost sm" disabled={busy === s.id} onClick={() => act(s, "restore")}>Restore</button>)}</td></tr>))}
          </tbody></table>)}
      <div className="gr-muted">Templates also seen in healthy workloads are never used. A match raises confidence; it never replaces the SOP's own checks. Baselines are per cluster.</div>
    </section>
  );
}

export function SopFixPlan({ s, id, cluster }) {
  const [plan, setPlan] = useState(s?.sopPlan || null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPlan(s?.sopPlan || null); }, [s?.sopPlan?.at]);
  const replan = async () => {
    setBusy(true);
    try { setPlan(await call(clusterUrl(`/api/intelligence/incident-sessions/${id}/sop-plan`, cluster), { method: "POST" })); } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  if (!plan) return (
    <section className="vc-card sop-empty"><b>Matching your SOPs…</b><span className="gr-muted">The fix plan is prepared from the SOP library in the background.</span>
      <button className="vc-btn sm" disabled={busy} onClick={replan}>{busy ? "Reading the SOPs…" : "Prepare it now"}</button></section>
  );
  const c = plan.checks || {};
  const cmds = plan.steps.filter((x) => x.command);
  return (
    <div className="sop-plan">
      <div className="sop-h"><div className="ny-k">Checked three ways</div><span className="ny-sp" />
        <span className="gr-muted">{plan.engine === "SOP" ? "plan from the SOP (no AI model answered)" : `plan by ${ENG[plan.engine] || "AI"}${plan.model ? ` (${plan.model})` : ""} from the SOP`} · {/^keyword/.test(plan.retrieval?.method || "") ? "keyword search" : `search by meaning (${plan.retrieval?.method})`}{plan.retrieval?.match ? ` · ${MATCH[plan.retrieval.match.strength] || ""}${plan.retrieval.match.strength === "strong" ? ` (${Math.round(plan.retrieval.match.coverage * 100)}% of the problem's words)` : ""}` : ""}{plan.retrieval?.requeried ? " · searched again with the incident's evidence" : ""}{plan.restricted ? " · 🔒 PCI / restricted: Private AI Factory only" : ""}</span>
        <button className="vc-btn ghost sm" disabled={busy} onClick={replan}>{busy ? "…" : "Re-check"}</button></div>
      {plan.retrieval?.signals?.length > 0 && <HowFound r={plan.retrieval} />}
      <div className="sop-agree">
        {[["documented", "Documented"], ["proven", "Proven"], ["applies", "Applies now"]].map(([k, l]) => (
          <div key={k} className={"sop-ag " + (c[k]?.ok ? "ok" : "no")}><b>{c[k]?.ok ? "✓" : "!"} {l}</b><span>{c[k]?.text}</span></div>
        ))}
      </div>
      {plan.conflict && <p className="sop-conflict">⚠ {plan.conflict}</p>}
      {plan.guard?.rejected && <p className="sop-conflict">🛡 The AI-written plan was discarded: it added {plan.guard.why.join(", ")}, which no SOP contains. The plan below uses the SOP's own steps.</p>}
      {plan.confidential?.length > 0 && <p className="gr-muted">🔒 Uses confidential {plan.confidential.join(", ")}: planned on Private AI Factory only.</p>}
      {plan.secondOpinion && (
        <div className={"sop-second " + (plan.secondOpinion.agrees ? "ok" : "no")}>
          <b>{plan.secondOpinion.agrees ? "✓" : "⚠"} Second opinion · {ENG[plan.secondOpinion.engine] || "second model"}{plan.secondOpinion.model ? ` (${plan.secondOpinion.model})` : ""}</b>
          <span>{plan.secondOpinion.agrees
            ? `Planned it from the same SOP sections (${plan.secondOpinion.overlap}% the same).`
            : `Relies on different sections (${plan.secondOpinion.overlap}% the same)${plan.secondOpinion.onlyOther?.length ? `: ${plan.secondOpinion.onlyOther.join("; ")}` : ""}. Confidence lowered by 5 — check the plan before approving.`}</span>
          {plan.secondOpinion.summary && !plan.secondOpinion.agrees && <span className="gr-muted">Its fix: {plan.secondOpinion.summary}</span>}
        </div>
      )}
      <div className="sop-g">
        <section className="vc-card">
          <div className="ny-k">Fix plan <span>{plan.steps.length} step{plan.steps.length === 1 ? "" : "s"}{plan.rollback?.length ? " · rollback ready" : ""}</span></div>
          <p className="ny-big"><b>{plan.summary}</b></p>
          <ol className="sop-steps">
            {plan.steps.map((st, i) => (
              <li key={i}><b>{st.title}</b>{st.detail ? <span className="gr-muted"> — {st.detail}</span> : null}
                {st.quote ? <span className="sop-q">“{st.quote.text}” — {st.quote.docId} {st.quote.section}</span>
                  : st.prepared ? <span className="sop-q ai">The prepared fix — sized from measured use{st.detail ? `, ${st.detail}` : ""}; not in any document</span>
                    : <span className="sop-q ai">Not in any document — added by AI (−3 confidence)</span>}
              </li>
            ))}
          </ol>
          {cmds.length > 0 && <details className="ny-cmdh"><summary>Show commands ({cmds.length})</summary>{cmds.map((x, i) => <code key={i} className="ny-cmd">{x.command}</code>)}</details>}
        </section>
        <section className="vc-card">
          <div className="ny-k">Confidence {plan.confidence.total} <span>how it is built</span></div>
          {PART.map(([k, l]) => (
            <div key={k} className="sop-cf"><span>{l}</span><span className="sop-cfb"><i style={{ width: `${(plan.confidence.parts[k] / 20) * 100}%` }} /></span><b>{plan.confidence.parts[k]}</b></div>
          ))}
          {plan.confidence.penalties.map((p, i) => <div key={i} className="gr-muted">−{p.points} {p.why}</div>)}
          <div className="ny-k" style={{ marginTop: 12 }}>Rollback</div>
          {plan.rollback?.length ? <ol className="sop-rb">{plan.rollback.map((r, i) => <li key={i}>{r.title} <span className="gr-muted">— {r.quote.docId} {r.quote.section}</span></li>)}</ol>
            : <p className="gr-muted">Undo from the change ledger (kept 7 days){s?.remediation?.reversible ? "" : " — this change cannot be fully undone"}.</p>}
          <div className="ny-k" style={{ marginTop: 12 }}>Sources</div>
          <ul className="sop-srcs">{[...plan.sources.reduce((m, x) => { const g = m.get(x.docId) || { ...x, secs: [] }; g.secs.push(x.section); m.set(x.docId, g); return m; }, new Map()).values()].map((x) => (
            <li key={x.docId}>{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.docId}</a> : <b>{x.docId}</b>} {x.secs.join(" · ")} <span className="gr-muted">{x.kind === "service" ? "service card" : x.kind === "architecture" ? "architecture" : SRC[x.source] || x.source}{x.why?.length ? ` · ${x.why.join(", ")}` : ""}</span></li>
          ))}{!plan.sources.length && <li className="gr-muted">No document matched — add an SOP for this problem, or approve the draft created after the fix.</li>}</ul>
        </section>
      </div>
    </div>
  );
}

/* ───────────── diagrams ───────────── */

const ORIGIN = { git: "from Git", word: "from the Word file", upload: "attached" };
const fileB64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });

/** A document's diagrams: thumbnails (click to enlarge), draw.io files, attach and remove for admins. */
export function DocDiagrams({ id, canManage = false, compact = false, onChanged }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const base = `/api/sop-library/doc/${encodeURIComponent(id)}`;
  const load = () => call(`${base}/assets`).then((j) => setList(j.assets || [])).catch(() => setList([]));
  useEffect(() => { load(); }, [id]);
  const attach = async (files) => {
    setBusy(true);
    for (const f of [...files]) {
      try {
        if (f.size > 2 * 1024 * 1024) throw new Error(`${f.name}: diagrams up to 2 MB`);
        const r = await call(`${base}/assets`, { method: "POST", body: { name: f.name, contentBase64: await fileB64(f) } });
        showToast(r.status === "quarantined" ? `${f.name}: its labels need a safety review before the document is used` : `${f.name} attached${r.labels?.length ? ` · ${r.labels.length} labels read` : ""}`, r.status === "quarantined" ? "warn" : "ok");
      } catch (e) { showToast(e.message, "err"); }
    }
    setBusy(false); load(); onChanged?.();
  };
  const remove = async (a) => { if (!window.confirm(`Remove ${a.name}?`)) return; try { await call(`${base}/asset/${a.id}`, { method: "DELETE" }); load(); onChanged?.(); } catch (e) { showToast(e.message, "err"); } };
  if (!list) return compact ? null : <div className="gr-muted">Loading diagrams…</div>;
  if (compact && !list.length) return null;
  const imgs = list.filter((a) => /^image\//.test(a.mime));
  const files = list.filter((a) => !/^image\//.test(a.mime));
  return (
    <div className={"sop-dg" + (compact ? " compact" : "")}>
      {!compact && <div className="ny-k">Diagrams <span>{list.length ? `${list.length} · labels in SVG and draw.io files are searchable` : "none yet"}</span>
        {canManage && <><span className="ny-sp" /><input ref={fileRef} type="file" multiple accept=".png,.jpg,.jpeg,.gif,.webp,.svg,.drawio" hidden onChange={(e) => { attach(e.target.files); e.target.value = ""; }} />
          <button className="vc-btn ghost sm" disabled={busy} onClick={() => fileRef.current?.click()}>{busy ? "Attaching…" : "Attach diagram"}</button></>}</div>}
      <div className="sop-dg-grid">
        {(compact ? imgs.slice(0, 3) : imgs).map((a) => (
          <figure key={a.id} className="sop-dg-fig">
            <button className="sop-dg-img" onClick={() => setOpen(a)} title="Enlarge"><img src={`${base}/asset/${a.id}`} alt={a.alt || a.name} loading="lazy" /></button>
            {!compact && <figcaption><b>{a.alt || a.name}</b><span className="gr-muted">{ORIGIN[a.origin] || a.origin}{a.labels?.length ? ` · ${a.labels.length} labels` : ""}</span>
              {canManage && a.origin === "upload" && <button className="aio-link" onClick={() => remove(a)}>remove</button>}</figcaption>}
          </figure>
        ))}
      </div>
      {!compact && files.map((a) => (
        <div key={a.id} className="sop-dg-file"><b>{a.name}</b> <span className="gr-muted">draw.io · {a.labels?.length || 0} labels read{a.labels?.length ? `: ${a.labels.slice(0, 8).join(", ")}${a.labels.length > 8 ? "…" : ""}` : ""}</span>
          <a className="aio-link" href={`${base}/asset/${a.id}`}>download</a>{canManage && a.origin === "upload" && <button className="aio-link" onClick={() => remove(a)}>remove</button>}</div>
      ))}
      {!compact && !list.length && <p className="gr-muted">Add images next to the document in Git (same name, or a folder named after it), reference them in the Markdown, or attach one here. Images inside Word files are picked up automatically.</p>}
      {open && (
        <div className="sop-dg-box" role="dialog" aria-label={open.alt || open.name} onClick={() => setOpen(null)}>
          <figure onClick={(e) => e.stopPropagation()}><img src={`${base}/asset/${open.id}`} alt={open.alt || open.name} />
            <figcaption><b>{open.alt || open.name}</b>{open.labels?.length ? <span className="gr-muted"> · shows {open.labels.slice(0, 12).join(", ")}</span> : null}<button className="vc-btn ghost sm" onClick={() => setOpen(null)}>Close</button></figcaption></figure>
        </div>
      )}
    </div>
  );
}

/* ───────────── SOP updates proposed from incidents ───────────── */

const KIND = { "add-step": "add a step that worked", warning: "warn: this fix did not hold", "permanent-fix": "add the permanent fix (Git)" };
function Proposals({ onChanged }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = () => call("/api/sop-library/proposals").then(setD).catch(() => setD({ proposals: [] }));
  useEffect(() => { load(); }, []);
  const decide = async (p, approve) => {
    setBusy(p.id);
    try {
      const r = await call(`/api/sop-library/proposals/${p.id}/decide`, { method: "POST", body: { approve } });
      showToast(r.status === "applied" ? `${p.docId} updated` : r.status === "accepted" ? `Accepted — download the updated ${p.docId} and commit it to ${r.inSource && /^https?:/.test(r.inSource) ? "its Git repository" : "its source"}` : "Proposal rejected", "ok");
      load(); onChanged?.();
    } catch (e) { showToast(e.message, "err"); }
    setBusy(null);
  };
  const open = (d?.proposals || []).filter((p) => p.status === "proposed");
  if (!open.length) return null;
  return (
    <section className="vc-card sop-prop">
      <div className="ny-k">SOP updates proposed from incidents <span>{open.length} waiting for the owner · nothing changes until approved</span></div>
      {open.map((p) => (
        <div key={p.id} className="sop-prop-item">
          <div className="sop-h"><b>{p.docId}</b> <span className="gr-muted">{p.title}{p.owner ? ` · owner ${p.owner}` : ""} · from {p.incident}</span><span className="ny-sp" />
            {p.kinds.map((k) => <span key={k} className="ist-st archived">{KIND[k] || k}</span>)}</div>
          <ul className="sop-prop-why">{p.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {p.additions.map((a, i) => <div key={i} className="sop-diff"><div className="p">+ {a.section} · {a.text}</div></div>)}
          <div className="kg-form">
            {d.canManage && <button className="vc-btn primary sm" disabled={busy === p.id} onClick={() => decide(p, true)}>{["upload", "drafted"].includes(p.source) ? "Approve and update the SOP" : "Accept"}</button>}
            {d.canManage && <button className="vc-btn ghost sm" disabled={busy === p.id} onClick={() => decide(p, false)}>Reject</button>}
            <a className="vc-btn ghost sm" href={`/api/sop-library/proposals/${p.id}.md`}>Download updated .md</a>
            {!["upload", "drafted"].includes(p.source) && <span className="gr-muted">This SOP comes from {p.source === "git" ? "Git" : "ServiceNow"}: commit the updated file there; the library picks it up at the next sync.</span>}
          </div>
        </div>
      ))}
    </section>
  );
}

/* ───────────── Automation → Playbooks & rules → SOP library ───────────── */

function DocView({ id, cluster, canManage, onClose, onChanged }) {
  const [d, setD] = useState(null);
  const [drift, setDrift] = useState(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/sop-library/doc/${encodeURIComponent(id)}`;
  useEffect(() => { call(clusterUrl(base, cluster)).then((j) => { setD(j); setDrift(j.drift); }).catch((e) => showToast(e.message, "err")); }, [id, cluster]);
  const check = async () => { setBusy(true); try { setDrift(await call(clusterUrl(`${base}/check`, cluster), { method: "POST" })); onChanged?.(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const decide = async (approve) => { setBusy(true); try { await call(clusterUrl(`${base}/decide`, cluster), { method: "POST", body: { approve } }); showToast(approve ? "Approved — it is now used for fixes" : "Draft removed", "ok"); onChanged?.(); onClose(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  if (!d) return <div className="vgf-empty">Reading the document…</div>;
  return (
    <div className="sop-doc">
      <div className="sop-h"><button className="aio-link" onClick={onClose}>← SOP library</button></div>
      <div className="sop-h"><h3>{d.id} · {d.title}</h3>
        <span className={"ist-st " + stClass({ status: d.status, drift: drift?.status })}>{d.status === "draft" || d.status === "quarantined" ? stLabel(d) : drift?.status || "not checked yet"}</span>
        {ACCESS[d.access?.level] && <span className="ist-st archived">{ACCESS[d.access.level]}</span>}
        <span className="ny-sp" /><span className="gr-muted">{[d.owner && `owner ${d.owner}`, SRC[d.source], d.sourceRef?.path && /\.(docx|pdf)$/i.test(d.sourceRef.path) && `${d.sourceRef.path.split(".").pop().toUpperCase()} file`, d.updatedAt && `updated ${day(d.updatedAt)}`].filter(Boolean).join(" · ")}</span></div>
      <div className="kg-form">
        {d.status === "current" && <button className="vc-btn sm" disabled={busy} onClick={check}>{busy ? "Checking…" : "Check against this cluster"}</button>}
        {d.sourceRef?.url && <a className="vc-btn ghost sm" href={d.sourceRef.url} target="_blank" rel="noreferrer">Open in Git</a>}
        <a className="vc-btn ghost sm" href={clusterUrl(`${base}.md`, cluster)}>Download .md</a>
        {(d.status === "draft" || d.status === "quarantined") && canManage && <><button className="vc-btn primary sm" disabled={busy} onClick={() => decide(true)}>{d.status === "quarantined" ? "Reviewed — safe to use" : "Approve SOP"}</button><button className="vc-btn ghost sm" disabled={busy} onClick={() => decide(false)}>Reject</button></>}
      </div>
      {d.status === "quarantined" && (
        <section className="vc-card sop-guard" style={{ marginTop: 12 }}>
          <div className="ny-k">Safety review <span>not used for any fix or search until an admin reviews it</span></div>
          {(d.safety?.findings || []).filter((f) => f.kind !== "hidden").map((f, i) => (
            <div key={i} className="sop-find"><b>{f.section ? `${f.section} · ` : ""}{f.kind === "command" ? "dangerous command" : f.kind === "exfiltration" ? "data could leak" : f.kind === "encoded" ? "hidden content" : "instructions aimed at an AI"}</b> <span className="gr-muted">— {f.text}</span>
              {f.sample && <div className="sop-diff"><div className="m">{f.sample}</div></div>}</div>
          ))}
          <p className="gr-muted">If this text is intended, approve it — the approval holds until the document changes. Otherwise ask {d.owner || "the owner"} to fix it in {SRC[d.source] || "its source"}.</p>
        </section>
      )}
      {(d.safety?.findings || []).some((f) => f.kind === "hidden") && <p className="gr-muted" style={{ marginTop: 8 }}>🛡 {(d.safety.findings.filter((f) => f.kind === "hidden").map((f) => f.text)).join(" · ")} at intake (text people cannot see is never given to AI).</p>}
      {drift?.findings?.length > 0 && (
        <section className="vc-card" style={{ marginTop: 12 }}>
          <div className="ny-k">Checked against {drift.version ? `OpenShift ${drift.version}` : "this cluster"} <span>{day(drift.at)}</span></div>
          {drift.findings.map((f, i) => (
            <div key={i} className="sop-find"><b>{f.section}{f.step ? ` step ${f.step}` : ""} · {f.kind === "renamed" ? "workload renamed" : f.kind === "removed" ? "flag removed" : "review due"}</b> <span className="gr-muted">{f.text}</span>
              {f.before && <div className="sop-diff"><div className="m">- {f.before}</div>{f.after && <div className="p">+ {f.after}</div>}</div>}
            </div>
          ))}
          <p className="gr-muted">Send the corrections to {d.owner || "the owner"} — they change the SOP in {SRC[d.source] || "its source"}, and the library picks it up at the next sync.</p>
        </section>
      )}
      {drift && !drift.findings?.length && <p className="ny-ok" style={{ marginTop: 10 }}>✓ Every step matches this cluster.</p>}
      {d.kind === "sop" && <LogSignatures d={d} cluster={cluster} />}
      <section className="vc-card" style={{ marginTop: 12 }}><DocDiagrams id={d.id} canManage={canManage} onChanged={onChanged} /></section>
      <div className="sop-g" style={{ marginTop: 12 }}>
        <section className="vc-card"><div className="ny-k">Sections</div>
          {d.sections.filter((x) => x.heading).map((x) => <details key={x.id} className="sop-sec"><summary><b>{x.id}</b> {x.heading}</summary><pre>{x.text}</pre></details>)}
        </section>
        <section className="vc-card"><div className="ny-k">Used for</div>
          <p>{d.appliesTo.length ? d.appliesTo.join(", ") : d.kind === "service" ? `service card · ${d.service}` : "matched by meaning (no applies_to)"}</p>
          {ACCESS[d.access?.level] && <div className="gr-muted">Who can read it: admins{d.access.namespaces?.length ? `, people with access to ${d.access.namespaces.join(", ")}` : ""}{d.access.groups?.length ? `, groups ${d.access.groups.join(", ")}` : ""}{d.access.roles?.length ? `, roles ${d.access.roles.join(", ")}` : ""}{d.access.users?.length ? `, ${d.access.users.join(", ")}` : ""}. Used only for incidents in its namespaces.</div>}
          <div className="gr-muted">{[d.scope?.namespaces?.length && `namespaces ${d.scope.namespaces.join(" ")}`, d.scope?.openshift && `OpenShift ${d.scope.openshift}`, d.risk && `risk ${d.risk}`, d.reversible != null && (d.reversible ? "reversible" : "not reversible")].filter(Boolean).join(" · ")}</div>
          <div className="ny-k" style={{ marginTop: 12 }}>Fix steps read</div>
          <ol className="sop-rb">{d.steps.map((x, i) => <li key={i}>{x.title} <span className="gr-muted">{x.section}</span></li>)}{!d.steps.length && <li className="gr-muted">No numbered fix steps found</li>}</ol>
        </section>
      </div>
    </div>
  );
}

/* ───────────── SOP library → Search quality ───────────── */

const GL = { detector: "Detected by the product", alert: "Prometheus alerts", ticket: "Tickets and questions", none: "Nothing covers it", yours: "Your cases", real: "Your verified fixes" };
const pc = (x) => (x == null ? "—" : `${x}%`);

/** Change against the previous run: ▲ / ▼ in points (lower is better for "confidently wrong"). */
function Delta({ now, prev, lowerBetter = false }) {
  if (now == null || prev == null || now === prev) return null;
  const up = now > prev, good = lowerBetter ? !up : up;
  return <em className={good ? "pf-good" : "pf-bad"}> {up ? "▲" : "▼"} {Math.abs(Math.round((now - prev) * 10) / 10)}</em>;
}

function QualityStrip({ q, onRun, onOpen, busy }) {
  const o = q?.last?.overall;
  const prev = q?.history?.length > 1 ? q.history[q.history.length - 2] : null;
  return (
    <section className="vc-card sq-strip">
      <div className="sop-h"><div className="ny-k">Search quality <span>{o ? `tested ${day(q.last.at)} · ${o.cases} cases · ${q.last.method}` : "not tested yet"}</span></div><span className="ny-sp" />
        <button className="vc-btn ghost sm" disabled={busy || q?.running} onClick={onRun}>{busy || q?.running ? "Testing…" : "Run test"}</button>
        {o && <button className="vc-btn ghost sm" onClick={onOpen}>Details</button>}
        {o && <a className="vc-btn ghost sm" href="/api/sop-library/quality/report.md">Download report</a>}</div>
      {o ? (
        <div className="pf-kpis">
          <div className="pf-kpi"><b>{pc(o.top1)}<Delta now={o.top1} prev={prev?.top1} /></b><span>right SOP used first</span></div>
          <div className="pf-kpi"><b>{pc(o.top5)}<Delta now={o.top5} prev={prev?.top5} /></b><span>right SOP among what the AI reads (top 5)</span></div>
          <div className="pf-kpi"><b>{o.noSop ? pc(o.noSop.correct) : "—"}<Delta now={o.noSop?.correct} prev={prev?.noSop} /></b><span>says "no SOP" when nothing fits</span></div>
          <div className="pf-kpi"><b className={o.confidentlyWrong > 5 ? "pf-bad" : ""}>{pc(o.confidentlyWrong)}<Delta now={o.confidentlyWrong} prev={prev?.confidentlyWrong} lowerBetter /></b><span>confidently wrong — lower is better</span></div>
        </div>
      ) : <p className="gr-muted">Checks that the right SOP comes back for known incidents, and that it says "no SOP" when nothing fits. Runs daily and after the library changes.</p>}
    </section>
  );
}

function QualityView({ q, docs, canManage, onClose, onChanged }) {
  const [cases, setCases] = useState(null);
  const [form, setForm] = useState({ title: "", expect: "" });
  const loadCases = () => call("/api/sop-library/quality/cases").then((j) => setCases(j.cases)).catch(() => setCases([]));
  useEffect(() => { loadCases(); }, []);
  const add = async () => {
    try {
      await call("/api/sop-library/quality/cases", { method: "POST", body: { incident: { title: form.title }, expect: form.expect === "none" ? { none: true } : { doc: form.expect } } });
      setForm({ title: "", expect: "" }); loadCases(); onChanged?.(); showToast("Case added — it is used from the next run", "ok");
    } catch (e) { showToast(e.message, "err"); }
  };
  const del = async (id) => { try { await call(`/api/sop-library/quality/cases/${id}`, { method: "DELETE" }); loadCases(); } catch (e) { showToast(e.message, "err"); } };
  const r = q.last;
  return (
    <div className="sop-doc">
      <div className="sop-h"><button className="aio-link" onClick={onClose}>← SOP library</button><span className="ny-sp" /><a className="vc-btn ghost sm" href="/api/sop-library/quality/report.md">Download report</a></div>
      <div className="sop-h"><h3>Search quality</h3><span className="gr-muted">{day(r.at)} · {r.overall.cases} cases · {r.counts ? `${r.counts.sample} sample, ${r.counts.admin} yours, ${r.counts.learned} learned from verified fixes` : ""} · {r.library ? `${r.library.docs} documents` : ""}</span></div>
      <div className="sop-g">
        <section className="vc-card"><div className="ny-k">By kind of incident</div>
          <table className="kg-t2 ist-t"><thead><tr><th>Kind</th><th>Cases</th><th>Right first</th><th>Top 5</th><th>"No SOP" right</th><th>Confidently wrong</th></tr></thead><tbody>
            {Object.entries(r.byGroup).map(([g, x]) => <tr key={g}><td>{GL[g] || g}</td><td>{x.cases}</td><td>{pc(x.top1)}</td><td>{pc(x.top5)}</td><td>{x.noSop ? pc(x.noSop.correct) : "—"}</td><td>{pc(x.confidentlyWrong)}</td></tr>)}
          </tbody></table>
          <div className="ny-k" style={{ marginTop: 12 }}>Misses <span>{r.failures.length}</span></div>
          {r.failures.length ? <ul className="sop-srcs">{r.failures.map((f) => <li key={f.id}><b>{f.title}</b> <span className="gr-muted">— expected {f.expect}, got {f.chosen || (f.weak ? "no SOP (weak match)" : "no SOP")}{f.weak && f.rank === 1 ? " · it was the closest match, but too weak to use" : f.rank ? ` · right SOP ranked ${f.rank}` : ""}</span></li>)}</ul>
            : <p className="ny-ok">✓ Every case answered correctly.</p>}
        </section>
        <section className="vc-card"><div className="ny-k">History <span>last {q.history.length} runs</span></div>
          <table className="kg-t2 ist-t"><thead><tr><th>Run</th><th>Right first</th><th>"No SOP" right</th><th>Confidently wrong</th></tr></thead><tbody>
            {[...q.history].reverse().slice(0, 8).map((h, i) => <tr key={i}><td>{day(h.at)} <span className="gr-muted">{h.by === "schedule" ? "daily" : h.by}</span></td><td>{pc(h.top1)}</td><td>{pc(h.noSop)}</td><td>{pc(h.confidentlyWrong)}</td></tr>)}
          </tbody></table>
          <div className="ny-k" style={{ marginTop: 12 }}>Your test cases <span>{cases?.length ?? "…"}</span></div>
          <p className="gr-muted">An incident as people describe it, and the SOP that should answer it. Verified fixes are added on their own.</p>
          {canManage && <div className="kg-form">
            <input className="aq-in" style={{ flex: 1, minWidth: 220 }} aria-label="Incident as people describe it" placeholder="e.g. payments returns 502 after the release" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <select className="aq-in" aria-label="SOP that should answer it" value={form.expect} onChange={(e) => setForm({ ...form, expect: e.target.value })}>
              <option value="">Should be answered by…</option><option value="none">Nothing covers it (no SOP)</option>
              {docs.filter((d) => d.kind === "sop" && d.status !== "draft").map((d) => <option key={d.id} value={d.id}>{d.id} · {d.title}</option>)}
            </select>
            <button className="vc-btn sm" disabled={!form.title.trim() || !form.expect} onClick={add}>Add case</button></div>}
          <ul className="sop-srcs">{(cases || []).map((c) => <li key={c.id}><b>{c.incident.title}</b> <span className="gr-muted">→ {c.expect.none ? "no SOP" : c.expect.doc}</span>{canManage && <button className="aio-link" style={{ marginLeft: 8 }} onClick={() => del(c.id)}>remove</button>}</li>)}</ul>
        </section>
      </div>
      <p className="gr-muted" style={{ marginTop: 10 }}>The test runs the same search used for every incident. "Confidently wrong" counts a wrong SOP used without a weak-match warning — the case that misleads people most.</p>
    </div>
  );
}

export default function SopLibrary({ cluster }) {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const [q, setQ] = useState(null);
  const [showSrc, setShowSrc] = useState(false);
  const [qBusy, setQBusy] = useState(false);
  const load = () => call(clusterUrl("/api/sop-library", cluster)).then(setD).catch((e) => showToast(e.message, "err"));
  const loadQ = () => call("/api/sop-library/quality").then(setQ).catch(() => setQ(null));
  useEffect(() => { load(); loadQ(); }, [cluster]);
  const runQ = async () => {
    setQBusy(true);
    try { const r = await call("/api/sop-library/quality/run", { method: "POST" }); if (r.empty) showToast("No test cases match this library yet — add SOPs or your own cases", "warn"); await loadQ(); } catch (e) { showToast(e.message, "err"); }
    setQBusy(false);
  };
  const upload = async (files) => {
    setBusy(true);
    for (const f of [...files]) {
      try {
        if (f.size > 5 * 1024 * 1024) throw new Error(`${f.name}: files up to 5 MB`);
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });
        const j = await call("/api/sop-library/upload", { method: "POST", body: { name: f.name, contentBase64: b64 } });
        showToast(`${j.id}: ${j.sections} sections, ${j.steps} fix steps${j.diagrams ? `, ${j.diagrams} diagram${j.diagrams === 1 ? "" : "s"}` : ""} read${j.status === "quarantined" ? " · needs a safety review" : ""}`, j.status === "quarantined" ? "warn" : "ok");
      } catch (e) { showToast(e.message, "err"); }
    }
    setBusy(false); load();
  };
  if (open === "__quality" && q?.last) return <div className="intel-section"><QualityView q={q} docs={d?.docs || []} canManage={d?.canManage} onClose={() => setOpen(null)} onChanged={loadQ} /></div>;
  if (open) return <div className="intel-section"><DocView id={open} cluster={cluster} canManage={d?.canManage} onClose={() => setOpen(null)} onChanged={load} /></div>;
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading the SOP library…</div></div>;
  const rows = d.docs.filter((r) => filter === "all" || (filter === "draft" ? r.status === "draft" : filter === "review" ? r.status === "quarantined" : filter === "restricted" ? !!ACCESS[r.access] : filter === "stale" ? r.drift === "out of date" : r.kind === filter));
  return (
    <div className="intel-section sop-lib">
      <div className="cu-h">
        <div><div className="aq-title">SOP library</div>
          <div className="kg-note">Your runbooks, SOPs and architecture documents, read for every incident. Fixes quote them; steps not in any document are marked.</div></div>
        {d.canManage && <><input ref={fileRef} type="file" multiple accept=".md,.markdown,.txt,.docx,.pdf" hidden onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
          <button className="vc-btn ghost sm" onClick={() => setShowSrc((x) => !x)}>{showSrc ? "Hide sources" : `Sources${d.sources.length ? ` (${d.sources.length})` : ""}`}</button>
          <button className="vc-btn sm" disabled={busy} onClick={() => fileRef.current?.click()}>{busy ? "Reading…" : "Upload documents"}</button></>}
      </div>
      {(showSrc || !d.docs.length) && d.canManage && <section className="vc-card" style={{ marginBottom: 12 }}><KnowledgeSources onSynced={load} /></section>}
      <div className="pf-kpis">
        <div className="pf-kpi"><b>{d.stats.docs}</b><span>documents · {d.stats.sops} SOPs, {d.stats.cards} architecture cards</span></div>
        <div className="pf-kpi"><b>{d.stats.coverage != null ? `${d.stats.coverage}%` : "—"}</b><span>of this cluster's incidents (30 days) had a matching SOP{d.stats.planned ? ` · ${d.stats.planned} planned` : ""}</span></div>
        <div className="pf-kpi"><b className={d.stats.outOfDate ? "pf-warnc" : ""}>{d.stats.outOfDate}</b><span>SOPs out of date with this cluster</span></div>
        <div className="pf-kpi"><b className={d.stats.review ? "pf-bad" : d.stats.drafts ? "pf-violet" : ""}>{d.stats.review ? d.stats.review : d.stats.drafts}</b><span>{d.stats.review ? `need a safety review (possible prompt injection or dangerous command)${d.stats.drafts ? ` · ${d.stats.drafts} draft${d.stats.drafts === 1 ? "" : "s"}` : ""}` : "new SOPs drafted from verified fixes"}</span></div>
      </div>
      <div className="sop-rag">
        <b>Search</b> {d.rag.embeddings ? <>by meaning with <b>{d.rag.model}</b> on Private AI Factory ({d.rag.vectors} passages) + keywords</> : <>by keywords — set <code>PRIVATE_AI_EMBED_URL</code> for search by meaning (bge-m3)</>}
        {d.rag.rerank ? " · re-ranked" : ""} · indexed on your network; Azure OpenAI only sees the matched passages, masked, and never for PCI / restricted namespaces
        <span className="ny-sp" />
        <span className="gr-muted">{d.sources.length ? `${d.sources.length} source${d.sources.length === 1 ? "" : "s"} · ${d.sources.map((x) => x.kind === "git" ? (x.repo || "").split("/").slice(-1)[0] : "ServiceNow").join(", ")}` : "No source connected"}{d.canManage ? " — Sources, above" : ""}</span>
      </div>
      <Proposals onChanged={load} />
      {d.docs.length > 0 && <QualityStrip q={q} busy={qBusy} onRun={runQ} onOpen={() => setOpen("__quality")} />}
      <div className="ist-flt">
        {[["all", "All"], ["sop", "SOPs"], ["architecture", "Architecture"], ["service", "Service cards"], ["cluster", "Cluster cards"], ["restricted", "Restricted"], ["stale", "Out of date"], ["review", `Needs review${d.stats.review ? ` (${d.stats.review})` : ""}`], ["draft", "Drafts"]].map(([k, l]) => <button key={k} className={"ist-chip" + (filter === k ? " on" : "")} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      {!d.docs.length ? (
        <div className="ny-calm"><b>No documents yet.</b><span>Connect your SOP repository under Sources (Git or ServiceNow knowledge), or upload Markdown, Word or PDF files. Templates: docs/ops-knowledge-templates.</span></div>
      ) : (
        <div className="ist-tw"><table className="kg-t2 ist-t"><thead><tr><th>Document</th><th>Source</th><th>Covers</th><th>Used</th><th>Fix success</th><th>Status</th></tr></thead><tbody>
          {rows.map((r) => (
            <tr key={r.id} className="sop-row" onClick={() => setOpen(r.id)}>
              <td><b>{r.id}</b> {r.title !== r.id && <span>{r.title}</span>}{ACCESS[r.access] && <span className="gr-muted"> · {ACCESS[r.access]}</span>}<div className="gr-muted">{[r.owner && `owner ${r.owner}`, r.updatedAt && `updated ${day(r.updatedAt)}`].filter(Boolean).join(" · ")}</div></td>
              <td>{SRC[r.source] || r.source}</td>
              <td>{r.kind === "sop" ? (r.appliesTo.join(", ") || "by meaning") : r.kind === "service" ? "service card" : r.kind === "architecture" ? "architecture" : "cluster card"}</td>
              <td>{r.used ? `${r.used}×` : "—"}</td>
              <td>{r.done ? `${r.ok} of ${r.done}` : "—"}</td>
              <td><span className={"ist-st " + stClass(r)}>{stLabel(r)}</span></td>
            </tr>
          ))}
        </tbody></table></div>
      )}
    </div>
  );
}

/* ───────────── Settings → Integrations → Knowledge sources ───────────── */

export function KnowledgeSources({ onSynced } = {}) {
  const [d, setD] = useState(null);
  const [form, setForm] = useState({ kind: "git", repo: "", branch: "", path: "", query: "workflow_state=published", limit: 200 });
  const [busy, setBusy] = useState(null);
  const load = () => call("/api/sop-library/sources").then(setD).catch(() => setD({ sources: [], git: [] }));
  useEffect(() => { load(); }, []);
  const save = async () => { setBusy("save"); try { await call("/api/sop-library/sources", { method: "POST", body: form }); showToast("Source saved — syncing", "ok"); await load(); } catch (e) { showToast(e.message, "err"); } setBusy(null); };
  const sync = async (id) => { setBusy(id); try { const r = await call(`/api/sop-library/sources/${id}/sync`, { method: "POST" }); showToast(`${r.docs} documents · ${r.added} new or changed · ${r.removed} removed`, "ok"); onSynced?.(); } catch (e) { showToast(e.message, "err"); } setBusy(null); load(); };
  const remove = async (id) => { if (!window.confirm("Remove this source? Its documents leave the SOP library.")) return; try { await call(`/api/sop-library/sources/${id}`, { method: "DELETE" }); load(); } catch (e) { showToast(e.message, "err"); } };
  if (!d) return null;
  return (
    <div className="sop-ks">
      <div className="sop-h"><b>Knowledge sources</b><span className="gr-muted">Markdown, Word and PDF files and their diagrams (PNG, SVG, draw.io) sync every 30 minutes. Tokens are never stored here: Git uses the GitHub / GitLab token in the cluster secret.</span></div>
      {d.sources.map((x) => (
        <div key={x.id} className="sop-ks-r">
          <b>{x.kind === "git" ? "Git" : "ServiceNow KB"}</b>
          <span className="sop-ks-t">{x.kind === "git" ? `${x.repo}${x.branch ? ` @ ${x.branch}` : ""}${x.path ? ` / ${x.path}` : ""}` : x.query}</span>
          <span className="gr-muted">{x.lastError && !x.lastError.partial ? <span className="ins-bad" title={x.lastError.message}>Last sync failed: {x.lastError.message}{x.lastSync ? ` · still using ${x.lastSync.docs} documents from ${new Date(x.lastSync.at).toLocaleString()}` : ""}</span>
            : x.lastSync ? <>{`${x.lastSync.docs} documents · synced ${new Date(x.lastSync.at).toLocaleString()}`}{x.lastError?.partial && <span className="pf-warnc" title={x.lastError.message}> · {x.lastSync.failed} file{x.lastSync.failed === 1 ? "" : "s"} kept from the previous sync (will retry)</span>}</> : "not synced yet"}</span>
          <button className="vc-btn sm" disabled={busy === x.id} onClick={() => sync(x.id)}>{busy === x.id ? "Syncing…" : "Sync now"}</button>
          <button className="vc-btn ghost sm" onClick={() => remove(x.id)}>Remove</button>
        </div>
      ))}
      <div className="sop-ks-f">
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} aria-label="Source type"><option value="git">Git repository</option><option value="servicenow">ServiceNow knowledge base</option></select>
        {form.kind === "git" ? <>
          <input placeholder="https://github.com/org/ops-knowledge" value={form.repo} onChange={(e) => setForm({ ...form, repo: e.target.value })} aria-label="Repository URL" style={{ flex: 2 }} />
          <input placeholder="branch (default)" value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })} aria-label="Branch" />
          <input placeholder="folder, e.g. sops" value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} aria-label="Folder" />
        </> : <>
          <input placeholder="workflow_state=published^kb_knowledge_base.title=Platform" value={form.query} onChange={(e) => setForm({ ...form, query: e.target.value })} aria-label="Encoded query" style={{ flex: 2 }} />
          <input type="number" min="1" max="500" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} aria-label="Max articles" style={{ maxWidth: 90 }} />
        </>}
        <button className="vc-btn primary sm" disabled={busy === "save"} onClick={save}>Add source</button>
      </div>
      {form.kind === "git" && d.git?.length > 0 && <div className="gr-muted">Git tokens on the hub: {d.git.map((g) => `${g.host} ${g.configured ? "✓" : "✗"}`).join(" · ")}. Markdown, text, Word and PDF files are read, with diagrams named after a document or referenced from it; templates/ folders and README files are skipped. Synced every 30 minutes.</div>}
    </div>
  );
}
