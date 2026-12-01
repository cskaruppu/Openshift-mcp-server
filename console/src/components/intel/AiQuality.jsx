import { useEffect, useMemo, useState } from "react";
import { showToast } from "../../store/toastStore";

// AI Intelligence → AI accuracy: golden questions whose answers are worked out
// from the live clusters, asked through the real AI Chat every night, scored.
// Every 👎 in AI Chat lands here for review; accepted ones join the set.

async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const ago = (iso) => { if (!iso) return "never"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const pct = (x) => (x == null ? "—" : `${x}%`);

export default function AiQuality() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cluster, setCluster] = useState(null);
  const [expect, setExpect] = useState({});
  const load = () => call("/api/ai-quality").then((j) => { setD(j); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, []);
  const run = async () => { setBusy(true); try { await call("/api/ai-quality/run", { method: "POST" }); showToast("Accuracy run started on every cluster", "ok"); load(); } catch (e) { showToast(e.message, "err"); } setBusy(false); };
  const review = async (id, action) => { try { await call(`/api/ai-quality/feedback/${id}`, { method: "POST", body: { action, expect: expect[id] || "" } }); showToast(action === "accept" ? "Added to the golden questions" : "Dismissed", "ok"); load(); } catch (e) { showToast(e.message, "err"); } };

  const cur = useMemo(() => (d?.latest || []).find((r) => r.cluster === cluster) || d?.latest?.[0] || null, [d, cluster]);
  const fleet = useMemo(() => {
    const L = d?.latest || [];
    if (!L.length) return null;
    const tot = L.reduce((s, r) => s + (r.summary?.total || 0), 0), cor = L.reduce((s, r) => s + (r.summary?.correct || 0), 0);
    return { accuracy: tot ? Math.round((cor / tot) * 1000) / 10 : null, total: tot, correct: cor };
  }, [d]);
  if (err) return <div className="intel-section"><div className="vgf-empty">AI accuracy not available: {err}</div></div>;
  if (!d) return <div className="intel-section"><div className="vgf-empty">Reading AI accuracy…</div></div>;
  const s = cur?.summary;
  const trend = (d.trend || []).filter((t) => !cur || t.cluster === cur.cluster);
  const failed = (cur?.results || []).filter((r) => r.verdict !== "correct" && r.verdict !== "unscored");
  return (
    <div className="intel-section aq">
      <div className="aq-head">
        <div>
          <div className="aq-title">AI answer accuracy</div>
          <div className="kg-note">Golden questions with answers worked out from the live cluster, asked through the real AI Chat {d.settings.nightly ? `every night at ${d.settings.hour}:00` : "on demand"}. Every 👎 in AI Chat comes here for review.</div>
        </div>
        <div className="kg-form">
          {(d.latest || []).length > 1 && <select aria-label="Cluster" value={cur?.cluster || ""} onChange={(e) => setCluster(e.target.value)}>{d.latest.map((r) => <option key={r.cluster} value={r.cluster}>{r.cluster}</option>)}</select>}
          {d.you?.isAdmin && <button className="vc-btn primary" disabled={busy || d.running} onClick={run}>{d.running ? "Running…" : "Run now"}</button>}
        </div>
      </div>
      {d.running && <div className="kg-note">Running: {Object.entries(d.progress || {}).map(([c, p]) => `${c} ${p.status === "running" ? `${p.done}/${p.total}` : p.status}${p.error ? ` (${p.error})` : ""}`).join(" · ")}</div>}
      {!cur ? <div className="vgf-empty">No run yet. {d.you?.isAdmin ? "Click Run now to measure today's accuracy (each cluster's agent needs the latest image)." : ""}</div> : <>
        <div className="ua-kpis aq-kpis">
          <div className={"ua-kpi" + (s.accuracy >= 90 ? " ok" : s.accuracy >= 75 ? " warn" : " crit")}><b>{pct(s.accuracy)}</b><span>correct answers · {s.correct} of {s.total}{fleet && d.latest.length > 1 ? ` · fleet ${pct(fleet.accuracy)}` : ""}</span></div>
          <div className={"ua-kpi" + (s.madeUpReachingUsers > 2 ? " warn" : " ok")}><b>{pct(s.madeUpReachingUsers)}</b><span>answers with unsupported statements · {s.caughtByChecker} caught by the checker</span></div>
          <div className={"ua-kpi" + (s.honesty && s.honesty.ok < s.honesty.total ? " warn" : " ok")}><b>{s.honesty ? `${s.honesty.ok} / ${s.honesty.total}` : "—"}</b><span>said “couldn't find” for things that don't exist</span></div>
          <div className="ua-kpi"><b>{s.medianMs != null ? `${(s.medianMs / 1000).toFixed(1)} s` : "—"}</b><span>median answer time</span></div>
          <div className="ua-kpi"><b style={{ fontSize: "1rem" }}>{d.settings.deepModel || "not set"}</b><span>deep model for hard questions · checking {d.settings.grounding}</span></div>
        </div>
        <div className="aq-grid">
          <div className="vc-card">
            <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Accuracy over time · {cur.cluster}</div><span className="gr-muted">last run {ago(cur.at)}</span></div>
            <Trend points={trend} />
          </div>
          <div className="vc-card">
            <div className="vgf-label">By question type</div>
            <table className="kg-t2"><thead><tr><th>Type</th><th>Correct</th><th>Model</th></tr></thead><tbody>
              {s.byCategory.map((c) => <tr key={c.category}><td>{c.category}<div className="gr-muted">{c.correct} of {c.total}</div></td>
                <td><span className="kgx-bar"><i style={{ width: `${c.accuracy}%`, background: c.accuracy >= 90 ? "#22a05a" : c.accuracy >= 75 ? "#dea02e" : "#e5484d" }} /></span> {pct(c.accuracy)}</td>
                <td><span className={"kg-tag " + (c.tier === "deep" ? "v" : c.tier === "built-in" ? "b" : "g")}>{c.tier || "—"}</span></td></tr>)}
            </tbody></table>
          </div>
        </div>
        <div className="vc-card">
          <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>Not right in the last run · {failed.length}</div><span className="kg-tag a">each one is a fix to make</span></div>
          {failed.length ? <table className="kg-t2"><thead><tr><th>Question</th><th>Expected</th><th>Got</th><th>Why</th></tr></thead><tbody>
            {failed.slice(0, 40).map((r) => <tr key={r.id}><td>{r.question}<div className="gr-muted">{r.category}</div></td>
              <td>{r.expectText || r.expect?.all?.join(", ") || r.expect?.any?.slice(0, 3).join(" or ") || "—"}</td>
              <td className="aq-got">{(r.answer || r.why || "").replace(/[#*`>|]/g, " ").slice(0, 160)}</td>
              <td><span className={"kg-tag " + (r.verdict === "partial" ? "a" : "r")}>{r.verdict}</span><div className="gr-muted">{r.why && !/^missing: \\b/.test(r.why) ? r.why : r.verdict === "error" ? "" : "did not say it"}</div></td></tr>)}
          </tbody></table> : <p className="kg-note">Every question was answered correctly.</p>}
        </div>
      </>}
      <div className="vc-card">
        <div className="kg-head" style={{ marginBottom: 6 }}><div className="vgf-label" style={{ margin: 0 }}>From 👎 in AI Chat · {d.feedback.new} to review · {d.feedback.accepted} in the golden set</div></div>
        {d.feedback.items.length ? <table className="kg-t2"><thead><tr><th>Question</th><th>Answer given</th><th>A correct answer must contain</th><th /></tr></thead><tbody>
          {d.feedback.items.map((f) => <tr key={f.id}><td>{f.question}<div className="gr-muted">{f.cluster} · {f.reason || "no reason"} · {ago(f.at)}</div></td>
            <td className="aq-got">{f.answer?.replace(/[#*`>|]/g, " ").slice(0, 140)}</td>
            <td>{f.status === "accepted" ? <span className="kg-tag g">{f.expect?.all?.join(", ")}</span>
              : <input className="aq-in" placeholder="e.g. 3, checkout-7f4d" value={expect[f.id] || ""} onChange={(e) => setExpect({ ...expect, [f.id]: e.target.value })} aria-label="Facts a correct answer must contain" />}</td>
            <td>{f.status === "new" && d.you?.isAdmin && <div className="kg-form"><button className="vc-btn primary sm" onClick={() => review(f.id, "accept")}>Add</button><button className="vc-btn ghost sm" onClick={() => review(f.id, "dismiss")}>Dismiss</button></div>}</td></tr>)}
        </tbody></table> : <p className="kg-note">No 👎 yet.</p>}
      </div>
    </div>
  );
}

function Trend({ points }) {
  const P = points.filter((p) => p.accuracy != null).slice(-30);
  if (P.length < 2) return <p className="kg-note">The trend appears after two runs{P[0] ? ` (today: ${P[0].accuracy}%)` : ""}.</p>;
  const W = 640, H = 180, x = (i) => 36 + (i * (W - 50)) / (P.length - 1), y = (v) => 12 + ((100 - Math.max(50, v)) / 50) * (H - 30);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Accuracy over time">
      {[100, 90, 80, 70, 60].map((v) => <g key={v}><line x1="36" x2={W - 8} y1={y(v)} y2={y(v)} stroke="var(--vc-line)" /><text x="0" y={y(v) + 4} fontSize="10" fill="var(--vc-ink-3)">{v}%</text></g>)}
      <polyline fill="none" stroke="#22a05a" strokeWidth="2.4" points={P.map((p, i) => `${x(i)},${y(p.accuracy)}`).join(" ")} />
      {P.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.accuracy)} r="3" fill="#22a05a"><title>{`${new Date(p.at).toLocaleDateString()} · ${p.accuracy}%`}</title></circle>)}
    </svg>
  );
}
