import { useState } from "react";
import { ColumnGraph, GraphCard, getJson } from "./graph/GraphView";

// VM Migration Agent → Move groups (fleet knowledge graph): VMs that talk to
// each other are grouped from real traffic, so each wave moves a working
// application, not half of one. Traffic comes from NSX, Aria Operations for
// Networks or firewall logs as CSV: source, destination, bytes per day.

const SAMPLE = "source,destination,bytes_per_day\nweb-01,app-db-01,52000000\n";

export default function MoveGroups({ vms = [] }) {
  const [csv, setCsv] = useState("");
  const [minMB, setMinMB] = useState(1);
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(false);

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      setR(await getJson("/api/graph-fleet/move-groups", { method: "POST", body: { csv, minBytes: Math.round(Number(minMB) * 1e6), vms: vms.map((v) => ({ name: v.name, diskGB: v.diskGiB || 0, app: v.app || null })) } }));
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const onFile = (e) => { const f = e.target.files?.[0]; if (f) f.text().then(setCsv); };

  if (!open) return (
    <div className="vc-card" style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 260 }}><div className="vgf-label" style={{ margin: 0 }}>Move groups <span>which VMs must move together, from real traffic between them</span></div></div>
      <button className="vc-btn" onClick={() => setOpen(true)}>Plan waves from traffic</button>
    </div>
  );

  const waves = r?.groups || [];
  const columns = waves.map((g) => ({ title: `Wave ${g.wave} · ${g.name}`.slice(0, 40), items: g.members.slice(0, 14).map((m) => ({ id: m, name: m, sub: g.blockers.includes(m) ? "used by another wave" : null, level: g.blockers.includes(m) ? "r" : ["b", "v", "g"][(g.wave - 1) % 3] })) }));
  const links = (r?.cross || []).slice(0, 40).map((c) => ({ from: c.a, to: c.b, level: "a", dashed: true }));
  const table = (
    <table className="kg-t2"><thead><tr><th>Wave</th><th>VMs</th><th>Talks to waves</th></tr></thead>
      <tbody>{waves.map((g) => <tr key={g.index}><td>{g.wave} · {g.name}</td><td>{g.members.join(", ")}</td><td>{g.dependsOn.map((d) => waves.find((x) => x.index === d)?.wave).filter(Boolean).join(", ") || "none"}</td></tr>)}</tbody></table>
  );
  return (
    <div className="kg-side" style={{ marginTop: 14, gap: 14 }}>
      <div className="vc-card">
        <div className="vgf-label">Move groups <span>traffic between VMs as CSV: source, destination, bytes per day (NSX, Aria Operations for Networks or firewall logs)</span></div>
        <div className="kg-form">
          <textarea aria-label="Traffic CSV" placeholder={SAMPLE} value={csv} onChange={(e) => setCsv(e.target.value)} />
          <input type="file" accept=".csv,text/csv,text/plain" onChange={onFile} aria-label="Upload CSV" />
          <label className="vc-muted">Ignore links under <input type="number" min="0" step="0.5" value={minMB} onChange={(e) => setMinMB(e.target.value)} style={{ width: 70 }} /> MB/day</label>
          <button className="vc-btn primary" disabled={busy || !csv.trim()} onClick={run}>{busy ? "Grouping…" : "Find move groups"}</button>
          <span className="kg-note">{vms.length ? `${vms.length} VMs from vCenter are used to tell VMs from outside systems.` : "Connect vCenter to tell VMs from outside systems."} Traffic is used here only, not stored.</span>
        </div>
        {err && <div className="ua-flag crit" style={{ marginTop: 8 }}>{err}</div>}
      </div>
      {r && (
        <div className="kg-grid">
          <GraphCard title={`${r.kpis.vms} VMs in ${r.kpis.groups} move groups`} legend={[["a", "Traffic between waves (needs a temporary route)"], ["r", "Blocker"]]} source="Fleet knowledge graph · traffic you provided" table={table}>
            {columns.length ? <ColumnGraph columns={columns} links={links} ariaLabel="Move groups" /> : <div className="vgf-empty">No traffic above the threshold.</div>}
          </GraphCard>
          <div className="kg-side">
            <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
              <div className="ua-kpi"><b>{r.kpis.groups}</b><span>move groups</span></div>
              <div className={"ua-kpi" + (r.kpis.crossing ? " warn" : "")}><b>{r.kpis.crossing}</b><span>links crossing waves</span></div>
              <div className={"ua-kpi" + (r.kpis.external ? " warn" : "")}><b>{r.kpis.external}</b><span>outside systems</span></div>
              <div className="ua-kpi"><b>{r.kpis.downtimeMin != null ? `~${Math.round(r.kpis.downtimeMin)} min` : "—"}</b><span>estimated copy time, all waves</span></div>
            </div>
            <div className="vc-card">
              <div className="vgf-label">Wave plan</div>
              {waves.map((g) => <div key={g.index} className="kg-row"><span><b>Wave {g.wave}</b> · {g.name}<div className="vc-muted ua-small">{g.members.length} VMs{g.diskGB ? ` · ${(g.diskGB / 1000).toFixed(1)} TB` : ""}{g.downtimeMin ? ` · ~${g.downtimeMin} min` : ""}</div></span><span className={"kg-tag " + (g.blockers.length ? "a" : "g")}>{g.blockers.length ? `${g.blockers.length} blocker` : "Ready"}</span></div>)}
              {r.blockers.map((b) => <div key={b.vm} className="kg-sug" style={{ marginTop: 8 }}><h5>{b.vm} is used by another wave <span className="kg-tag r">blocker</span></h5><p>{b.share}% of its traffic goes to wave {b.usedBy.map((u) => waves.find((x) => x.index === u)?.wave).filter(Boolean).join(", ")}. Move it with the wave that depends on it most, and keep a route open for the others until they move.</p></div>)}
              {r.external.slice(0, 5).map((e) => <div key={e.host} className="kg-sug" style={{ marginTop: 8 }}><h5>{e.host} stays where it is <span className="kg-tag a">check</span></h5><p>Called by {e.usedBy.slice(0, 4).join(", ")}{e.usedBy.length > 4 ? "…" : ""}. Allow it through the firewall from OpenShift before those waves move.</p></div>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
