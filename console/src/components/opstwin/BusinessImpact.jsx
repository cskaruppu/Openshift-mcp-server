import { useEffect, useState } from "react";
import { ColumnGraph, GraphCard, getJson, ago } from "../graph/GraphView";

// Ops Twin → node scenarios: what breaks if the node goes down, followed through
// the fleet knowledge graph from pods to services, applications and the
// business service they support (tcs.com/business-service, tcs.com/tier).

const LV = { down: "r", brief: "r", degraded: "a", ok: "n" };

export default function BusinessImpact({ cluster, node }) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    if (!node) return;
    let live = true;
    setR(null); setErr(null);
    getJson(`/api/graph/blast?node=${encodeURIComponent(node)}`, { cluster }).then((j) => { if (live) setR(j); }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [cluster, node]);
  if (!node) return null;
  if (err) return <div className="vc-card kg-note">Business impact not available: {err}</div>;
  if (!r) return <div className="vc-card vgf-empty">Following {node} through the knowledge graph…</div>;
  if (r.enabled === false) return null;
  const c = r.columns;
  const columns = [
    { title: "Node", items: [{ id: c.node.id, name: c.node.name, sub: "Node · what-if: down", level: "r" }] },
    { title: "Workloads on it", items: c.pods.slice(0, 12).map((p) => ({ id: p.id, name: p.name, sub: p.sub, level: LV[p.state] })) },
    { title: "Services", items: c.services.slice(0, 12).map((s) => ({ id: s.id, name: s.name, sub: "Service", level: LV[s.state] })) },
    { title: "Applications", items: c.apps.slice(0, 12).map((a) => ({ id: a.id, name: a.name, sub: r.stateText[a.state], level: LV[a.state] })) },
    ...(c.business.length ? [{ title: "Business service", items: c.business.map((b) => ({ id: b.id, name: b.name, sub: `${b.tier ? `Tier ${b.tier} · ` : ""}${r.stateText[b.state]}`, level: LV[b.state] })) }] : []),
  ];
  const table = (
    <table className="kg-t2"><thead><tr><th>Workload</th><th>Namespace</th><th>Replicas lost</th><th>Effect</th></tr></thead>
      <tbody>{c.pods.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.ns}</td><td>{p.lost} of {p.total}{p.cantMove ? " · storage on node" : ""}</td><td>{r.stateText[p.state]}</td></tr>)}</tbody></table>
  );
  return (
    <div className="kg-side" style={{ marginTop: 14 }}>
      <GraphCard title={`Blast radius · what breaks if ${node} goes down`} legend={[["r", "Goes down"], ["a", "Degraded"]]}
        source={`Fleet knowledge graph · ${ago(r.at)}`} table={table}>
        {c.pods.length ? <ColumnGraph columns={columns} links={r.links} ariaLabel={`Blast radius of ${node}`} /> : <div className="vgf-empty">No application workloads run on {node}.</div>}
        {r.note && <div className="kg-note">{r.note}</div>}
      </GraphCard>
      <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        <div className={"ua-kpi" + (r.kpis.tier1Affected ? " crit" : "")}><b>{r.kpis.tier1Affected}</b><span>Tier 1 services affected</span></div>
        <div className="ua-kpi"><b>{r.kpis.appsAffected}</b><span>applications affected</span></div>
        <div className={"ua-kpi" + (r.kpis.cannotMove ? " crit" : "")}><b>{r.kpis.cannotMove}</b><span>pods that cannot move (storage on node)</span></div>
        <div className={"ua-kpi" + (r.kpis.risk >= 60 ? " crit" : r.kpis.risk >= 30 ? " warn" : "")}><b>{r.kpis.risk}</b><span>business risk (0–100)</span></div>
      </div>
      {c.business.filter((b) => b.state !== "ok").map((b) => (
        <div key={b.id} className="kg-row"><span>{b.name} {r.stateText[b.state]}<div className="kg-path">{(b.path || []).map((s, i) => <span key={i}>{i > 0 && <i>→ </i>}<b>{s}</b></span>)}</div></span>{b.tier && <span className={"kg-tag " + (b.tier === 1 ? "r" : "a")}>Tier {b.tier}</span>}</div>
      ))}
      {r.suggestions.length > 0 && <div className="vgf-label" style={{ marginTop: 6 }}>Fix before maintenance</div>}
      {[...r.suggestions].sort((a, b) => (a.level === "crit" ? 0 : 1) - (b.level === "crit" ? 0 : 1)).slice(0, 6).map((s, i) => <div key={i} className="kg-sug"><h5>{s.title}<span className={"kg-tag " + (s.level === "crit" ? "r" : "a")}>{s.level === "crit" ? "fix first" : "spread"}</span></h5><p>{s.text}</p></div>)}
    </div>
  );
}
