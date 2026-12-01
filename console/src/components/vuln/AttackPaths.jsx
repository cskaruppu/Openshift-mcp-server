import { useEffect, useState } from "react";
import { PathsGraph, GraphCard, getJson, ago } from "../graph/GraphView";

// Vulnerability Center → Attack paths (fleet knowledge graph): every critical
// CVE scores the same; the graph shows which ones an attacker can actually
// reach from outside, and which sensitive data they could get to from there.

const TIER = { "fix-now": ["Fix now", "r"], "this-week": ["This week", "a"], planned: ["Planned", "g"] };

export function AttackPathsTab({ cluster }) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const [sel, setSel] = useState(0);
  const load = (fresh) => getJson(`/api/graph/attack-paths${fresh ? "?refresh=true" : ""}`, { cluster }).then((j) => { setR(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { setR(null); load(false); }, [cluster]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="vgf-empty">Attack paths not available: {err}</div>;
  if (!r) return <div className="vgf-empty">Following every vulnerable workload through Routes, service accounts and secrets…</div>;
  if (r.enabled === false) return <div className="vgf-empty">The knowledge graph is turned off on this cluster.</div>;
  const f = r.findings;
  const shown = f.slice(0, 6);
  const paths = shown.map((x) => ({ kind: x.tier === "fix-now" ? "direct" : "hidden", level: TIER[x.tier][1] === "g" ? "n" : TIER[x.tier][1], steps: x.steps }));
  const cur = f[sel] || f[0];
  const table = (
    <table className="kg-t2"><thead><tr><th>Workload</th><th>Top CVE</th><th>Reachable from outside</th><th>Reaches</th><th>Priority</th></tr></thead>
      <tbody>{f.map((x, i) => <tr key={i}><td>{x.ns}/{x.workload}</td><td>{x.cves[0]?.id} · {x.cves[0]?.cvss ?? "?"}{x.kev ? " · KEV" : ""}</td><td>{x.exposed ? x.entries.map((e) => e.name).join(", ") : "no"}</td><td>{x.dataTargets.join(", ") || (x.access.length ? x.access.map((a) => a.name).join(", ") : "—")}</td><td>{TIER[x.tier][0]}</td></tr>)}</tbody></table>
  );
  return (
    <div className="kg-side" style={{ gap: 14 }}>
      <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        <div className="ua-kpi"><b>{r.kpis.criticalCves}</b><span>critical CVEs by score alone</span></div>
        <div className={"ua-kpi" + (r.kpis.exploitable ? " crit" : "")}><b>{r.kpis.exploitable}</b><span>actually exploitable: reachable, and reach data or known exploited</span></div>
        <div className="ua-kpi ok"><b>{r.kpis.avoidedPct}%</b><span>of vulnerable workloads can be planned, not urgent</span></div>
        <div className={"ua-kpi" + (r.kpis.crownJewels ? "" : " warn")}><b>{r.kpis.crownJewels}</b><span>namespaces holding sensitive data</span></div>
      </div>
      {!r.scans && <div className="ua-flag warn">No image scan results on this cluster yet: run a scan (Images tab) and the paths fill in.</div>}
      {r.note && <div className="kg-note">{r.note}</div>}
      {f.length > 0 ? (
        <div className="kg-grid">
          <GraphCard title="How an attacker would get in" legend={[["r", "Exploitable path"], ["a", "Vulnerable, contained"]]}
            source={`Fleet knowledge graph · Routes, network policies, RBAC, image scans · ${ago(r.at)}`} table={table}
            right={<button onClick={() => load(true)}>Refresh</button>}>
            <PathsGraph sharedEnd={false} paths={paths} labels={(p, i) => `${TIER[shown[i].tier][0]} · ${shown[i].cves[0]?.id} · CVSS ${shown[i].cves[0]?.cvss ?? "?"}${shown[i].kev ? " · known exploited" : ""}`} ariaLabel="Attack paths" />
          </GraphCard>
          <div className="vc-card">
            <div className="vgf-label">Priority by real risk</div>
            <table className="kg-t2"><thead><tr><th>Workload</th><th>CVSS</th><th>Priority</th></tr></thead><tbody>
              {f.slice(0, 12).map((x, i) => <tr key={i} onClick={() => setSel(i)} style={{ cursor: "pointer", background: i === sel ? "rgba(47,127,224,.08)" : undefined }}>
                <td><b>{x.workload}</b><div className="vc-muted ua-small">{x.cves[0]?.id} · {x.cves[0]?.pkg || "image"}</div></td><td>{x.cves[0]?.cvss ?? "?"}</td>
                <td><span className={"kg-tag " + TIER[x.tier][1]}>{TIER[x.tier][0]}</span><div className="vc-muted ua-small">{x.exposed ? (x.reachesData ? `outside → ${x.dataTargets[0]}` : "outside, no data") : "internal only"}</div></td></tr>)}
            </tbody></table>
            {cur?.fix && <div className="kg-sug" style={{ marginTop: 10 }}><h5>{cur.workload} <span className="kg-tag r">fix now</span></h5><p>{cur.fix}</p>{cur.cves[0]?.fixed && <p>Fixed in {cur.cves[0].fixed}.</p>}</div>}
          </div>
        </div>
      ) : r.scans && <div className="vgf-empty">No critical or high CVE in running workloads.</div>}
    </div>
  );
}
