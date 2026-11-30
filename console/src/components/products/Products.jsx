import { useState, useEffect, useCallback } from "react";
import { showToast } from "../../store/toastStore";

// One platform, two products: Agentic Operations (AIOps for hybrid
// infrastructure) and Private AI Factory (AI infrastructure on your GPUs).
// The launcher after login, the header title, and what opens at sign-in. Which products exist comes from /api/products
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

const OpsIcon = () => <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12h4l2.5-6 4 12 2.5-6H21" /></svg>;
const AiIcon = () => <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M10 10h4v4h-4zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" /></svg>;

/** The signed-in person's menu: what opens at sign-in, and sign out. */
function UserMenu({ name, def, onDefault, onLogout }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest?.(".pl-um")) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const opt = (v, label) => (
    <button role="menuitemradio" aria-checked={def === v} className={"pl-um-i" + (def === v ? " on" : "")} onClick={() => { onDefault(v); setOpen(false); }}>
      <span className="pl-um-r" aria-hidden="true" />{label}
    </button>
  );
  return (
    <div className="pl-um">
      <button className="pl-um-btn" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}>{name} <span aria-hidden="true">▾</span></button>
      {open && (
        <div className="pl-um-menu" role="menu">
          <div className="pl-um-h">Open at sign-in</div>
          {opt(null, "This page (all products)")}
          {opt("ops", PRODUCTS.ops.name)}
          {opt("ai", PRODUCTS.ai.name)}
          <div className="pl-um-sep" />
          <button role="menuitem" className="pl-um-i" onClick={onLogout}>Sign out</button>
        </div>
      )}
    </div>
  );
}

