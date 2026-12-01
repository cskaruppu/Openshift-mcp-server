import { ColumnGraph, PathsGraph, GraphCard } from "./GraphView";

// AI Chat → a knowledge graph answer drawn as a graph (token @@KG_GRAPH|json@@).
// Same drawings as the screens: columns (blast radius, AI-BOM) or paths
// (access paths, attack paths), with a Table view of the same facts.

export default function ChatGraphCard({ data }) {
  if (!data) return null;
  const table = data.view === "columns"
    ? <table className="kg-t2"><thead><tr>{data.columns.map((c) => <th key={c.title}>{c.title}</th>)}</tr></thead><tbody>
        {Array.from({ length: Math.max(...data.columns.map((c) => c.items.length)) }).map((_, i) => <tr key={i}>{data.columns.map((c) => <td key={c.title}>{c.items[i] ? `${c.items[i].name}${c.items[i].sub ? ` · ${c.items[i].sub}` : ""}` : ""}</td>)}</tr>)}
      </tbody></table>
    : <table className="kg-t2"><thead><tr><th>Path</th><th>Steps</th></tr></thead><tbody>
        {(data.paths || []).map((p, i) => <tr key={i}><td>{p.label}</td><td>{p.steps.map((s) => s.name).join(" → ")}</td></tr>)}
      </tbody></table>;
  return (
    <div className="kg-chatcard">
      <GraphCard title={data.title} legend={data.legend || []} source="Fleet knowledge graph" table={table}>
        {data.view === "columns"
          ? <ColumnGraph columns={data.columns} links={data.links || []} ariaLabel={data.title} />
          : <PathsGraph paths={data.paths || []} sharedEnd={data.sharedEnd !== false} labels={(p) => p.label} ariaLabel={data.title} />}
      </GraphCard>
    </div>
  );
}
