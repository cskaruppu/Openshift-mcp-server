import { useMemo, useState } from "react";

// Fleet knowledge graph: shared drawings.
//   ColumnGraph — things in columns (node → pods → services → apps → business),
//                 linked left to right. Used by Blast radius and the AI bill of materials.
//   PathsGraph  — one row per path from a shared start to a shared end. Used by
//                 Access paths and Attack paths.
// Levels colour a box: r = goes down / admin-level, a = degraded / indirect,
// n = not affected, b = the subject, v = selected, g = blocked / fine.
// Every drawing has a Table view with the same facts as text.

const BOX_H = 46, GAP_Y = 18, TOP = 26;

function Box({ x, y, w, item }) {
  return (
    <g className={"kg-box " + (item.level || "n")}>
      <title>{[item.kindLabel || item.kind, item.name, item.sub].filter(Boolean).join(" · ")}</title>
      <rect x={x} y={y - BOX_H / 2} width={w} height={BOX_H} rx="9" className="kg-under" />
      <rect x={x} y={y - BOX_H / 2} width={w} height={BOX_H} rx="9" />
      <text x={x + 11} y={item.sub ? y - 4 : y + 4} className="kg-t">{clip(item.name, w)}</text>
      {item.sub && <text x={x + 11} y={y + 12} className="kg-s">{clip(item.sub, w, 5.9)}</text>}
    </g>
  );
}
const clip = (s, w, px = 7.4) => { const max = Math.floor((w - 20) / px); const t = String(s ?? ""); return t.length > max ? t.slice(0, Math.max(1, max - 1)) + "…" : t; };
const curve = (x1, y1, x2, y2) => { const mx = (x1 + x2) / 2; return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`; };
const linkLevel = (a, b) => (a === "r" || b === "r" ? "r" : a === "a" || b === "a" ? "a" : a === "v" || b === "v" ? "v" : "n");

export function ColumnGraph({ columns, links = [], width = 1000, ariaLabel }) {
  const layout = useMemo(() => {
    const n = columns.length;
    const colW = Math.floor((width - 10) / n);
    const boxW = Math.min(200, colW - 26);
    const rows = Math.max(1, ...columns.map((c) => c.items.length));
    const height = TOP + rows * (BOX_H + GAP_Y) + 4;
    const pos = new Map();
    columns.forEach((c, ci) => {
      const total = c.items.length * (BOX_H + GAP_Y) - GAP_Y;
      const start = TOP + (height - TOP - total) / 2 + BOX_H / 2;
      c.items.forEach((it, i) => pos.set(it.id, { x: 5 + ci * colW, y: start + i * (BOX_H + GAP_Y), w: boxW, item: it }));
    });
    return { colW, boxW, height, pos };
  }, [columns, width]);
  return (
    <svg className="kg-svg" viewBox={`0 0 ${width} ${layout.height}`} role="img" aria-label={ariaLabel}>
      {columns.map((c, ci) => <text key={ci} x={7 + ci * layout.colW} y={12} className="kg-h">{c.title}</text>)}
      {links.map((l, i) => {
        const a = layout.pos.get(l.from), b = layout.pos.get(l.to);
        if (!a || !b) return null;
        return <path key={i} d={curve(a.x + a.w, a.y, b.x, b.y)} className={"kg-l " + (l.level || linkLevel(a.item.level, b.item.level)) + (l.dashed ? " dash" : "")} />;
      })}
      {[...layout.pos.values()].map((p) => <Box key={p.item.id} x={p.x} y={p.y} w={p.w} item={p.item} />)}
    </svg>
  );
}

export function PathsGraph({ paths, width = 1000, labels, ariaLabel, sharedEnd = true }) {
  const layout = useMemo(() => {
    if (!paths.length) return null;
    const start = paths[0].steps[0];
    const end = sharedEnd ? paths[0].steps[paths[0].steps.length - 1] : null;
    const inner = paths.map((p) => (sharedEnd ? p.steps.slice(1, -1) : p.steps.slice(1)));
    const cols = Math.max(1, ...inner.map((x) => x.length)) + (sharedEnd ? 2 : 1);
    const colW = Math.floor((width - 10) / cols);
    const boxW = Math.min(200, colW - 22);
    const rowH = BOX_H + 40;
    const height = TOP + paths.length * rowH + 6;
    const mid = TOP + (height - TOP) / 2;
    const rows = inner.map((steps, ri) => ({ y: TOP + ri * rowH + rowH / 2 + 8, steps, kind: paths[ri].kind, level: paths[ri].level, label: labels?.(paths[ri], ri) }));
    return { start, end, cols, colW, boxW, height, mid, rows };
  }, [paths, width, labels]);
  if (!layout) return null;
  const { start, end, cols, colW, boxW, height, mid, rows } = layout;
  const xEnd = 5 + (cols - 1) * colW;
  return (
    <svg className="kg-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
      {rows.map((r, ri) => {
        const dashed = r.kind === "hidden";
        const pts = [{ x: 5 + boxW, y: mid }, ...r.steps.map((_, i) => ({ x: 5 + (i + 1) * colW, y: r.y, x2: 5 + (i + 1) * colW + boxW })), ...(end ? [{ x: xEnd, y: mid }] : [])];
        const segs = [];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const lv = r.level || (r.steps.some((s) => s.level === "r") ? (dashed ? "a" : "r") : "n");
          segs.push(<path key={i} d={curve(a.x2 ?? a.x, a.y, b.x, b.y)} className={"kg-l " + lv + (dashed ? " dash" : "")} />);
        }
        return <g key={ri}>{segs}{r.label && <text x={5 + colW} y={r.y - BOX_H / 2 - 8} className={"kg-pl " + (r.level || (dashed ? "a" : "r"))}>{r.label}</text>}</g>;
      })}
      <Box x={5} y={mid} w={boxW} item={start} />
      {rows.map((r, ri) => r.steps.map((s, i) => <Box key={`${ri}-${i}`} x={5 + (i + 1) * colW} y={r.y} w={boxW} item={s} />))}
      {end && <Box x={xEnd} y={mid} w={boxW} item={end} />}
    </svg>
  );
}

/** Graph / Table switch with a legend and the "where this came from" line. */
export function GraphCard({ title, right, legend = [], source, table, children }) {
  const [mode, setMode] = useState("graph");
  return (
    <div className="vc-card kg-card">
      <div className="kg-head">
        <div className="vgf-label" style={{ margin: 0 }}>{title}</div>
        <div className="kg-seg">
          <button className={mode === "graph" ? "on" : ""} onClick={() => setMode("graph")}>Graph</button>
          <button className={mode === "table" ? "on" : ""} onClick={() => setMode("table")}>Table</button>
          {right}
        </div>
      </div>
      {mode === "graph" ? children : table}
      <div className="kg-legend">
        {legend.map(([lv, t]) => <span key={t}><i className={"kg-sw " + lv} />{t}</span>)}
        {source && <span className="kg-src"><i className="kg-dot" />{source}</span>}
      </div>
    </div>
  );
}

export const ago = (iso) => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

export async function getJson(path, { cluster, method = "GET", body } = {}) {
  const url = cluster ? `${path}${path.includes("?") ? "&" : "?"}cluster=${encodeURIComponent(cluster)}` : path;
  const r = await fetch(url, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(cluster ? { "X-Cluster-Context": cluster } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
  return j;
}
