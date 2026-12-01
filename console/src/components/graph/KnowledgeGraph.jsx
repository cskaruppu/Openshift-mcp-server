import { useEffect, useMemo, useState, useCallback } from "react";
import { getJson, ago, PathsGraph } from "./GraphView";
import GraphCanvas, { KindLegend, KIND_COLOR, KIND_LABEL } from "./GraphCanvas";
import { showToast } from "../../store/toastStore";

// Automation Hub → Knowledge graph: the whole fleet as one graph.
//   Explore        search anything, click to expand, follow a path
//   Ask the graph  plain English → read-only Cypher on Neo4j → answer + graph
//   Insights       single points of failure, app communities, attack paths
//   Status         per-cluster freshness and stores
// A read-only copy rebuilt by each cluster's agent; the cluster stays the
// source of truth and every change still goes through a request.

const TABS = [["explore", "Explore"], ["ask", "Ask the graph"], ["insights", "Insights"], ["status", "Status"]];

export default function KnowledgeGraph() {
  const [tab, setTab] = useState(() => { try { return localStorage.getItem("kg-tab") || "explore"; } catch { return "explore"; } });
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const [pending, setPending] = useState(null); // a saved question to run in Ask
  const go = (t) => { setTab(t); try { localStorage.setItem("kg-tab", t); } catch { /* private window */ } };
  const load = useCallback(() => getJson("/api/graph-fleet").then((j) => { setS(j); setErr(null); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  if (err) return <div className="vgf-empty">Knowledge graph not available: {err}</div>;
  if (!s) return <div className="vgf-empty">Reading the knowledge graph…</div>;
  if (s.enabled === false) return <div className="vgf-empty">The knowledge graph is turned off (KNOWLEDGE_GRAPH=off on the hub).</div>;
  const neo = s.stores?.find((x) => x.kind === "neo4j");
  return (
    <div className="kg-side" style={{ gap: 14 }}>
      <div className="kg-head">
        <div>
          <h3 style={{ margin: 0 }}>Knowledge graph · {TABS.find(([k]) => k === tab)?.[1]}</h3>
          <div className="kg-note">{tab === "explore" ? "The whole fleet as one graph. Search anything, click to expand, follow a path."
            : tab === "ask" ? "Ask in plain English. The AI writes a read-only Neo4j query, shows it, runs it, and draws the answer."
              : tab === "insights" ? "Graph algorithms over the whole fleet, refreshed after every sync."
                : "One map of how everything is connected across the fleet. A read-only copy rebuilt by the agent on each cluster; the cluster stays the source of truth."}</div>
        </div>
        <div className="kg-seg">{TABS.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => go(k)}>{l}</button>)}</div>
      </div>
      {!s.you?.isAdmin && tab !== "status" ? <div className="vgf-empty">The fleet graph shows who holds what on every cluster, so it is shown to admins.</div>
        : tab === "explore" ? <Explore status={s} onSaved={(q) => { setPending(q); go("ask"); }} />
          : tab === "ask" ? <Ask neo={neo} pending={pending} onPendingDone={() => setPending(null)} />
            : tab === "insights" ? <Insights />
              : <Status s={s} reload={load} />}
    </div>
  );
}

/* ───────────────────────────── Explore ───────────────────────────── */

function Explore({ status, onSaved }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [g, setG] = useState({ nodes: [], links: [] });
  const [sel, setSel] = useState(null);
  const [details, setDetails] = useState(null);
  const [depth, setDepth] = useState(2);
  const [saved, setSaved] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { getJson("/api/graph-fleet/saved").then((j) => setSaved(j.questions || [])).catch(() => {}); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => getJson(`/api/graph-fleet/search?q=${encodeURIComponent(q.trim())}`).then((j) => setResults(j.results || [])).catch(() => setResults([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  const open = async (id, { merge = false, d = depth } = {}) => {
    setBusy(true);
    try {
      const r = await getJson(`/api/graph-fleet/neighbours?id=${encodeURIComponent(id)}&depth=${d}`);
      setSel(id); setDetails(r.details);
      setG((cur) => {
        if (!merge) return { nodes: r.nodes, links: r.links };
        const nodes = new Map(cur.nodes.map((n) => [n.id, n])); r.nodes.forEach((n) => nodes.set(n.id, n));
        const key = (l) => `${l.from}>${l.rel}>${l.to}`; const links = new Map(cur.links.map((l) => [key(l), l])); r.links.forEach((l) => links.set(key(l), l));
        return { nodes: [...nodes.values()].slice(0, 300), links: [...links.values()] };
      });
      setResults([]);
    } catch (e) { showToast(e.message, "err"); }
    setBusy(false);
  };
  const kinds = useMemo(() => [...new Set(g.nodes.map((n) => n.kind))], [g.nodes]);
  const synced = (status.clusters || []).filter((c) => c.ok).length;
  return (
    <div className="kgx-grid">
      <div className="kg-side">
        <div className="kgx-search">
          <input aria-label="Search the graph" placeholder="Search: app, user, node, CVE, model…" value={q} onChange={(e) => setQ(e.target.value)} />
          {results.length > 0 && <div className="kgx-results">{results.map((r) => (
            <button key={r.id} onClick={() => open(r.id)}><i className="kgx-dot" style={{ background: KIND_COLOR[r.kind] }} /><b>{r.name}</b><span>{KIND_LABEL[r.kind] || r.kind} · {r.cluster}{r.ns ? ` · ${r.ns}` : ""}</span></button>))}</div>}
        </div>
        <div className="vc-card">
          <div className="vgf-label">Show</div>
          <div className="kg-row"><span className="m">Clusters</span><b>{synced} synced</b></div>
          <div className="kg-row"><span className="m">Depth</span><span className="kg-seg">{[1, 2, 3].map((d) => <button key={d} className={depth === d ? "on" : ""} onClick={() => { setDepth(d); if (sel) open(sel, { d }); }}>{d}</button>)}</span></div>
          <div className="kg-row"><span className="m">On canvas</span><b>{g.nodes.length} things</b></div>
          {g.nodes.length > 0 && <button className="vc-btn ghost sm" style={{ marginTop: 6 }} onClick={() => { setG({ nodes: [], links: [] }); setSel(null); setDetails(null); }}>Clear</button>}
        </div>
        <div className="vc-card">
          <div className="vgf-label">Saved questions</div>
          <div className="kgx-saved">{saved.map((x) => <button key={x.id} onClick={() => onSaved(x)}>{x.label}</button>)}</div>
        </div>
      </div>
      <div className="vc-card" style={{ padding: 0, overflow: "hidden" }}>
        {g.nodes.length
          ? <GraphCanvas nodes={g.nodes} links={g.links} selected={sel} onSelect={(id) => open(id, { merge: true, d: 1 })} height={560} />
          : <div className="vgf-empty" style={{ height: 560, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 8 }}>
            <b>Search for anything to start</b><span>an application, a person, a node, a CVE or a model — or pick a saved question.</span></div>}
        {kinds.length > 0 && <div style={{ padding: "8px 14px 12px" }}><KindLegend kinds={kinds} /></div>}
      </div>
      <div className="kg-side">
        {details ? (
          <div className="vc-card">
            <div className="kg-head" style={{ marginBottom: 4 }}><div className="vgf-label" style={{ margin: 0 }}>Selected</div><span className="kg-tag b">{KIND_LABEL[details.kind] || details.kind}</span></div>
            <div style={{ fontSize: "1.15rem", fontWeight: 800 }}>{details.name}</div>
            <div className="kg-note" style={{ marginBottom: 8 }}>{details.cluster}{details.ns ? ` · namespace ${details.ns}` : ""}</div>
            {details.facts.map((f) => <div key={f.k} className="kg-row"><span className="m">{f.k}</span>{f.level ? <span className={"kg-tag " + f.level}>{f.v}</span> : <span>{f.v}</span>}</div>)}
            <div className="kg-note" style={{ marginTop: 8 }}>Open where you act on it: {details.kind === "Node" ? "Ops Twin → A node fails" : ["User", "Group", "ServiceAccount"].includes(details.kind) ? "User & Access → Access paths" : details.kind === "InferenceService" ? "Private AI Factory → AI-BOM" : "Vulnerability Center → Attack paths"}.</div>
          </div>
        ) : <div className="vc-card kg-note">Select a thing to see what it is, what it supports and what depends on it.</div>}
        {busy && <div className="kg-note">Reading…</div>}
      </div>
    </div>
  );
}

/* ───────────────────────────── Ask the graph ───────────────────────────── */

const TRY = ["Who has cluster-admin on any cluster, and how did they get it?", "What depends on the GPU nodes?", "Which pods with a critical CVE can be reached from the internet?", "Which Tier 1 apps have only one replica?", "Which service accounts can read secrets in every namespace?"];

function Ask({ neo, pending, onPendingDone }) {
  const [q, setQ] = useState("");
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (question, savedId) => {
    setBusy(true); setErr(null);
    try {
      setR(savedId ? await getJson(`/api/graph-fleet/saved/${savedId}`, { method: "POST" }) : await getJson("/api/graph-fleet/ask", { method: "POST", body: { question } }));
    } catch (e) { setErr(e.message); setR(null); }
    setBusy(false);
  };
  useEffect(() => { if (pending) { setQ(pending.label); run(pending.label, pending.id); onPendingDone(); } }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!neo) return <div className="vc-card"><div className="vgf-label">Ask the graph needs Neo4j</div><p className="kg-note">Deploy it on the hub (<code>DEPLOY_NEO4J=true ./deploy/dashboard/deploy.sh</code>, on by default) or set NEO4J_URL. Explore and Insights work without it.</p></div>;
  if (!neo.ok) return <div className="vc-card"><div className="vgf-label">Neo4j is not reachable</div><p className="kg-note">{neo.error}</p></div>;
  const csv = () => { if (!r?.rows?.length) return; const cols = r.columns; const esc = (v) => `"${String(typeof v === "object" ? JSON.stringify(v) : v ?? "").replace(/"/g, '""')}"`; const text = [cols.join(","), ...r.rows.map((x) => cols.map((c) => esc(x[c])).join(","))].join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "graph-answer.csv"; a.click(); };
  return (
    <div className="kgx-ask">
      <div className="vc-card kg-side" style={{ gap: 12 }}>
        <div className="kg-form">
          <input aria-label="Question" style={{ flex: 1, minWidth: 260 }} placeholder="Ask about the fleet… e.g. “what depends on gpu-node-1?”" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && run(q)} />
          <button className="vc-btn primary" disabled={busy || !q.trim()} onClick={() => run(q)}>{busy ? "Thinking…" : "Ask"}</button>
        </div>
        {err && <div className="ua-flag crit">{err}</div>}
        {r && <>
          <div className="kgx-bub me">{r.question}</div>
          {r.answer && <div className="kgx-ans">{r.answer}</div>}
          {r.nodes?.length > 0 && <div className="vc-card" style={{ padding: 0, overflow: "hidden" }}><GraphCanvas nodes={r.nodes} links={r.links} height={340} /></div>}
          {r.rows?.length > 0 && <div style={{ overflow: "auto", maxHeight: 320 }}><table className="kg-t2"><thead><tr>{r.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>
            {r.rows.map((x, i) => <tr key={i}>{r.columns.map((c) => <td key={c}>{Array.isArray(x[c]) ? x[c].join(", ") : typeof x[c] === "object" && x[c] ? JSON.stringify(x[c]) : String(x[c] ?? "")}</td>)}</tr>)}
          </tbody></table></div>}
          {!r.rows?.length && <div className="kg-note">Nothing found.</div>}
          <div className="kg-form"><button className="vc-btn sm" onClick={csv} disabled={!r.rows?.length}>Export CSV</button>{r.truncated && <span className="kg-note">First 200 rows.</span>}</div>
        </>}
        {!r && !busy && <div className="kg-note">Every query is checked before it runs: no writes, no procedures, at most 200 rows, 10 seconds. It runs in a read-only Neo4j session.</div>}
      </div>
      <div className="kg-side">
        <div className="vc-card">
          <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Query used</div><span className="kg-tag g">read-only</span></div>
          <pre className="kgx-code">{r?.cypher || "The Cypher query the AI writes appears here."}</pre>
        </div>
        <div className="vc-card"><div className="vgf-label">Try</div><div className="kgx-saved">{TRY.map((t) => <button key={t} onClick={() => { setQ(t); run(t); }}>{t}</button>)}</div></div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Insights ───────────────────────────── */

const COMM_COLORS = ["#3b8cf0", "#8b63e6", "#22a05a", "#dea02e", "#22b8cf", "#e5797d", "#9aa4b8"];

function Insights() {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const load = (fresh) => getJson(`/api/graph-fleet/insights${fresh ? "?refresh=true" : ""}`).then((j) => { setR(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(false); }, []);
  const comm = useMemo(() => {
    if (!r) return null;
    const color = new Map();
    const nodes = r.communities.flatMap((c, i) => c.members.map((m) => { color.set(m.id, COMM_COLORS[i % COMM_COLORS.length]); return m; }));
    const links = [...r.communities.flatMap((c) => c.links), ...r.cross.map((x) => ({ ...x, dashed: true }))];
    return { nodes, links, colorOf: (n) => color.get(n.id) };
  }, [r]);
  if (err) return <div className="vgf-empty">Insights not available: {err}</div>;
  if (!r) return <div className="vgf-empty">Working out single points of failure, communities and attack paths across the fleet…</div>;
  return (
    <div className="kg-side" style={{ gap: 12 }}>
      <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        <div className={"ua-kpi" + (r.kpis.spof ? " crit" : "")}><b>{r.kpis.spof}</b><span>single points of failure</span></div>
        <div className={"ua-kpi" + (r.kpis.attacks ? " warn" : "")}><b>{r.kpis.attacks}</b><span>exploitable paths to sensitive data</span></div>
        <div className="ua-kpi"><b>{r.kpis.communities}</b><span>app communities{r.kpis.unlabelled ? ` · ${r.kpis.unlabelled} apps without a business service` : ""}</span></div>
        <div className="ua-kpi"><b style={{ fontSize: "1rem" }}>{r.engine}</b><span>ranking engine · {ago(r.at)} <button className="vc-btn ghost sm" onClick={() => load(true)}>Refresh</button></span></div>
      </div>
      <div className="kgx-ins">
        <div className="vc-card">
          <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Single points of failure</div><span className="kg-tag b">dependency + PageRank</span></div>
          {r.spof.map((x) => (
            <div key={x.id} className="kg-row"><span><b style={{ fontWeight: 700 }}>{x.name}</b><div className="vc-muted ua-small">{x.kindLabel} · {x.kind === "User" ? x.clusters.join(", ") : x.cluster} · {x.why}</div></span>
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}><span className="kgx-bar"><i style={{ width: `${x.score}%`, background: x.score >= 80 ? "#e5484d" : "#dea02e" }} /></span><b>{x.score}</b></span></div>
          ))}
          {!r.spof.length && <p className="kg-note">Nothing stands out. Label business services (tcs.com/business-service, tcs.com/tier) to weigh what matters most.</p>}
          <p className="kg-note" style={{ marginTop: 8 }}>Score: how much Tier-weighted work depends on it, with PageRank over the whole fleet. Includes people, not only machines.</p>
        </div>
        <div className="kg-side">
          <div className="vc-card" style={{ padding: 0, overflow: "hidden" }}>
            <div className="kg-head" style={{ padding: "12px 14px 0" }}><div className="vgf-label" style={{ margin: 0 }}>Apps that work together</div><span className="kg-tag v">communities</span></div>
            {comm.nodes.length ? <GraphCanvas nodes={comm.nodes} links={comm.links} colorOf={comm.colorOf} height={320} /> : <div className="vgf-empty">No apps share enough to group.</div>}
            <div style={{ padding: "0 14px 12px" }}>
              <div className="kg-legend">{r.communities.map((c, i) => <span key={i}><i className="kgx-dot" style={{ background: COMM_COLORS[i % COMM_COLORS.length] }} />{c.name || `No business service · ${c.members.length} apps`}</span>)}</div>
              <p className="kg-note" style={{ marginTop: 6 }}>From {r.communityBasis}. A group without a business service behaves like one application: label it, or use it as a move group. Dashed: links between groups.</p>
            </div>
          </div>
          <div className="vc-card">
            <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Shortest attack paths to sensitive data</div><span className="kg-tag r">shortest path</span></div>
            {r.attacks.length ? <PathsGraph sharedEnd={false} paths={r.attacks.slice(0, 4).map((a) => ({ kind: "direct", level: "r", steps: a.steps }))} labels={(p, i) => `${r.attacks[i].cluster} · ${r.attacks[i].hops} hops · ${r.attacks[i].cves[0]?.id}`} ariaLabel="Shortest attack paths" />
              : <p className="kg-note">No exploitable path found. Needs image scan results and namespaces labelled tcs.com/data-class.</p>}
            {r.attacks.length > 0 && <p className="kg-note">Fix in the Vulnerability Center → Attack paths, on that cluster.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Status ───────────────────────────── */

const AGENTS = [
  ["Ops Twin", "blast radius from a node to the business service", "now"],
  ["User & Access", "access paths, hidden admin, who can", "now"],
  ["Vulnerability Center", "attack paths: CVEs ranked by real exposure", "now"],
  ["VM Migration", "move groups and waves from traffic", "now"],
  ["Private AI Factory", "AI bill of materials", "now"],
  ["AI Chat and MCP clients", "graph_blast_radius, graph_access_paths, graph_attack_paths, graph_ai_bom", "now"],
  ["AI Intelligence", "incident correlation to one root cause", "next"],
];

function Status({ s, reload }) {
  const [busy, setBusy] = useState(false);
  const sync = async () => { setBusy(true); try { const r = await getJson("/api/graph-fleet/sync", { method: "POST" }); showToast(`${r.synced} of ${r.total} clusters synced`, r.synced === r.total ? "ok" : "warn"); reload(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const neo = s.stores.find((x) => x.kind === "neo4j");
  const pg = s.stores.find((x) => x.kind === "postgres");
  return (
    <div className="kg-side" style={{ gap: 14 }}>
      <div className="kg-form" style={{ justifyContent: "flex-end" }}>{s.you?.isAdmin && <button className="vc-btn" disabled={busy || s.syncing} onClick={sync}>{s.syncing || busy ? "Syncing…" : "Rebuild now"}</button>}</div>
      <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(5, 1fr)" }}>
        <div className="ua-kpi"><b>{s.kpis.things.toLocaleString()}</b><span>things: nodes, pods, services, people, roles…</span></div>
        <div className="ua-kpi"><b>{s.kpis.links.toLocaleString()}</b><span>links: runs on, calls, bound to…</span></div>
        <div className={"ua-kpi" + (s.kpis.synced < s.kpis.total ? " warn" : " ok")}><b>{s.kpis.synced} / {s.kpis.total}</b><span>clusters synced</span></div>
        <div className="ua-kpi"><b>{s.kpis.oldestSec != null ? (s.kpis.oldestSec < 120 ? `${s.kpis.oldestSec} s` : `${Math.round(s.kpis.oldestSec / 60)} min`) : "—"}</b><span>oldest synced copy</span></div>
        <div className="ua-kpi"><b style={{ fontSize: "1.05rem" }}>{s.primary === "neo4j" ? "Neo4j" : s.primary === "postgres" ? "PostgreSQL" : "Memory"}</b><span>{neo ? (neo.ok ? "fleet graph in Neo4j" : `Neo4j not reachable: ${neo.error}`) : "set NEO4J_URL to add Neo4j"}</span></div>
      </div>
      <div className="kg-grid" style={{ gridTemplateColumns: "minmax(0,1fr) 460px" }}>
        <div className="vc-card">
          <div className="vgf-label">Per cluster</div>
          <table className="kg-t2"><thead><tr><th>Cluster</th><th>Things</th><th>Links</th><th>Updated</th><th>State</th></tr></thead><tbody>
            {s.clusters.map((c) => <tr key={c.cluster}><td><b>{c.label || c.cluster}</b></td><td>{(c.things || 0).toLocaleString()}</td><td>{(c.links || 0).toLocaleString()}</td><td>{c.at ? ago(c.at) : "—"}</td>
              <td><span className={"kg-tag " + (c.ok ? "g" : "r")}>{c.ok ? "Synced" : c.stale ? "Not reachable · last copy kept, marked stale" : "Not reachable"}</span>{c.error && <div className="vc-muted ua-small">{c.error}</div>}{c.storeErrors?.length > 0 && <div className="vc-muted ua-small">{c.storeErrors.join("; ")}</div>}</td></tr>)}
            {!s.clusters.length && <tr><td colSpan={5} className="vc-muted">{s.syncing ? "First sync running…" : "No cluster synced yet."}</td></tr>}
          </tbody></table>
          <p className="kg-note" style={{ marginTop: 10 }}>Rebuilt from each cluster every 15 minutes (and on demand). A cluster that can't be reached keeps its last copy, clearly marked stale; agents check the live cluster before any change.{pg ? " A short history is kept in PostgreSQL to show what changed." : ""}</p>
        </div>
        <div className="kg-side">
          <div className="vc-card">
            <div className="vgf-label">Agents using it</div>
            {AGENTS.map(([a, b, w]) => <div key={a} className="kg-row"><b style={{ fontWeight: 600 }}>{a}</b><span className="m" style={{ flex: 1, textAlign: "right" }}>{b}</span><span className={"kg-tag " + (w === "now" ? "g" : "v")}>{w === "now" ? "in use" : "next"}</span></div>)}
          </div>
          <div className="vc-card">
            <div className="vgf-label">Stores</div>
            {s.stores.map((x) => <div key={x.kind} className="kg-row"><b style={{ fontWeight: 600 }}>{x.kind === "neo4j" ? "Neo4j" : x.kind === "postgres" ? "PostgreSQL" : "Memory"}</b><span className="m">{x.kind === "neo4j" ? "whole fleet · Ask, saved questions, PageRank" : x.kind === "postgres" ? "history · what changed" : "latest copy · Explore, Insights"}</span><span className={"kg-tag " + (x.ok ? "g" : "r")}>{x.ok ? "in use" : "error"}</span></div>)}
            {!neo && <p className="kg-note" style={{ marginTop: 6 }}>Add Neo4j for Ask the graph: <code>DEPLOY_NEO4J=true ./deploy/dashboard/deploy.sh</code>.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
