import { useEffect, useState } from "react";
import { getJson, ago } from "./GraphView";
import { showToast } from "../../store/toastStore";

// Automation Hub → Knowledge graph: the shared map every agent reads, and how
// fresh each cluster's copy is. A read-only copy: rebuilt by each cluster's
// agent, never the source of truth.

const AGENTS = [
  ["Ops Twin", "blast radius from a node to the business service", "now"],
  ["User & Access", "access paths, hidden admin, who can", "now"],
  ["Vulnerability Center", "attack paths: CVEs ranked by real exposure", "now"],
  ["VM Migration", "move groups and waves from traffic", "now"],
  ["Private AI Factory", "AI bill of materials", "now"],
  ["AI Chat and MCP clients", "graph_blast_radius, graph_access_paths, graph_attack_paths, graph_ai_bom", "now"],
  ["AI Intelligence", "incident correlation to one root cause", "next"],
];

export default function KnowledgeGraph() {
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cy, setCy] = useState("MATCH (n:Thing) RETURN n.kind AS kind, count(*) AS things ORDER BY things DESC");
  const [rows, setRows] = useState(null);
  const load = () => getJson("/api/graph-fleet").then((j) => { setS(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, []);
  const sync = async () => { setBusy(true); try { const r = await getJson("/api/graph-fleet/sync", { method: "POST" }); showToast(`${r.synced} of ${r.total} clusters synced`, r.synced === r.total ? "ok" : "warn"); load(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const query = async () => { setBusy(true); try { setRows((await getJson("/api/graph-fleet/query", { method: "POST", body: { cypher: cy } })).rows); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  if (err) return <div className="vgf-empty">Knowledge graph not available: {err}</div>;
  if (!s) return <div className="vgf-empty">Reading the knowledge graph…</div>;
  if (s.enabled === false) return <div className="vgf-empty">The knowledge graph is turned off (KNOWLEDGE_GRAPH=off on the hub).</div>;
  const neo = s.stores.find((x) => x.kind === "neo4j");
  const pg = s.stores.find((x) => x.kind === "postgres");
  return (
    <div className="kg-side" style={{ gap: 14 }}>
      <div className="kg-head">
        <div><h3 style={{ margin: 0 }}>Fleet knowledge graph</h3>
          <div className="kg-note" style={{ maxWidth: 900 }}>One map of how everything is connected across the fleet: nodes, pods, services, apps, people, roles, models and vulnerabilities. Every agent reads the same map, so no two screens disagree. It is a read-only copy rebuilt by the agent on each cluster; the cluster stays the source of truth.</div></div>
        {s.you?.isAdmin && <button className="vc-btn" disabled={busy || s.syncing} onClick={sync}>{s.syncing || busy ? "Syncing…" : "Rebuild now"}</button>}
      </div>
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
            {s.stores.map((x) => <div key={x.kind} className="kg-row"><b style={{ fontWeight: 600 }}>{x.kind === "neo4j" ? "Neo4j" : x.kind === "postgres" ? "PostgreSQL" : "Memory"}</b><span className="m">{x.kind === "neo4j" ? "whole fleet · explore and query" : x.kind === "postgres" ? "history · what changed" : "latest copy"}</span><span className={"kg-tag " + (x.ok ? "g" : "r")}>{x.ok ? "in use" : "error"}</span></div>)}
            {!neo && <p className="kg-note" style={{ marginTop: 6 }}>Neo4j is optional: deploy deploy/dashboard/manifests/neo4j.yaml and set NEO4J_URL on the hub.</p>}
          </div>
        </div>
      </div>
      {neo?.ok && s.you?.isAdmin && (
        <div className="vc-card">
          <div className="vgf-label">Explore (read-only Cypher)</div>
          <div className="kg-form"><textarea value={cy} onChange={(e) => setCy(e.target.value)} style={{ minHeight: 60 }} aria-label="Cypher query" /><button className="vc-btn primary" disabled={busy} onClick={query}>Run</button></div>
          {rows && <div style={{ overflow: "auto", maxHeight: 360, marginTop: 8 }}><table className="kg-t2"><thead><tr>{Object.keys(rows[0] || {}).map((k) => <th key={k}>{k}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{Object.values(r).map((v, j) => <td key={j}>{typeof v === "object" ? JSON.stringify(v) : String(v)}</td>)}</tr>)}</tbody></table></div>}
        </div>
      )}
    </div>
  );
}
