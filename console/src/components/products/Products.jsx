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

/** The product name in a header, after the TCS lockup. */
export function ProductMark({ product }) {
  const p = PRODUCTS[product];
  if (!p) return null;
  return <span className={"ps-mark " + product}><span className="ps-dot" aria-hidden="true" />{p.name}</span>;
}

const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString());

/** After login: choose where to work. */
export function Launcher({ user, products, theme, onToggleTheme, onOpen, onAdmin, onClusters, onLogout }) {
  const [def, setDef] = useState(getDefaultProduct());
  const [ops, setOps] = useState(null);
  const [ai, setAi] = useState(null);
  const [plat, setPlat] = useState(null);
  useEffect(() => {
    let live = true;
    const set = (fn) => (v) => { if (live) fn(v); };
    if (products.ops) {
      Promise.allSettled([getJson("/api/intelligence/incident-sessions"), getJson("/api/intelligence/detected-incidents"), getJson("/api/incidents/stats?days=30")]).then(([s, d, st]) => {
        const sessions = s.value?.sessions || [];
        const awaiting = sessions.filter((x) => x.state === "awaiting_approval");
        set(setOps)({
          awaiting: s.status === "fulfilled" ? awaiting.length : null, top: awaiting[0]?.title || null,
          incidents: d.status === "fulfilled" ? (d.value?.incidents || []).length : null,
          mttr: st.value?.avgMTTR != null ? `${Math.round(st.value.avgMTTR)} min` : null,
        });
      });
    }
    if (products.ai) {
      getJson("/api/command-center").then((d) => {
        if (!d.enabled) return set(setAi)({ off: true });
        const mods = [...(d.act1?.models || []), ...(d.act1?.embed ? [d.act1.embed] : [])];
        const t = d.act1?.traffic || {};
        set(setAi)({
          ready: mods.filter((m) => m.health?.ok).length, total: mods.length,
          gpu: d.scorecard?.gpuAvgUtil, onPrem: t.total ? Math.round(((t.onPrem ?? t.total) / t.total) * 100) : null,
          tokens: d.scorecard?.tokens, saved: d.scorecard?.costAvoided,
        });
      }).catch(() => set(setAi)({ error: true }));
    }
    getJson("/api/agent/status").then((a) => set(setPlat)({ clusters: 1 + (Array.isArray(a.agents) ? a.agents.length : 0) })).catch(() => {});
    return () => { live = false; };
  }, [products.ops, products.ai]);

  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const toggleDef = (p) => { const v = def === p ? null : p; setDefaultProduct(v); setDef(v); showToast(v ? `${PRODUCTS[p].name} opens by default` : "The launcher opens after login", "ok"); };
  const mcpUrl = `${window.location.origin}${products.mcp?.sse || "/sse"}`;
  const name = user && user.name !== "anonymous" ? user.display_name || user.name : null;

  return (
    <div className="pl-page">
      <header className="pl-head">
        <div className="tcs-lock">
          <img className="tcs-lock-logo" src="/brand/tcs-logo-white.png" alt="Tata Consultancy Services" width="1000" height="238" />
          <span className="tcs-lock-rule" aria-hidden="true" />
          <span className="tcs-lock-name">{PLATFORM_NAME}</span>
        </div>
        <div className="pl-head-r">
          {plat && <span className="pl-ws">{plat.clusters} cluster{plat.clusters === 1 ? "" : "s"} connected</span>}
          <button className="pl-ic" onClick={onToggleTheme} title="Toggle theme" dangerouslySetInnerHTML={{ __html: theme === "light" ? "&#x2600;" : "&#x263E;" }} />
          <ProductSwitcher current="launcher" products={products} onSwitch={(p) => (p === "launcher" ? null : onOpen(p))} onAdmin={onAdmin} />
          {name && <><span className="pl-user">{name}</span><button className="pl-out" onClick={onLogout}>Sign out</button></>}
        </div>
      </header>

      <main className="pl-main">
        <h1>{hello}{name ? `, ${name}` : ""}</h1>
        <p className="pl-sub">Choose where to work. You can switch at any time from the grid icon at the top right.</p>

        <div className={"pl-prods" + (products.ops && products.ai ? "" : " one")}>
          {products.ops && (
            <section className="pl-card ops" aria-label={PRODUCTS.ops.name}>
              <div className="pl-top">
                <div className="pl-ph"><span className="pl-logo">AO</span><div><h2>{PRODUCTS.ops.name}</h2><small>{PRODUCTS.ops.sub} · {PRODUCTS.ops.who}</small></div><span className="pl-tag">Operations</span></div>
                <p>Agents watch OpenShift, VMs and the cloud, find root causes, raise ServiceNow tickets and propose fixes you approve. Rehearse changes on Ops Twin, and govern who can access which cluster.</p>
              </div>
              <div className="pl-kpis">
                <div className={ops?.awaiting ? "w" : ""}><b>{fmt(ops?.awaiting)}</b><span>needs your approval</span></div>
                <div><b>{fmt(ops?.incidents)}</b><span>active incidents</span></div>
                <div className="g"><b>{ops?.mttr || "—"}</b><span>mean time to resolve</span></div>
              </div>
              <div className="pl-body">
                {ops?.top ? <div className="pl-att"><b>{ops.awaiting}</b><span><b>{ops.top}</b> · fix ready to approve</span></div>
                  : ops ? <div className="pl-att ok"><b>✓</b><span>Nothing is waiting for you</span></div> : <div className="pl-att idle">Reading the hub…</div>}
                <div className="pl-lbl">Inside</div>
                <div className="pl-mods">{["Dashboard", "AI Chat", "AI Operations", "Audit", "Ops Twin", "User & Access", "VM Migration", "ServiceNow", "Modernisation", "VM Security"].map((m) => <span key={m}>{m}</span>)}</div>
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
                <div className={ai && ai.total && ai.ready === ai.total ? "g" : ""}><b>{ai?.total ? `${ai.ready} / ${ai.total}` : "—"}</b><span>models serving</span></div>
                <div><b>{ai?.gpu != null ? `${Math.round(ai.gpu)}%` : "—"}</b><span>GPU utilisation</span></div>
                <div className="g"><b>{ai?.onPrem != null ? `${ai.onPrem}%` : "—"}</b><span>answers kept on-prem</span></div>
              </div>
              <div className="pl-body">
                {ai?.off ? <div className="pl-att idle">Switched off. An admin turns it on in Administration → Settings → Private AI.</div>
                  : ai?.error ? <div className="pl-att idle">Could not read the Private AI Factory.</div>
                    : ai ? <div className={"pl-att" + (ai.total && ai.ready === ai.total ? " ok" : "")}><b>{ai.total && ai.ready === ai.total ? "✓" : "!"}</b><span><b>{ai.total && ai.ready === ai.total ? "All models healthy" : `${ai.total - ai.ready} model${ai.total - ai.ready === 1 ? "" : "s"} not ready`}</b>{ai.tokens ? ` · ${fmt(ai.tokens)} tokens this session` : ""}{ai.saved ? ` · $${fmt(ai.saved)} cloud cost avoided` : ""}</span></div>
                      : <div className="pl-att idle">Reading the GPU cluster…</div>}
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
          <button className="pl-pl" onClick={onClusters}><span className="pl-pic">⎈</span><span><b>Clusters</b><small>Hub, spokes and GPU clusters; agents and connections</small></span></button>
          <div className="pl-pl"><span className="pl-pic">⇆</span><span><b>Integrations</b><small>ServiceNow, Teams, e-mail, Prometheus, and the <b>MCP endpoint</b> for your own copilots:</small>
            <code className="pl-mcp">{mcpUrl}<button onClick={() => navigator.clipboard?.writeText(mcpUrl).then(() => showToast("MCP endpoint copied", "ok"))} title="Copy">Copy</button></code></span></div>
          <button className="pl-pl" onClick={onAdmin}><span className="pl-pic">⚙</span><span><b>Settings &amp; licences</b><small>Sign-in, products enabled, Private AI, theme and branding</small></span></button>
        </div>
      </main>
      <footer className="app-footer">Powered by <strong>TCS</strong> · &copy; {new Date().getFullYear()} Tata Consultancy Services. All rights reserved.</footer>
    </div>
  );
}

/** One-click jump to the other product, next to the switcher. Shown only when both products are on. */
export function ProductShortcut({ to, products, onSwitch }) {
  if (!products?.ops || !products?.ai || !PRODUCTS[to]) return null;
  return (
    <button className={"ps-short " + to} onClick={() => onSwitch(to)} title={`Go to ${PRODUCTS[to].name} (${PRODUCTS[to].sub})`}>
      <span className="ps-dot" aria-hidden="true" />{PRODUCTS[to].name}<span aria-hidden="true">↗</span>
    </button>
  );
}
