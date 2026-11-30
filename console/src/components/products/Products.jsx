import { useState, useEffect, useRef } from "react";
import { showToast } from "../../store/toastStore";

// One platform, two products: Agentic Operations (AIOps for hybrid
// infrastructure) and Private AI Factory (AI infrastructure on your GPUs).
// The launcher after login, the product switcher in every header, and the
// remembered default. Which products exist comes from /api/products
// (licence flags on the server).

export const PRODUCTS = {
  ops: { key: "ops", name: "Agentic Operations", short: "AO", sub: "AIOps for hybrid infrastructure", who: "for IT operations and SRE" },
  ai: { key: "ai", name: "Private AI Factory", short: "AI", sub: "AI infrastructure on your own GPUs", who: "for the AI platform team" },
};
export const PLATFORM_NAME = "TCS Agentic AI for Hybrid Infrastructure";

const KEY = "tcs-default-product";
export function getDefaultProduct() { try { const v = localStorage.getItem(KEY); return v === "ops" || v === "ai" ? v : null; } catch { return null; } }
export function setDefaultProduct(p) { try { if (p) localStorage.setItem(KEY, p); else localStorage.removeItem(KEY); } catch { /* private window */ } }

const getJson = async (path) => { const r = await fetch(path, { credentials: "same-origin", headers: { Accept: "application/json" } }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

/** Which products this installation has. Defaults to both while loading or if the server is older. */
export function useProducts(enabled = true) {
  const [p, setP] = useState({ ops: true, ai: true, aiOn: null, mcp: null, loaded: false });
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    getJson("/api/products").then((j) => { if (live) setP({ ops: j.ops !== false, ai: j.ai !== false, aiOn: j.aiOn ?? null, mcp: j.mcp || null, loaded: true }); })
      .catch(() => { if (live) setP((x) => ({ ...x, loaded: true })); });
    return () => { live = false; };
  }, [enabled]);
  return p;
}

const GridIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{[0, 6, 12].flatMap((y) => [0, 6, 12].map((x) => <rect key={`${x}${y}`} x={x + 1} y={y + 1} width="3" height="3" rx="0.8" fill="currentColor" />))}</svg>
);

/** The grid button and its menu: the products, Administration, and the launcher. */
export function ProductSwitcher({ current, products, onSwitch, onAdmin, tone = "dark" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = (key, label, sub, icon, cls, onClick) => (
    <button key={key} role="menuitem" className={"ps-item" + (current === key ? " on" : "")} onClick={() => { setOpen(false); onClick(); }}>
      <span className={"ps-ic " + cls}>{icon}</span>
      <span className="ps-tx"><b>{label}</b><small>{sub}</small></span>
      {current === key && <span className="ps-ck" aria-label="current">✓</span>}
    </button>
  );
  return (
    <div className={"ps " + tone} ref={ref}>
      <button className="ps-btn" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} title="Switch product">
        <GridIcon />
      </button>
      {open && (
        <div className="ps-menu" role="menu">
          {products.ops && item("ops", PRODUCTS.ops.name, PRODUCTS.ops.sub, "AO", "ops", () => onSwitch("ops"))}
          {products.ai && item("ai", PRODUCTS.ai.name, PRODUCTS.ai.sub, "AI", "ai", () => onSwitch("ai"))}
          <div className="ps-sep" />
          {onAdmin && item("admin", "Administration", "Clusters · integrations · MCP · licences", "⚙", "adm", onAdmin)}
          {item("launcher", "All products", "Back to the launcher", "⌂", "adm", () => onSwitch("launcher"))}
        </div>
      )}
    </div>
  );
}

/** The header title: always the platform name, with the product as a small second line. */
export function LockName({ product = null }) {
  const p = PRODUCTS[product];
  return (
    <span className="pl-nm">
      <span className="tcs-lock-name">{PLATFORM_NAME}</span>
      {p && <span className={"pl-line " + product}><i aria-hidden="true" />{p.name}</span>}
    </span>
  );
}

const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString());