/** After login: choose a product. Figures come from the hub's ready summary. */
export function Launcher({ user, products, theme, onToggleTheme, onOpen, onAdmin, onClusters, onLogout }) {
  const [def, setDef] = useState(getDefaultProduct());
  const [sum, setSum] = useState(() => { try { return JSON.parse(sessionStorage.getItem("tcs-launch-sum") || "null"); } catch { return null; } });
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [labels, setLabels] = useState({});
  useEffect(() => { getJson("/api/cluster-labels").then((j) => setLabels(j.labels || {})).catch(() => {}); }, []);
  const lbl = (c) => (c === "local" ? labels.local || "Hub cluster" : labels[c] || c);
  const read = useCallback((fresh = false) => getJson(`/api/products/summary${fresh ? "?refresh=true" : ""}`)
    .then((j) => { setSum(j); try { sessionStorage.setItem("tcs-launch-sum", JSON.stringify(j)); } catch { /* private window */ } }).catch(() => {}), []);
  useEffect(() => {
    read();
    const t = setInterval(read, 30_000), c = setInterval(() => setNow(Date.now()), 5_000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [read]);
  const refresh = async () => { setBusy(true); await read(true); setBusy(false); };
  const ops = sum?.ops || null;
  const ai = sum?.ai || null;
  const plat = sum?.platform || null;
  const age = sum?.at ? Math.max(0, Math.round((now - Date.parse(sum.at)) / 1000)) : null;
  const isAdmin = !user || user.role === "admin" || (user.permissions || []).includes("manage");
  const name = user && user.name !== "anonymous" ? user.display_name || user.name : null;
  const setDefault = (v) => { setDefaultProduct(v); setDef(v); showToast(v ? `${PRODUCTS[v].name} opens at sign-in` : "This page opens at sign-in", "ok"); };
  const Sk = () => <span className="pl-sk" aria-hidden="true" />;

  // One platform status line: what needs a look, or that all is well.
  const down = ops?.rows ? ops.rows.filter((r) => !r.reachable) : [];
  const notReady = ai && !ai.off && ai.total ? ai.total - ai.ready : 0;
  const issues = [
    ...(products.ops && down.length ? [{ text: <><b>{down.length} cluster{down.length === 1 ? "" : "s"} not reachable</b> · {down.slice(0, 3).map((r) => lbl(r.cluster)).join(", ")}{down.length > 3 ? "…" : ""} cannot be read by the hub.</>, go: onClusters }] : []),
    ...(products.ai && notReady ? [{ text: <><b>{notReady} model{notReady === 1 ? "" : "s"} not ready</b> in {PRODUCTS.ai.name}.</>, go: () => onOpen("ai") }] : []),
  ];

  const card = (key, Icon, cat, text, status, tone) => (
    <section className={"pl-card2 " + key} role="link" tabIndex={0} aria-label={`Open ${PRODUCTS[key].name}`}
      onClick={() => onOpen(key)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(key); } }}>
      <div className="pl-c-head"><span className={"pl-icon " + key}><Icon /></span><div><h2>{PRODUCTS[key].name}</h2><small>{PRODUCTS[key].sub} · {key === "ops" ? "for IT operations and SRE" : "for AI platform teams"}</small></div><span className={"pl-cat " + key}>{cat}</span></div>
      <p>{text}</p>
      <div className="pl-status">{status === null ? <Sk /> : <>{tone && <i className={"pl-st " + tone} aria-hidden="true" />}<span>{status}</span></>}<span className="pl-go" aria-hidden="true">Open →</span></div>
    </section>
  );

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
          {name ? <UserMenu name={name} def={def} onDefault={setDefault} onLogout={onLogout} />
            : <UserMenu name="Preferences" def={def} onDefault={setDefault} onLogout={onLogout} />}
        </div>
      </div>

      <main className="pl-main">
        <h1>{name ? `Welcome back, ${name}` : "Welcome"}</h1>
        <div className="pl-subrow">
          <p className="pl-sub">Choose a product to work in.</p>
          {age != null && <span className="pl-fresh"><i aria-hidden="true" />Updated {age < 60 ? `${age} s` : `${Math.round(age / 60)} min`} ago
            <button className="pl-refresh" onClick={refresh} disabled={busy} title="Refresh now" aria-label="Refresh now"><span className={busy ? "spin" : ""}>↻</span></button></span>}
        </div>

        {sum && (issues.length
          ? issues.map((x, n) => <div key={n} className="pl-sys"><i aria-hidden="true" /><span>{x.text}</span><button className="pl-sys-go" onClick={x.go}>View →</button></div>)
          : <div className="pl-sys ok"><i aria-hidden="true" /><span><b>All systems operational</b></span></div>)}

        <div className={"pl-prods" + (products.ops && products.ai ? "" : " one")}>
          {products.ops && card("ops", OpsIcon, "Operations",
            "Agents watch OpenShift, VMs and the cloud, find root causes, raise ServiceNow tickets and propose fixes you approve.",
            ops ? `${ops.clusters} cluster${ops.clusters === 1 ? "" : "s"} · ${down.length ? `${down.length} not reachable` : "all reachable"}` : null,
            ops ? (down.length ? "warn" : "ok") : "")}
          {products.ai && card("ai", AiIcon, "AI infrastructure",
            "Run open models on your own GPUs, with a private router and guardrails, and evidence of what stayed on-prem.",
            !ai ? null : ai.off ? "Switched off · an Admin turns it on in Settings → Private AI"
              : [ai.gpuClusters != null ? `${ai.gpuClusters} GPU cluster${ai.gpuClusters === 1 ? "" : "s"}` : null, ai.total ? (notReady ? `${notReady} model${notReady === 1 ? "" : "s"} not ready` : "all models serving") : "no models connected"].filter(Boolean).join(" · "),
            !ai || ai.off ? "" : notReady || !ai.total ? "warn" : "ok")}
        </div>

        {isAdmin && (<>
          <div className="pl-sec"><h3>Platform</h3><span className="pl-adm">Admins only</span></div>
          <div className="pl-plat small">
            <button className="pl-pl" onClick={onClusters}><span className="pl-pic">⎈</span><span><b>Clusters</b><small>{plat ? `${plat.clusters} connected${down.length ? ` · ${down.length} not reachable` : ""}` : "Hub, spokes and GPU clusters"}</small></span></button>
            <button className="pl-pl" onClick={onAdmin}><span className="pl-pic">⇆</span><span><b>Integrations</b><small>{plat ? `${plat.servicenow ? "ServiceNow connected" : "ServiceNow not set up"} · MCP endpoint in Settings` : "ServiceNow, Teams, Prometheus, MCP"}</small></span></button>
            <button className="pl-pl" onClick={onAdmin}><span className="pl-pic">⚙</span><span><b>Settings &amp; licences</b><small>{plat ? `${plat.products} product${plat.products === 1 ? "" : "s"} licensed` : "Sign-in, products, Private AI"}</small></span></button>
          </div>
        </>)}
      </main>
      <footer className="app-footer">Powered by <strong>TCS</strong> · &copy; {new Date().getFullYear()} Tata Consultancy Services. All rights reserved.</footer>
    </div>
  );
}
