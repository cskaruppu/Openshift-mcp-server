import { useState } from "react";

// AI Chat → under each AI answer: was it backed by data actually read?
// (token @@GROUNDING|json@@ from services/answer-grounding.js)
//   badge: facts verified, model used
//   details: the steps the AI took, each fact and where it was read,
//   statements that were removed / are not supported, data sources.

const when = (t) => { try { const s = Math.max(0, Math.round((Date.now() - Number(t)) / 1000)); return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; } catch { return ""; } };

export default function GroundingCard({ data }) {
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const all = data.checked > 0 && data.verified === data.checked;
  const bad = data.unverified?.length || 0;
  const model = [data.tier === "deep" ? "deep" : null, data.model].filter(Boolean).join(" · ");
  return (
    <div className="gr-card">
      <div className="gr-head">
        <span className={"kg-tag " + (all ? "g" : bad ? "a" : "g")}>{data.checked ? `Grounded · ${data.verified} of ${data.checked} facts verified` : "Grounded · no specific facts to check"}</span>
        {model && <span className="kg-tag v">{model}</span>}
        {bad > 0 && <span className="kg-tag a">{bad} statement{bad === 1 ? "" : "s"} {data.mode === "removed" ? "removed" : "not verified"}</span>}
        {data.readAt && <span className="gr-muted">live data · read {when(data.readAt)}</span>}
        <button className="gr-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "Hide details" : "How this was checked"}</button>
      </div>
      {bad > 0 && data.mode !== "removed" && <div className="gr-warn"><b>Not supported by the data read</b> — don't rely on: {data.unverified.map((u, i) => <q key={i}>{u.replace(/[*`~]/g, "").slice(0, 160)}</q>)}</div>}
      {bad > 0 && data.mode === "removed" && <div className="gr-warn"><b>Removed</b> because no data read supports {bad === 1 ? "it" : "them"}: {data.unverified.map((u, i) => <q key={i}>{u.replace(/[*`~]/g, "").slice(0, 160)}</q>)}</div>}
      {open && (
        <div className="gr-body">
          {data.steps?.length > 0 && <div><div className="gr-lbl">How I worked it out · {data.steps.length} step{data.steps.length === 1 ? "" : "s"}</div>
            <ol className="gr-steps">{data.steps.map((s, i) => <li key={i}><span className="gr-ok">✓</span><code>{s.tool}</code>{s.args && Object.keys(s.args).length > 0 && <span className="gr-muted">{Object.entries(s.args).map(([k, v]) => `${k}=${String(v).slice(0, 40)}`).join(" · ")}</span>}{s.ms != null && <span className="gr-ms">{s.ms} ms</span>}</li>)}</ol></div>}
          {data.facts?.length > 0 && <div><div className="gr-lbl">Facts checked</div>
            <table className="kg-t2"><thead><tr><th>Fact</th><th>Read from</th><th>Status</th></tr></thead><tbody>
              {data.facts.map((f, i) => <tr key={i}><td><code>{f.fact}</code></td><td>{f.source || "not found in any data read"}</td><td><span className={"kg-tag " + (f.ok ? "g" : "a")}>{f.ok ? "verified" : "not verified"}</span></td></tr>)}
            </tbody></table></div>}
          {data.sources?.length > 0 && <div className="gr-muted">Data sources: {data.sources.join(", ")}</div>}
          <div className="gr-muted">Rules: only facts from data read · names and numbers checked after the answer · say when something couldn't be read · live questions are not served from the cache.</div>
        </div>
      )}
    </div>
  );
}

/** Strike through statements the card says are not supported (answer already shown). */
export function strikeUnverified(text, segments) {
  const g = segments.find((s) => s.kind === "token" && s.type === "GROUNDING" && s.data && s.data.mode !== "removed");
  if (!g || !g.data.unverified?.length) return text;
  let out = text;
  for (const u of g.data.unverified) if (u && out.includes(u)) out = out.replace(u, `~~${u}~~ ⚠`);
  return out;
}
