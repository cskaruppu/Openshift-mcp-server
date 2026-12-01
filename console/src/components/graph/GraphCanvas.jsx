import { useEffect, useRef } from "react";

// Interactive graph canvas (Cytoscape.js): click to select and expand, drag to
// move, scroll to zoom. Colours by kind; a highlighted path is drawn in red.

export const KIND_COLOR = {
  App: "#3b8cf0", BusinessService: "#22a05a", Service: "#5aa2ff", Route: "#5aa2ff", Workload: "#6f9ce0", Pod: "#7aa7e8",
  Node: "#9aa4b8", PV: "#9aa4b8", PVC: "#9aa4b8", Namespace: "#7a8399", User: "#a78bfa", Group: "#8b63e6",
  ServiceAccount: "#e59a1e", Secret: "#dea02e", Role: "#e5484d", Binding: "#e5797d", CVE: "#e5484d", Image: "#7a8399",
  Internet: "#e5484d", InferenceService: "#b57cf0", Model: "#c084fc", DataSource: "#22b8cf", Data: "#22b8cf",
};
export const KIND_LABEL = { App: "App", BusinessService: "Business service", Service: "Service", Workload: "Workload", Pod: "Pod", Node: "Node", User: "Person", Group: "Group", ServiceAccount: "Service account", Secret: "Secret", Role: "Role", Binding: "Binding", CVE: "Risk", InferenceService: "Model serving", Model: "Model", Route: "Route", PV: "Volume", PVC: "Claim", Image: "Image", Internet: "Internet", DataSource: "Data source", Namespace: "Namespace" };

let _cy = null;
const loadCy = () => (_cy ||= import("cytoscape").then((m) => m.default || m));

export default function GraphCanvas({ nodes = [], links = [], selected = null, highlight = null, onSelect, height = 520, layout = "cose", colorOf = null }) {
  const box = useRef(null);
  const cyRef = useRef(null);
  const sel = useRef(onSelect);
  sel.current = onSelect;

  useEffect(() => {
    let dead = false;
    loadCy().then((cytoscape) => {
      if (dead || !box.current) return;
      const css = getComputedStyle(box.current);
      const ink = css.getPropertyValue("--vc-ink").trim() || "#e8ecf4";
      const line = css.getPropertyValue("--vc-ink-3").trim() || "#6f788b";
      const hl = new Set(highlight?.nodes || []);
      const hlEdges = new Set((highlight?.links || []).map((l) => `${l.from}>${l.to}`));
      const elements = [
        ...nodes.map((n) => ({ data: { id: n.id, label: n.name, kind: n.kind, color: colorOf?.(n) || KIND_COLOR[n.kind] || "#9aa4b8", hot: hl.has(n.id) ? 1 : 0, sel: n.id === selected ? 1 : 0 } })),
        ...links.filter((l) => nodes.some((n) => n.id === l.from) && nodes.some((n) => n.id === l.to)).map((l, i) => ({ data: { id: `e${i}`, source: l.from, target: l.to, rel: l.rel || "", hot: hlEdges.has(`${l.from}>${l.to}`) || hlEdges.has(`${l.to}>${l.from}`) ? 1 : 0, dashed: l.dashed ? 1 : 0 } })),
      ];
      if (cyRef.current) cyRef.current.destroy();
      const cy = cytoscape({
        container: box.current, elements, wheelSensitivity: 0.25, minZoom: 0.2, maxZoom: 3,
        style: [
          { selector: "node", style: { "background-color": "data(color)", "background-opacity": 0.2, "border-width": 2, "border-color": "data(color)", width: 30, height: 30, label: "data(label)", color: ink, "font-size": 10.5, "font-weight": 600, "text-valign": "bottom", "text-margin-y": 5, "text-max-width": 110, "text-wrap": "ellipsis", "font-family": "Inter, sans-serif" } },
          { selector: "node[sel = 1]", style: { width: 42, height: 42, "border-width": 4, "background-opacity": 0.35, "font-size": 12, "font-weight": 800 } },
          { selector: "node[hot = 1]", style: { "border-color": "#e5484d", "border-width": 3 } },
          { selector: "edge", style: { width: 1.4, "line-color": line, "line-opacity": 0.55, "curve-style": "bezier", "target-arrow-shape": "triangle", "target-arrow-color": line, "arrow-scale": 0.7, label: "data(rel)", "font-size": 8, color: line, "text-rotation": "autorotate", "text-opacity": 0.75, "font-family": "Inter, sans-serif" } },
          { selector: "edge[hot = 1]", style: { width: 2.6, "line-color": "#e5484d", "target-arrow-color": "#e5484d", "line-opacity": 1 } },
          { selector: "edge[dashed = 1]", style: { "line-style": "dashed", "line-color": "#dea02e", "target-arrow-shape": "none" } },
          { selector: ":selected", style: { "overlay-opacity": 0 } },
        ],
        layout: { name: layout, animate: false, nodeRepulsion: () => 9000, idealEdgeLength: () => 90, padding: 30, randomize: false },
      });
      // A few things fill the canvas at a huge size: keep text at a readable scale.
      if (cy.zoom() > 1.1) { cy.zoom(1.1); cy.center(); }
      cy.on("tap", "node", (e) => sel.current?.(e.target.id()));
      cyRef.current = cy;
    });
    return () => { dead = true; };
  }, [nodes, links, selected, highlight, layout, colorOf]);

  useEffect(() => () => { if (cyRef.current) cyRef.current.destroy(); }, []);
  const zoom = (f) => { const cy = cyRef.current; if (cy) cy.zoom({ level: cy.zoom() * f, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }); };
  return (
    <div className="kgx-canvas" style={{ height }}>
      <div ref={box} style={{ position: "absolute", inset: 0 }} role="img" aria-label="Graph" />
      <div className="kgx-tools">
        <button onClick={() => zoom(0.8)} aria-label="Zoom out">−</button>
        <button onClick={() => cyRef.current?.fit(undefined, 30)} aria-label="Fit">⤢</button>
        <button onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
      </div>
      <div className="kgx-hint">Click a thing to expand · drag to move · scroll to zoom</div>
    </div>
  );
}

export function KindLegend({ kinds }) {
  return <div className="kg-legend">{kinds.map((k) => <span key={k}><i className="kgx-dot" style={{ background: KIND_COLOR[k] }} />{KIND_LABEL[k] || k}</span>)}</div>;
}
