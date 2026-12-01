import { useEffect, useState } from "react";
import { ColumnGraph, GraphCard, getJson, ago } from "../graph/GraphView";

// Private AI Factory → AI bill of materials (fleet knowledge graph): for each
// served model, where it came from, where it runs, which apps depend on it and
// who can call it — evidence for ISO/IEC 42001 and the EU AI Act. Read from
// KServe, the nodes it runs on, and labels/annotations:
//   InferenceService annotations: tcs.com/model, tcs.com/model-version,
//     tcs.com/licence, tcs.com/model-card, tcs.com/training-data,
//     tcs.com/data-sources ("name@owner,…"), tcs.com/risk-class, tcs.com/human-oversight
//   App label: tcs.com/uses-model ("llama-31-8b,bge-m3")

const OK = { ok: ["✓", "g"], gap: ["1 gap", "a"], missing: ["missing", "r"] };

export default function AiBom({ cluster }) {
  const [model, setModel] = useState(null);
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let live = true;
    setErr(null);
    getJson(`/api/graph/ai-bom${model ? `?model=${encodeURIComponent(model)}` : ""}`, { cluster: cluster || undefined })
      .then((j) => { if (live) setR(j); }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [cluster, model]);
  if (err) return <div className="cc-empty">AI bill of materials not available: {err}</div>;
  if (!r) return <div className="cc-empty">Reading models, GPUs and the apps that call them…</div>;
  if (r.enabled === false) return <div className="cc-empty">The knowledge graph is turned off on this cluster.</div>;
  if (!r.models.length) return <div className="cc-empty">No KServe models are served on this cluster.</div>;
  const sel = r.models.find((m) => m.isvc === r.selected) || r.models[0];
  // One box per thing; a thing on the selected model's path keeps that highlight.
  const uniq = (items) => { const m = new Map(); for (const x of items) { const cur = m.get(x.id); if (!cur || (x.level !== "n" && cur.level === "n")) m.set(x.id, x); } return [...m.values()]; };
  const spofNode = r.spof.find((s) => s.models.includes(sel.isvc));
  const columns = [
    { title: "Data", items: uniq(r.models.flatMap((m) => m.data.map((d) => ({ id: `d:${d.name}`, name: d.name, sub: d.owner ? `owner ${d.owner}` : "owner missing", level: m.isvc === sel.isvc ? (d.owner ? "v" : "a") : "n" })))) },
    { title: "Model", items: r.models.map((m) => ({ id: `m:${m.isvc}`, name: m.model || m.isvc, sub: m.version ? `version ${m.version}` : "version not set", level: m.isvc === sel.isvc ? "v" : "n" })) },
    { title: "GPU node", items: r.gpuNodes.map((n) => ({ id: `g:${n.name}`, name: n.name, sub: `${n.gpus || "?"} × ${n.product || "GPU"}`, level: r.spof.some((s) => s.node === n.name) && n.models.includes(sel.isvc) ? "a" : n.models.includes(sel.isvc) ? "v" : "n" })) },
    { title: "Serving", items: r.models.map((m) => ({ id: `s:${m.isvc}`, name: m.isvc, sub: `KServe · ${m.replicas} replica${m.replicas === 1 ? "" : "s"}${m.ready ? "" : " · not ready"}`, level: m.isvc === sel.isvc ? "v" : m.ready ? "n" : "r" })) },
    { title: "Apps / teams", items: uniq(r.models.flatMap((m) => m.apps.map((a) => ({ id: `a:${a.name}`, name: a.name, sub: a.owner || a.ns || "", level: m.isvc === sel.isvc ? "v" : "n" })))) },
  ].filter((c) => c.items.length);
  const links = r.models.flatMap((m) => [
    ...m.data.map((d) => ({ from: `d:${d.name}`, to: `m:${m.isvc}` })),
    ...m.nodes.map((n) => ({ from: `m:${m.isvc}`, to: `g:${n}` })),
    ...m.nodes.map((n) => ({ from: `g:${n}`, to: `s:${m.isvc}` })),
    ...m.apps.map((a) => ({ from: `s:${m.isvc}`, to: `a:${a.name}` })),
  ].map((l) => ({ ...l, level: m.isvc === sel.isvc ? "v" : "n" })));
  const table = (
    <table className="kg-t2"><thead><tr><th>Model</th><th>Serving</th><th>GPU nodes</th><th>Apps</th><th>Data</th></tr></thead>
      <tbody>{r.models.map((m) => <tr key={m.isvc}><td>{m.model || "—"}{m.version ? ` · ${m.version}` : ""}</td><td>{m.isvc} ({m.replicas})</td><td>{m.nodes.join(", ") || "—"}</td><td>{m.apps.map((a) => a.name).join(", ") || "—"}</td><td>{m.data.map((d) => d.name).join(", ") || "—"}</td></tr>)}</tbody></table>
  );
  const evid = `${r.checklist.filter((c) => c.ok === "ok").length} / ${r.checklist.length}`;
  return (
    <div className="kg-bom kg-side" style={{ gap: 14 }}>
      <div className="kg-head">
        <div><h3 className="cc-sec" style={{ margin: 0 }}>AI bill of materials · {sel.model || sel.isvc}</h3>
          <div className="kg-note">Where each model came from, where it runs, which apps depend on it and who can call it. Evidence for ISO/IEC 42001 and the EU AI Act.</div></div>
        <div className="kg-form">
          <select aria-label="Model" value={sel.isvc} onChange={(e) => setModel(e.target.value)}>{r.models.map((m) => <option key={m.isvc} value={m.isvc}>{m.model || m.isvc}</option>)}</select>
          <a className="vc-btn sm" href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify({ cluster: r.cluster, at: r.at, models: r.models, gpuNodes: r.gpuNodes, evidence: { model: sel.isvc, checklist: r.checklist } }, null, 2))}`} download={`ai-bom-${sel.isvc}.json`}>Export AI-BOM</a>
        </div>
      </div>
      <div className="ua-kpis" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        <div className="ua-kpi"><b>{r.kpis.models}</b><span>models serving · {r.kpis.gpuNodes} GPU node{r.kpis.gpuNodes === 1 ? "" : "s"}</span></div>
        <div className="ua-kpi"><b>{r.kpis.appsOnSelected}</b><span>apps depending on this model</span></div>
        <div className={"ua-kpi" + (spofNode ? " warn" : " ok")}><b>{spofNode ? spofNode.node : "none"}</b><span>{spofNode ? `single point of failure · ${spofNode.models.join(" + ")} stop together` : "single point of failure"}</span></div>
        <div className={"ua-kpi" + (r.checklist.every((c) => c.ok === "ok") ? " ok" : " warn")}><b>{evid}</b><span>compliance evidence</span></div>
      </div>
      <div className="kg-grid">
        <GraphCard title="Lineage and dependencies" legend={[["v", "Selected model path"], ["a", "Single point of failure"]]} source={`Fleet knowledge graph · KServe, GPU nodes, app labels · ${ago(r.at)}`} table={table}>
          <ColumnGraph columns={columns} links={links} ariaLabel="AI bill of materials" />
        </GraphCard>
        <div className="vc-card">
          <div className="vgf-label">Evidence checklist <span>ISO 42001 · EU AI Act</span></div>
          {r.checklist.map((c) => <div key={c.id} className="kg-row"><span><b style={{ fontWeight: 600 }}>{c.label}</b><div className="vc-muted ua-small">{c.detail}</div></span><span className={"kg-tag " + OK[c.ok][1]}>{OK[c.ok][0]}</span></div>)}
          {spofNode && <div className="kg-sug" style={{ marginTop: 10 }}><h5>{spofNode.models.join(" and ")} stop if {spofNode.node} fails <span className="kg-tag a">resilience</span></h5><p>All replicas run on one GPU node. Allow a second replica on another GPU node, or check it in Ops Twin (A node fails).</p></div>}
          {!sel.apps.length && <p className="kg-note" style={{ marginTop: 8 }}>No app is labelled as calling this model. Label callers with tcs.com/uses-model={sel.isvc}.</p>}
        </div>
      </div>
    </div>
  );
}
