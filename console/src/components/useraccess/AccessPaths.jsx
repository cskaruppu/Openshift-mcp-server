import { useState } from "react";
import { PathsGraph, GraphCard, getJson, ago } from "../graph/GraphView";

// User & Access → Access paths (fleet knowledge graph): every route by which a
// person can do something, across all clusters — including hidden routes
// through groups, pods running as powerful service accounts, impersonation or
// binding roles. Read from RBAC; any change still goes through a request.

const VERBS = ["*", "get", "list", "create", "update", "delete", "impersonate"];

export default function AccessPaths({ label = (c) => c, clusters = [], onOpenPerson, people = [] }) {
  const [q, setQ] = useState({ user: people[0] || "", verb: "*", resource: "*", namespace: "" });
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [hidden, setHidden] = useState(null);

  const explain = async (over) => {
    const x = { ...q, ...(over || {}) };
    if (!x.user.trim()) { setErr("Type a person's user name"); return; }
    setQ(x); setBusy(true); setErr(null);
    try {
      const qs = new URLSearchParams({ user: x.user.trim(), verb: x.verb || "*", resource: x.resource || "*" });
      if (x.namespace.trim()) qs.set("namespace", x.namespace.trim());
      setRes(await getJson(`/api/graph-fleet/access?${qs}`));
    } catch (e) { setErr(e.message); setRes(null); }
    setBusy(false);
  };
  const findHidden = async () => {
    setBusy(true); setErr(null);
    try {
      const all = await Promise.all((clusters.length ? clusters : ["local"]).map((c) => getJson("/api/graph/hidden-admins", { cluster: c }).then((r) => ({ c, ...r })).catch((e) => ({ c, error: e.message, users: [], serviceAccounts: [] }))));
      setHidden(all);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const full = q.verb === "*" && q.resource === "*";
  const paths = res?.paths || [];
  const question = full ? `Why does ${q.user} have full control?` : `Can ${q.user} ${q.verb} ${q.resource}${q.namespace ? ` in ${q.namespace}` : ""}?`;
  const ex = paths.find((p) => p.kind === "hidden");
  const direct = paths.filter((p) => p.kind === "direct");
  const viaGroup = direct.find((p) => p.steps.some((s) => s.kind === "Group"));
  const saPath = paths.find((p) => p.steps.some((s) => s.kind === "ServiceAccount"));
  const sa = saPath?.steps.find((s) => s.kind === "ServiceAccount");
  const table = (
    <table className="kg-t2"><thead><tr><th>Cluster</th><th>Kind</th><th>Path</th></tr></thead>
      <tbody>{paths.map((p, i) => <tr key={i}><td>{label(p.cluster)}</td><td>{p.kind}</td><td>{p.steps.map((s) => `${s.name}${s.sub ? ` (${s.sub})` : ""}`).join(" → ")}</td></tr>)}</tbody></table>
  );

  return (
    <div className="kg-side" style={{ gap: 14 }}>
      <div className="kg-form">
        <input aria-label="User" placeholder="user name, e.g. bob.kumar" value={q.user} onChange={(e) => setQ({ ...q, user: e.target.value })} onKeyDown={(e) => e.key === "Enter" && explain()} list="kg-people" style={{ minWidth: 220 }} />
        <datalist id="kg-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
        <span className="vc-muted">can</span>
        <select aria-label="Verb" value={q.verb} onChange={(e) => setQ({ ...q, verb: e.target.value })}>{VERBS.map((v) => <option key={v} value={v}>{v === "*" ? "do anything" : v}</option>)}</select>
        <input aria-label="Resource" placeholder="resource (* = all)" value={q.resource} onChange={(e) => setQ({ ...q, resource: e.target.value || "*" })} style={{ width: 150 }} />
        <span className="vc-muted">in</span>
        <input aria-label="Namespace" placeholder="any namespace" value={q.namespace} onChange={(e) => setQ({ ...q, namespace: e.target.value })} style={{ width: 150 }} />
        <button className="vc-btn primary" disabled={busy} onClick={() => explain()}>{busy ? "Reading…" : "Explain"}</button>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button className="vc-btn ghost sm" disabled={busy} onClick={findHidden}>Hidden admin paths</button>
        </span>
      </div>
      {err && <div className="ua-flag crit">{err}</div>}

      {hidden && (
        <div className="vc-card">
          <div className="vgf-label">Hidden admin paths <span>people who reach full control only through a service account, and service accounts with admin or all secrets</span></div>
          <table className="kg-t2"><thead><tr><th>Cluster</th><th>Person</th><th>Through</th><th /></tr></thead><tbody>
            {hidden.flatMap((h) => [
              ...h.users.map((u, i) => <tr key={`${h.c}-u${i}`}><td>{label(h.c)}</td><td><b>{u.user}</b></td><td>can create pods in <b>{u.namespace}</b> ({u.through}) → runs as <b>{u.serviceAccount}</b> (full control)</td><td><button className="vc-btn sm" onClick={() => explain({ user: u.user, verb: "*", resource: "*", namespace: "" })}>Explain</button></td></tr>),
              ...h.serviceAccounts.map((s, i) => <tr key={`${h.c}-s${i}`}><td>{label(h.c)}</td><td><b>{s.ns}/{s.name}</b> <span className="vc-muted">service account</span></td><td>{s.admin ? "full control" : "reads every secret"} · {s.roles.join(", ")} · used by {s.pods} pod{s.pods === 1 ? "" : "s"}</td><td /></tr>),
              ...(h.error ? [<tr key={`${h.c}-e`}><td>{label(h.c)}</td><td colSpan={3} className="vc-muted">{h.error}</td></tr>] : []),
            ])}
            {hidden.every((h) => !h.users.length && !h.serviceAccounts.length && !h.error) && <tr><td colSpan={4} className="vc-muted">None found.</td></tr>}
          </tbody></table>
        </div>
      )}

      {res && (
        <div className="kg-grid">
          <GraphCard title={`${question} · ${paths.length} path${paths.length === 1 ? "" : "s"}`}
            legend={[["r", "Admin-level grant"], ["a", "Indirect step"]]}
            source={`Fleet knowledge graph · RBAC from ${res.clusters.length} cluster${res.clusters.length === 1 ? "" : "s"}${res.clusters[0]?.at ? ` · ${ago(res.clusters[0].at)}` : ""}`}
            table={table}>
            {paths.length
              ? <PathsGraph paths={paths.slice(0, 8)} labels={(p, i) => `Path ${i + 1} · ${p.kind === "hidden" ? "hidden" : "direct"} · ${label(p.cluster)}`} ariaLabel={question} />
              : <div className="vgf-empty">No path found: {q.user} cannot {full ? "get full control" : `${q.verb} ${q.resource}`} on the clusters read.</div>}
            {res.clusters.some((c) => c.error) && <div className="kg-note">Not read: {res.clusters.filter((c) => c.error).map((c) => `${label(c.cluster)} (${c.error})`).join("; ")}</div>}
          </GraphCard>
          <div className="kg-side">
            <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
              <div className={"ua-kpi" + (res.direct ? " warn" : "")}><b>{res.direct}</b><span>direct path{res.direct === 1 ? "" : "s"}</span></div>
              <div className={"ua-kpi" + (res.hidden ? " crit" : "")}><b>{res.hidden}</b><span>hidden path{res.hidden === 1 ? "" : "s"}</span></div>
            </div>
            <div className="vc-card">
              <div className="vgf-label">Suggestions</div>
              {viaGroup && <div className="kg-sug"><h5>Make it temporary <span className="kg-tag a">direct</span></h5><p>{q.user} holds this through the group <b>{viaGroup.steps.find((s) => s.kind === "Group").name}</b> all the time. Give it on request for a few hours instead (People and requests → temporary access).</p></div>}
              {sa && <div className="kg-sug" style={{ marginTop: 8 }}><h5>{sa.name} is too powerful <span className="kg-tag r">hidden</span></h5><p>Anyone who can create pods in <b>{sa.ns}</b> can act as this service account. Narrow its role to the namespaces it needs, or stop people creating pods there.</p></div>}
              {ex && !sa && <div className="kg-sug" style={{ marginTop: 8 }}><h5>Remove the indirect permission <span className="kg-tag r">hidden</span></h5><p>{ex.steps.find((s) => s.kind === "Step")?.name}: {ex.steps.find((s) => s.kind === "Step")?.sub}. Few people should hold this.</p></div>}
              {!paths.length && <p className="kg-note">Nothing to change.</p>}
              {onOpenPerson && q.user && <button className="vc-btn sm" style={{ marginTop: 10 }} onClick={() => onOpenPerson(q.user)}>Open {q.user}</button>}
              <p className="kg-note" style={{ marginTop: 8 }}>Changes are made as requests, through the guardrails and approval as today.</p>
            </div>
          </div>
        </div>
      )}
      {!res && !hidden && <div className="vgf-empty">Ask about a person: every route to the permission is shown, including hidden ones through groups and service accounts.</div>}
    </div>
  );
}