/** After login: choose where to work. Figures come from the hub's ready summary. */
export function Launcher({ user, products, theme, onToggleTheme, onOpen, onAdmin, onClusters, onLogout }) {
  const [def, setDef] = useState(getDefaultProduct());
  const [sum, setSum] = useState(() => { try { return JSON.parse(sessionStorage.getItem("tcs-launch-sum") || "null"); } catch { return null; } });
  const [now, setNow] = useState(Date.now());
  const [labels, setLabels] = useState({});
  useEffect(() => { getJson("/api/cluster-labels").then((j) => setLabels(j.labels || {})).catch(() => {}); }, []);
  const lbl = (c) => (c === "local" ? labels.local || "Hub cluster" : labels[c] || c);
  useEffect(() => {
    let live = true;
    const read = () => getJson("/api/products/summary").then((j) => { if (!live) return; setSum(j); try { sessionStorage.setItem("tcs-launch-sum", JSON.stringify(j)); } catch { /* private window */ } }).catch(() => {});
    read();
    const t = setInterval(read, 30_000), c = setInterval(() => setNow(Date.now()), 5_000);
    return () => { live = false; clearInterval(t); clearInterval(c); };
  }, []);
  const ops = sum?.ops ? { ...sum.ops, mttr: sum.ops.mttrMin != null ? `${sum.ops.mttrMin} min` : null } : null;
  const ai = sum?.ai || null;
  const plat = sum?.platform || null;
  const age = sum?.at ? Math.max(0, Math.round((now - Date.parse(sum.at)) / 1000)) : null;

  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const toggleDef = (p) => { const v = def === p ? null : p; setDefaultProduct(v); setDef(v); showToast(v ? `${PRODUCTS[p].name} opens by default` : "The launcher opens after login", "ok"); };
  const mcpUrl = `${window.location.origin}${products.mcp?.sse || "/sse"}`;
  const name = user && user.name !== "anonymous" ? user.display_name || user.name : null;
  const Sk = () => <span className="pl-sk" aria-hidden="true" />;

  return (
    <div className="cluster-picker pl-page">
      <div className="cp-header">
        <div className="cp-brand tcs-lock">
          <img className="tcs-lock-logo" src="/brand/tcs-logo-white.png" alt="Tata Consultancy Services" width="1000" height="238" />
          <span className="tcs-lock-rule" aria-hidden="true" />
          <LockName />
        </div>
        <div className="cp-user">
          <div className="cp-header-actions">
            <button className="cp-icon-btn" onClick={onToggleTheme} title="Toggle theme"><span dangerouslySetInnerHTML={{ __html: theme === "light" ? "&#x2600;" : "&#x263E;" }} /></button>
            <ProductSwitcher current="launcher" products={products} onSwitch={(p) => (p === "launcher" ? null : onOpen(p))} onAdmin={onAdmin} />
          </div>
          {name && <><span className="cp-user-label">{name}</span><button className="cp-logout-btn" onClick={onLogout}>Sign Out</button></>}
        </div>
      </div>

      <main className="pl-main">
        <h1>{hello}{name ? `, ${name}` : ""}</h1>
        <div className="pl-subrow">
          <p className="pl-sub">Choose where to work. Switch any time from the grid icon at the top right.</p>
          {age != null && <span className="pl-fresh"><i aria-hidden="true" />Updated {age < 60 ? `${age} s` : `${Math.round(age / 60)} min`} ago</span>}
        </div>

        <div className={"pl-prods" + (products.ops && products.ai ? "" : " one")}>
          {products.ops && (
            <section className="pl-card ops" aria-label={PRODUCTS.ops.name}>
              <div className="pl-top">
                <div className="pl-ph"><span className="pl-logo">AO</span><div><h2>{PRODUCTS.ops.name}</h2><small>{PRODUCTS.ops.sub} · {PRODUCTS.ops.who}</small></div><span className="pl-tag">Operations</span></div>
                <p>Agents watch OpenShift, VMs and the cloud, find root causes, raise ServiceNow tickets and propose fixes you approve. Rehearse changes on Ops Twin, and govern who can access which cluster.</p>
              </div>
              <div className="pl-kpis">
                <div className={ops?.awaiting ? "w" : ""}>{ops ? <b>{fmt(ops.awaiting)}</b> : <Sk />}<span>need{ops?.awaiting === 1 ? "s" : ""} your approval · all clusters</span></div>
                <div>{ops ? <b>{fmt(ops.incidents)}</b> : <Sk />}<span>active incidents · all clusters</span></div>
                <div className={ops && ops.healthy === ops.clusters ? "g" : ops ? "w" : ""}>{ops ? <b>{ops.healthy} / {ops.clusters}</b> : <Sk />}<span>clusters reachable</span></div>
              </div>
              <div className="pl-body">
                {ops?.top ? <div className="pl-att"><b>{ops.awaiting}</b><span><b>{ops.top.title || ops.top}</b>{ops.top.cluster ? ` on ${lbl(ops.top.cluster)}` : ""} · fix ready to approve</span></div>
                  : ops ? <div className="pl-att ok"><b>✓</b><span>Nothing is waiting for you</span></div> : <div className="pl-att idle"><Sk /></div>}
                {ops?.rows?.length > 0 && (
                  <table className="pl-fleet" aria-label="Clusters">
                    <thead><tr><th>Cluster</th><th>Incidents</th><th>Approvals</th></tr></thead>
                    <tbody>{ops.rows.slice(0, 4).map((r) => (
                      <tr key={r.cluster}><td><i className={"pl-st " + (r.reachable ? "ok" : "bad")} aria-label={r.reachable ? "reachable" : "not reachable"} />{lbl(r.cluster)}</td>
                        <td>{r.incidents ?? <span className="pl-na" title="No live data from this cluster">—</span>}</td><td className={r.awaiting ? "w" : ""}>{r.awaiting ?? <span className="pl-na">—</span>}</td></tr>
                    ))}</tbody>
                  </table>
                )}
                {ops?.rows?.length > 4 && <span className="pl-more">and {ops.rows.length - 4} more cluster{ops.rows.length - 4 === 1 ? "" : "s"}</span>}
                <div className="pl-line2">{ops?.mttr ? <>Mean time to resolve <b>{ops.mttr}</b> · last 30 days, all clusters</> : null}</div>
                <div className="pl-lbl">Inside</div>
                <div className="pl-mods">{["Dashboard", "AI Chat", "AI Operations", "Audit", "Ops Twin", "User & Access", "VM Migration", "ServiceNow"].map((m) => <span key={m}>{m}</span>)}</div>
                <div className="pl-foot">
                  <button className="pl-open" onClick={() => onOpen("ops")}>Open {PRODUCTS.ops.name} →</button>
                  <label className="pl-def"><input type="checkbox" checked={def === "ops"} onChange={() => toggleDef("ops")} /> Open this by default</label>
                </div>
              </div>
            </section>
          )}
          {products.ai && (
            <section className="pl-card ai" aria-label={PRODUCTS.ai.name}>
              <div className="pl-top">
                <div className="pl-ph"><span className="pl-logo">AI</span><div><h2>{PRODUCTS.ai.name}</h2><small>{PRODUCTS.ai.sub} · {PRODUCTS.ai.who}</small></div><span className="pl-tag">AI infrastructure</span></div>
                <p>Run open models on your own GPUs: model catalogue and deployment, GPU sharing, a private router with guardrails, and usage, cost and evidence of what stayed on-prem.</p>
              </div>
              <div className="pl-kpis">
                <div className={ai && ai.total && ai.ready === ai.total ? "g" : ""}>{ai ? <b>{ai.total ? `${ai.ready} / ${ai.total}` : "—"}</b> : <Sk />}<span>models serving · all GPU clusters</span></div>
                <div>{ai ? <b>{ai.memUsedPct != null ? `${ai.memUsedPct}%` : ai.gpu != null ? `${Math.round(ai.gpu)}%` : "—"}</b> : <Sk />}<span>{ai?.memUsedPct != null ? `GPU memory in use${ai.cards ? ` · ${ai.cards} GPUs` : ""}` : "GPU utilisation"}</span></div>
                <div className="g">{ai ? <b>{ai.onPrem != null ? `${ai.onPrem}%` : "—"}</b> : <Sk />}<span>answers kept on-prem</span></div>
              </div>
              <div className="pl-body">
                {ai?.off ? <div className="pl-att idle">Switched off. An admin turns it on in Administration → Settings → Private AI.</div>
                  : ai?.error ? <div className="pl-att idle">Could not read the Private AI Factory.</div>
                    : ai ? <div className={"pl-att" + (ai.total && ai.ready === ai.total ? " ok" : "")}><b>{ai.total && ai.ready === ai.total ? "✓" : "!"}</b><span><b>{ai.total && ai.ready === ai.total ? "All models healthy" : `${ai.total - ai.ready} model${ai.total - ai.ready === 1 ? "" : "s"} not ready`}</b>{ai.tokens ? ` · ${fmt(ai.tokens)} tokens this session` : ""}{ai.saved ? ` · $${fmt(ai.saved)} cloud cost avoided` : ""}</span></div>
                      : <div className="pl-att idle"><Sk /></div>}
                {ai?.rows?.length > 0 && (
                  <table className="pl-fleet" aria-label="GPU clusters">
                    <thead><tr><th>GPU cluster</th><th>GPUs</th><th>Models</th><th>Utilisation</th></tr></thead>
                    <tbody>{ai.rows.slice(0, 4).map((r) => (
                      <tr key={r.cluster}><td><i className={"pl-st " + (r.total && r.ready === r.total ? "ok" : r.ready ? "warn" : "bad")} />{r.label || lbl(r.cluster)}{r.preferred ? <span className="pl-pref">primary</span> : null}</td>
                        <td>{r.cards ? `${r.cards}${r.gpuModel ? ` × ${r.gpuModel}` : ""}` : "—"}</td><td>{r.total ? `${r.ready} / ${r.total}` : "—"}</td><td>{r.util != null ? `${r.util}%` : "—"}</td></tr>
                    ))}</tbody>
                  </table>
                )}
                <div className="pl-lbl">Inside</div>
                <div className="pl-mods">{["Overview", "Models", "GPU infrastructure", "Usage & cost", "AI governance", "Demo centre"].map((m) => <span key={m}>{m}</span>)}</div>
                <div className="pl-foot">
                  <button className="pl-open" onClick={() => onOpen("ai")}>Open {PRODUCTS.ai.name} →</button>
                  <label className="pl-def"><input type="checkbox" checked={def === "ai"} onChange={() => toggleDef("ai")} /> Open this by default</label>
                </div>
              </div>
            </section>
          )}
        </div>

        {products.ops && products.ai && (
          <div className="pl-together">
            <div><b>{PRODUCTS.ai.name}</b> serves the models behind a private router with guardrails.</div>
            <div className="pl-arrow"><span aria-hidden="true">⇄</span>work together</div>
            <div><b>{PRODUCTS.ops.name}</b> uses those models for its agents (or Azure OpenAI), and keeps the GPU clusters running like any other: incidents, upgrades, access.</div>
          </div>
        )}

        <div className="pl-sec"><h3>Platform</h3><span>shared by both products</span></div>
        <div className="pl-plat">
          <button className="pl-pl" onClick={onClusters}><span className="pl-pic">⎈</span><span><b>Clusters</b><small>Hub, spokes and GPU clusters; agents and connections</small>{plat && <span className="pl-chips"><em>{plat.clusters} connected</em></span>}</span></button>
          <div className="pl-pl"><span className="pl-pic">⇆</span><span><b>Integrations</b><small>ServiceNow, Teams, e-mail, Prometheus, and the <b>MCP endpoint</b> for your own copilots:</small>{plat && <span className="pl-chips"><em className={plat.servicenow ? "" : "off"}>{plat.servicenow ? "ServiceNow connected" : "ServiceNow not set up"}</em></span>}
            <code className="pl-mcp">{mcpUrl}<button onClick={() => navigator.clipboard?.writeText(mcpUrl).then(() => showToast("MCP endpoint copied", "ok"))} title="Copy">Copy</button></code></span></div>
          <button className="pl-pl" onClick={onAdmin}><span className="pl-pic">⚙</span><span><b>Settings &amp; licences</b><small>Sign-in, products enabled, Private AI, theme and branding</small>{plat && <span className="pl-chips"><em>{plat.products} product{plat.products === 1 ? "" : "s"} licensed</em></span>}</span></button>
        </div>
      </main>
      <footer className="app-footer">Powered by <strong>TCS</strong> · &copy; {new Date().getFullYear()} Tata Consultancy Services. All rights reserved.</footer>
    </div>
  );
}

