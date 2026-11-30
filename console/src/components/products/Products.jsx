import { useState, useEffect } from "react";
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
          </div>
          {name && <><span className="cp-user-label">{name}</span><button className="cp-logout-btn" onClick={onLogout}>Sign Out</button></>}
        </div>
      </div>

      <main className="pl-main">
        <h1>{hello}{name ? `, ${name}` : ""}</h1>
        <div className="pl-subrow">
          <p className="pl-sub">Choose where to work. The back arrow in each product brings you here.</p>
          {age != null && <span className="pl-fresh"><i aria-hidden="true" />Updated {age < 60 ? `${age} s` : `${Math.round(age / 60)} min`} ago</span>}
        </div>

        <div className={"pl-prods" + (products.ops && products.ai ? "" : " one")}>
          {products.ops && (() => {
            const down = ops ? ops.clusters - ops.healthy : 0;
            const tone = !ops ? "" : down ? "warn" : ops.awaiting ? "info" : "ok";
            return (
              <section className="pl-card2 ops" aria-label={PRODUCTS.ops.name}>
                <div className="pl-c-head"><span className="pl-logo">AO</span><div><h2>{PRODUCTS.ops.name}</h2><small>{PRODUCTS.ops.sub}</small></div></div>
                <p>Agents watch OpenShift, VMs and the cloud, find root causes, raise ServiceNow tickets and propose fixes you approve.</p>
                <div className="pl-status">{ops ? <><i className={"pl-st " + tone} aria-hidden="true" /><span>
                  {[`${ops.clusters} cluster${ops.clusters === 1 ? "" : "s"}${down ? ` · ${down} not reachable` : ""}`, ops.incidents != null ? `${ops.incidents} active incident${ops.incidents === 1 ? "" : "s"}` : null, ops.awaiting ? `${ops.awaiting} awaiting approval` : null].filter(Boolean).join(" · ")}
                </span></> : <Sk />}</div>
                <div className="pl-c-foot">
                  <button className="pl-open" onClick={() => onOpen("ops")}>Open</button>
                  <label className="pl-def"><input type="checkbox" checked={def === "ops"} onChange={() => toggleDef("ops")} /> Open by default</label>
                </div>
              </section>
            );
          })()}
          {products.ai && (() => {
            const all = ai && ai.total && ai.ready === ai.total;
            const tone = !ai || ai.off || ai.error ? "" : all ? "ok" : "warn";
            return (
              <section className="pl-card2 ai" aria-label={PRODUCTS.ai.name}>
                <div className="pl-c-head"><span className="pl-logo">AI</span><div><h2>{PRODUCTS.ai.name}</h2><small>{PRODUCTS.ai.sub}</small></div></div>
                <p>Run open models on your own GPUs, with a private router and guardrails, and evidence of what stayed on-prem.</p>
                <div className="pl-status">{!ai ? <Sk /> : ai.off ? <span>Switched off · turn it on in Settings → Private AI</span> : <><i className={"pl-st " + tone} aria-hidden="true" /><span>
                  {[ai.gpuClusters != null ? `${ai.gpuClusters} GPU cluster${ai.gpuClusters === 1 ? "" : "s"}` : null, ai.total ? `${ai.ready} of ${ai.total} models serving` : null, ai.onPrem != null ? `${ai.onPrem}% answered on-prem` : null].filter(Boolean).join(" · ")}
                </span></>}</div>
                <div className="pl-c-foot">
                  <button className="pl-open" onClick={() => onOpen("ai")}>Open</button>
                  <label className="pl-def"><input type="checkbox" checked={def === "ai"} onChange={() => toggleDef("ai")} /> Open by default</label>
                </div>
              </section>
            );
          })()}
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

