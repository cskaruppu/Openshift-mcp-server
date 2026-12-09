import { useMemo } from "react";
import { useClusterQuery, REFRESH } from "../../hooks/useClusterQuery";
import { useActiveCluster } from "../../store/clusterStore";
import { useChatStore } from "../../store/chatStore";
import { useViewStore } from "../../store/viewStore";
import { WidgetCard } from "../WidgetCard";

/* GPU utilization → color. Restrained, threshold-only palette:
   idle (blue, wasteful) · light (slate) · busy (green) · saturated (amber/red). */
function utilColor(pct) {
  if (pct == null) return "var(--border)";
  if (pct >= 90) return "#ef4444";
  if (pct >= 70) return "#22c55e";
  if (pct >= 30) return "#3b82f6";
  if (pct >= 5) return "#64748b";
  return "#1e293b"; // effectively idle
}
function tempColor(t) {
  if (t == null) return "var(--text2)";
  if (t >= 87) return "#ef4444";
  if (t >= 80) return "#f59e0b";
  return "#22c55e";
}
const HEALTH_TONE = { healthy: "#22c55e", warning: "#f59e0b", critical: "#ef4444" };

/* One tile shape for every metric. The slots are FIXED HEIGHT — a tile with no
   meter and no sparkline still occupies the same vertical rhythm as one with
   both, so every value, label and caption sits on a shared baseline. Ragged
   tile heights are what made the row look improvised. */
const VIZ_H = 34;   // meter (6) + gap (6) + sparkline (22)

function Stat({ label, value, sub, tone, viz, valueSize = 22 }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
      {/* Proportional figures, not tabular — tabular gives every digit the width
          of a zero, which reads loose at display sizes. Tabular is for columns. */}
      <div style={{ fontSize: valueSize, fontWeight: 800, lineHeight: 1.1, color: tone || "var(--text)",
        height: 26, display: "flex", alignItems: "center", whiteSpace: "nowrap" }}>{value}</div>
      <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text2)", textTransform: "uppercase",
        letterSpacing: ".05em", marginTop: 2, height: 14, whiteSpace: "nowrap",
        overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
      <div style={{ height: VIZ_H, marginTop: 7, display: "flex", flexDirection: "column",
        gap: 6, justifyContent: "flex-start" }}>{viz}</div>
      <div style={{ fontSize: 10.5, color: "var(--text2)", marginTop: 4, lineHeight: 1.35,
        minHeight: 28 }}>{sub}</div>
    </div>
  );
}

/* A meter is for ONE ratio against a real limit. The fill carries severity; the
   unfilled track is a lighter step of the same colour, so the state reads across
   the whole bar rather than only where the fill stops. */
function Meter({ pct, tone, width = 96 }) {
  if (pct == null) return null;
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div style={{ width, height: 6, borderRadius: 999, overflow: "hidden",
      background: `color-mix(in srgb, ${tone} 16%, transparent)` }}>
      <div style={{ width: `${p}%`, height: "100%", background: tone,
        borderRadius: 999, transition: "width .35s ease-out" }} />
    </div>
  );
}

/* A sparkline is a trend, not a chart: no axes, no grid, no labels. 2px line,
   a whisper of fill for shape, and the endpoint marked so "where are we now"
   is unambiguous. Hover gives the numbers rather than cluttering the mark. */
function Sparkline({ points, tone, width = 96, height = 22, unit = "" }) {
  if (!points || points.length < 3) return null;
  const ys = points.map((p) => p[1]);
  const min = Math.min(...ys), max = Math.max(...ys);
  const span = max - min || 1;
  // 1px inset top and bottom so the stroke is never clipped.
  const y = (v) => height - 1 - ((v - min) / span) * (height - 2);
  const x = (i) => (i / (points.length - 1)) * width;
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const area = `${d}L${width},${height}L0,${height}Z`;
  const last = points[points.length - 1][1];
  const first = points[0][1];
  const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
  const spanHrs = Math.round((points[points.length - 1][0] - points[0][0]) / 3600);

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img"
      aria-label={`Trend over the last ${spanHrs} hours: from ${fmt(first)}${unit} to ${fmt(last)}${unit}, range ${fmt(min)}–${fmt(max)}${unit}`}
      style={{ display: "block", overflow: "visible" }}>
      <title>{`last ${spanHrs}h · now ${fmt(last)}${unit} · min ${fmt(min)}${unit} · max ${fmt(max)}${unit}`}</title>
      <path d={area} fill={`color-mix(in srgb, ${tone} 12%, transparent)`} stroke="none" />
      <path d={d} fill="none" stroke={tone} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={width} cy={y(last)} r="2.5" fill={tone} />
    </svg>
  );
}

/* The change across the window, in words. A sparkline shows shape; the reader
   still wants to know which way it went. */
function Delta({ points, unit = "" }) {
  if (!points || points.length < 3) return null;
  const a = points[0][1], b = points[points.length - 1][1];
  const d = b - a;
  if (!Number.isFinite(d) || Math.abs(d) < 0.5) {
    return <span style={{ fontSize: 10.5, color: "var(--text2)" }}>steady</span>;
  }
  const up = d > 0;
  const v = Math.abs(d) >= 100 ? Math.round(Math.abs(d)) : Math.round(Math.abs(d) * 10) / 10;
  return (
    <span style={{ fontSize: 10.5, color: "var(--text2)" }}>
      {up ? "▲" : "▼"} {v}{unit}
    </span>
  );
}

/* Four GPUs is not a ratio worth a meter — it is four things. Discrete pips read
   the count at a glance and stay honest at small n. */
function Pips({ total, filled, tone = "#22c55e", max = 16 }) {
  if (!total || total > max) return null;
  return (
    <div style={{ display: "flex", gap: 3 }}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} style={{
          width: 10, height: 6, borderRadius: 2,
          background: i < filled ? tone : "color-mix(in srgb, var(--text2) 22%, transparent)",
        }} />
      ))}
    </div>
  );
}

/* Status never rides on colour alone — icon and label travel together. Rendered
   through the same Stat shell so it sits in the row instead of beside it. */
const HEALTH_META = {
  healthy:  { tone: "#22c55e", icon: "✓", label: "OK" },
  warning:  { tone: "#f59e0b", icon: "!", label: "Warn" },
  critical: { tone: "#ef4444", icon: "✕", label: "Critical" },
  unknown:  { tone: "var(--text2)", icon: "?", label: "Unknown" },
};

function HealthValue({ health }) {
  const m = HEALTH_META[health] || HEALTH_META.unknown;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 7, color: m.tone }}>
      <span aria-hidden="true" style={{
        width: 20, height: 20, borderRadius: 999, fontSize: 12, fontWeight: 700,
        display: "grid", placeItems: "center", flexShrink: 0,
        background: `color-mix(in srgb, ${m.tone} 18%, transparent)`,
      }}>{m.icon}</span>
      {m.label}
    </span>
  );
}

/**
 * Allocated but idle: pods holding GPUs that are under 10% busy now — the main
 * GPU waste — with what that costs per month at the configured GPU rate.
 */
function IdleGpus({ inv, gpus }) {
  const { data: rates } = useClusterQuery("/api/dashboard/x/cost-rates", { refetchInterval: 600_000, staleTime: 600_000 });
  const byUuid = new Map(gpus.filter((g) => g.uuid).map((g) => [g.uuid, g]));
  const idle = (inv.consumers || []).map((c) => {
    const u = (c.cards || []).map((x) => byUuid.get(x)?.utilPct).filter((v) => v != null);
    return { ...c, util: u.length ? Math.round(u.reduce((a, b) => a + b, 0) / u.length) : null, n: c.cards?.length || c.gpus || 1 };
  }).filter((c) => c.util != null && c.util < 10);
  if (!idle.length) return null;
  const n = idle.reduce((a, c) => a + c.n, 0);
  const r = rates?.rates;
  const month = r?.gpuHour ? Math.round(n * r.gpuHour * 730) : null;
  const fmt = (v) => `${r?.currency || "₹"} ${v >= 100000 && (r?.currency || "₹") === "₹" ? `${(v / 100000).toFixed(1)} L` : v.toLocaleString()}`;
  return (
    <div className="gpu-idle" style={{ gridColumn: "1 / -1" }}>
      <b>{n} GPU{n === 1 ? "" : "s"} allocated but idle</b>
      <span>under 10% busy now: {idle.slice(0, 4).map((c) => `${c.namespace}/${c.pod}`).join(", ")}{idle.length > 4 ? ` +${idle.length - 4} more` : ""} — free them, or move small jobs to a MIG slice.</span>
      <em>{month != null ? `≈ ${fmt(month)} a month` : "set a GPU cost rate in Resource Optimization to see the cost"}</em>
    </div>
  );
}

/**
 * Who holds which card: node → card → pods, with the GPU memory each pod
 * reserved and how full the card is. With HAMi the pod record names the card;
 * without sharing (or without HAMi's record) pods are grouped by node.
 */
function CardHolders({ inv, gpus }) {
  const gib = (mib) => `${Math.round((mib || 0) / 1024)} GiB`;
  const byUuid = new Map(gpus.filter((g) => g.uuid).map((g) => [g.uuid, g]));
  const nodes = (inv.nodes || []).map((n) => {
    const pods = inv.consumers.filter((c) => c.node === n.name);
    const uuids = [...new Set([...(n.sharing?.cardUuids || []), ...pods.flatMap((c) => c.cards || [])])];
    const cards = uuids.map((u) => {
      const g = byUuid.get(u);
      const on = pods.filter((c) => (c.cards || []).includes(u));
      const total = g?.memTotalMiB || n.memoryMiBPerGpu || null;
      const reserved = on.reduce((a, c) => a + (c.cards.length > 1 ? (c.memMiB || 0) / c.cards.length : (c.memMiB || 0)), 0);
      return { uuid: u, label: g ? `${(g.model || "GPU").replace(/^NVIDIA\s+/i, "")} #${g.index ?? "?"}` : `card ${u.slice(4, 10)}`, pods: on, reserved, total, util: g?.utilPct };
    }).sort((x, y) => y.pods.length - x.pods.length || x.label.localeCompare(y.label));
    const loose = pods.filter((c) => !(c.cards || []).length);
    return { name: n.name, cards, loose, count: n.capacity };
  }).filter((n) => n.cards.length || n.loose.length || n.count);
  const head = { padding: "6px 11px", fontSize: 11, fontWeight: 700, opacity: .75, borderBottom: "1px solid var(--border)", letterSpacing: .3 };
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", gridColumn: "1 / -1" }}>
      <div style={head}>WHO HOLDS EACH GPU <span style={{ opacity: .6 }}>({inv.consumerCount} pod{inv.consumerCount === 1 ? "" : "s"}{inv.sharing ? ` · ${inv.sharing.kind} slices` : ""})</span></div>
      <div style={{ display: "grid", gap: 10, padding: 10, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
        {nodes.flatMap((n) => [
          ...n.cards.map((c) => (
            <div key={c.uuid} style={{ border: "1px solid var(--border)", borderRadius: 9, padding: "9px 11px", background: "var(--surface2, var(--card))" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                <span style={{ fontSize: 12, fontWeight: 700 }}>{n.name.split(".")[0]} · {c.label}</span>
                <span style={{ fontSize: 11, color: c.pods.length ? "#22c55e" : "var(--text2)", fontWeight: 700 }}>
                  {c.pods.length ? `${c.pods.length} pod${c.pods.length === 1 ? "" : "s"}` : "free"}
                </span>
              </div>
              {c.total && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ height: 6, borderRadius: 999, background: "color-mix(in srgb, var(--text2) 18%, transparent)", overflow: "hidden" }}>
                    <div style={{ width: `${Math.min(100, (c.reserved / c.total) * 100)}%`, height: "100%", background: "#22c55e" }} />
                  </div>
                  <div style={{ fontSize: 10.5, color: "var(--text2)", marginTop: 3 }}>
                    {gib(c.reserved)} of {gib(c.total)} reserved{c.util != null ? ` · ${c.util}% busy now` : ""}
                  </div>
                </div>
              )}
              {c.pods.map((p) => (
                <div key={p.namespace + p.pod} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11.5, marginTop: 5 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`${p.namespace}/${p.pod}`}>
                    <span style={{ opacity: .55 }}>{p.namespace}/</span>{p.pod}
                  </span>
                  <span style={{ flexShrink: 0, fontWeight: 600 }}>{p.memMiB ? gib(p.memMiB) : `${p.gpus} GPU`}</span>
                </div>
              ))}
            </div>
          )),
          ...(n.loose.length ? [(
            <div key={n.name + "-loose"} style={{ border: "1px solid var(--border)", borderRadius: 9, padding: "9px 11px" }}>
              <div style={{ fontSize: 12, fontWeight: 700 }}>{n.name.split(".")[0]}</div>
              {n.loose.map((p) => (
                <div key={p.namespace + p.pod} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11.5, marginTop: 5 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><span style={{ opacity: .55 }}>{p.namespace}/</span>{p.pod}</span>
                  <span style={{ flexShrink: 0, fontWeight: 600 }}>{p.memMiB ? gib(p.memMiB) : `${p.gpus} GPU`}</span>
                </div>
              ))}
            </div>
          )] : []),
        ])}
      </div>
    </div>
  );
}

export function GpuOverviewWidget() {
  const cluster = useActiveCluster();
  const setSeed = useChatStore((s) => s.setSeed);
  const setActiveView = useViewStore((s) => s.setActiveView);

  const { data, isLoading, isError } = useClusterQuery("/api/dashboard/gpu", {
    refetchInterval: REFRESH.STANDARD,
  });

  // The trend lines. Range queries are the expensive call, so they refresh far
  // less often than the current values — a 6-hour shape does not move in 30s.
  const { data: hist } = useClusterQuery("/api/dashboard/gpu/history?hours=6&step=300", {
    staleTime: 120_000, refetchInterval: 300_000, retry: 0,
  });
  const H = hist?.series || {};

  const s = data?.summary;
  const gpus = useMemo(() => (Array.isArray(data?.gpus) ? data.gpus : []), [data]);
  const waste = useMemo(() => (Array.isArray(data?.waste) ? data.waste : []), [data]);

  function askAI(seed) {
    setSeed(cluster, seed);
    setActiveView("chat");
  }

  // ── Empty / not-detected state ──────────────────────────────────────────
  const notAvailable = data && data.available === false;

  return (
    <WidgetCard
      title="GPU Fleet"
      className="span-all"
      linkTo="chat"
      linkLabel="Ask AI about GPUs"
    >
      {isLoading && <div className="metric-skeleton" />}
      {isError && !data && (
        <div className="metric-error"><span className="metric-error-msg">Couldn’t load GPU metrics</span></div>
      )}

      {!isLoading && notAvailable && (
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", padding: "18px 6px" }}>
          <div style={{
            width: 44, height: 44, borderRadius: 10, flexShrink: 0,
            display: "grid", placeItems: "center",
            background: data.reason === "no-gpu-hardware" || data.reason === "operator-without-hardware"
              ? "color-mix(in srgb, var(--text2) 8%, transparent)"
              : "color-mix(in srgb, #f59e0b 14%, transparent)",
            color: data.reason === "no-gpu-hardware" || data.reason === "operator-without-hardware"
              ? "var(--text2)" : "#f59e0b",
          }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10v4M11 10v4M15 10v4" /><path d="M3 9h-1M3 15h-1M22 9h-1M22 15h-1" />
            </svg>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
              {{
                "no-gpu-hardware":         "No GPUs on this cluster",
                "operator-missing":        "GPU hardware found — NVIDIA GPU Operator not installed",
                "operator-not-working":    "GPU Operator installed, but GPUs are not available to Kubernetes",
                "operator-without-hardware": "GPU Operator installed — no GPU hardware present",
                "gpu-nodes-without-metrics": "GPUs detected — metrics pending",
                "metrics-unreachable":     "GPU status unknown — metrics backend unreachable",
                "inventory-unreadable":    "GPU status unknown — cannot read this cluster",
                "cluster-unreachable":     "Cluster unreachable",
              }[data.reason] || "No GPUs on this cluster"}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--text2)", lineHeight: 1.55, maxWidth: 620 }}>
              {data.message}
            </div>
            {data.stack && (data.stack.pciGpuNodes > 0 || data.stack.operatorInstalled) && (
              <div style={{ fontSize: 11.5, color: "var(--text2)", marginTop: 6, opacity: .85 }}>
                {[
                  `${data.stack.pciGpuNodes} node(s) with GPU hardware`,
                  `operator ${data.stack.operatorInstalled ? "installed" : "not installed"}`,
                  data.stack.clusterPolicyState ? `ClusterPolicy: ${data.stack.clusterPolicyState}` : null,
                  `${data.stack.gpuCapacity} allocatable GPU(s)`,
                ].filter(Boolean).join("  ·  ")}
              </div>
            )}
            {data.remediation?.length > 0 && (
              <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12, color: "var(--text2)", lineHeight: 1.6 }}>
                {data.remediation.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            )}
            {data.docs && (
              <a href={data.docs} target="_blank" rel="noreferrer"
                 style={{ display: "inline-block", marginTop: 8, fontSize: 12, fontWeight: 600, color: "#3b82f6", textDecoration: "none" }}>
                NVIDIA GPU Operator install guide →
              </a>
            )}
          </div>
        </div>
      )}

      {!isLoading && data && data.available && s && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Telemetry banner — hardware is visible, live metrics are not. */}
          {data.telemetry === "unavailable" && (
            <div style={{
              padding: "10px 14px", borderRadius: 10, fontSize: 12.5, lineHeight: 1.55,
              background: "color-mix(in srgb, #3b82f6 10%, transparent)",
              border: "1px solid color-mix(in srgb, #3b82f6 32%, transparent)",
            }}>
              <strong style={{ color: "#3b82f6" }}>Inventory only — live GPU telemetry unavailable</strong>
              <div style={{ color: "var(--text2)", marginTop: 3 }}>{data.telemetryReason}</div>
              {data.telemetryRemediation?.length > 0 && (
                <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: "var(--text2)" }}>
                  {data.telemetryRemediation.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* KPI row — a grid, not flex-wrap. Equal columns keep the tiles on a
              shared baseline and let Health sit in the row rather than orphaned
              beneath it. auto-fit reflows to 8 / 4 / 2 across as width allows. */}
          <div style={{
            display: "grid", gap: "4px 20px",
            gridTemplateColumns: "repeat(auto-fit, minmax(124px, 1fr))",
            alignItems: "start",
            paddingBottom: 14, borderBottom: "1px solid var(--border)",
          }}>
            {/* A count, not a ratio — no meter. */}
            <Stat label="GPUs" value={s.totalGpus}
              sub={`${s.nodes} node${s.nodes === 1 ? "" : "s"}`} />

            {/* Four discrete things read better as pips than as a bar. */}
            <Stat label={data.inventory?.sharing ? "In use" : "Allocated"} value={`${s.allocatedGpus}/${s.totalGpus}`}
              sub={data.inventory?.sharing
                ? `${data.inventory.sharing.slicesAllocated} of ${data.inventory.sharing.slices} ${data.inventory.sharing.kind} slices`
                : `${s.unallocatedGpus} free`}
              viz={<Pips total={s.totalGpus} filled={s.allocatedGpus} />} />

            {/* Utilisation is magnitude, not severity — high is GOOD for a GPU.
                Colouring it red at 90% would call a fleet doing exactly what it
                was bought for a problem. Waste has its own insight panel. */}
            {s.avgUtilPct != null && (
              <Stat label="Avg Util" value={`${s.avgUtilPct}%`}
                sub={<>peak {s.maxUtilPct}%<br /><Delta points={H.utilPct} unit="%" /></>}
                viz={<><Meter pct={s.avgUtilPct} tone="#3b82f6" />
                       <Sparkline points={H.utilPct} tone="#3b82f6" unit="%" /></>} />
            )}

            {s.avgTensorActivePct != null && (
              <Stat label="Tensor Core" value={`${s.avgTensorActivePct}%`}
                sub={<>{s.avgUtilPct >= 50 && s.avgTensorActivePct < 10
                        ? "busy, not tensor work"
                        : s.avgSmClockMHz ? `SM ${s.avgSmClockMHz} MHz` : "\u00a0"}
                      <br /><Delta points={H.tensorPct} unit="%" /></>}
                viz={<><Meter pct={s.avgTensorActivePct} tone="#8b5cf6" />
                       <Sparkline points={H.tensorPct} tone="#8b5cf6" unit="%" /></>} />
            )}

            {/* Every severity-coloured meter names its state in text as well:
                amber and green sit within ΔE 6 for a protanope, so hue alone
                would not carry the difference. */}
            {s.memPct != null && (
              <Stat label="GPU Mem" value={`${s.memPct}%`}
                sub={<>{[s.memTotalGiB ? `${s.memUsedGiB} / ${s.memTotalGiB} GiB` : null,
                         s.memPct >= 95 ? "near limit" : s.memPct >= 85 ? "high" : null]
                        .filter(Boolean).join(" · ")}
                      <br /><Delta points={H.memPct} unit="%" /></>}
                viz={<><Meter pct={s.memPct}
                         tone={s.memPct >= 95 ? "#ef4444" : s.memPct >= 85 ? "#f59e0b" : "#22c55e"} />
                       <Sparkline points={H.memPct} tone="#22c55e" unit="%" /></>} />
            )}

            {/* Metered only because the cards report their own cap. No cap, no
                denominator — a spec-sheet TDP would be a guess dressed as data. */}
            {(s.totalPowerKW || s.totalPowerW) && (
              <Stat label="Power" value={s.totalPowerKW ? `${s.totalPowerKW} kW` : `${s.totalPowerW} W`}
                sub={<>{[s.totalPowerLimitW ? `of ${Math.round(s.totalPowerLimitW / 100) / 10} kW cap` : null,
                         s.powerPct >= 90 ? "near cap" : null].filter(Boolean).join(" · ") || "\u00a0"}
                      <br /><Delta points={H.powerW} unit=" W" /></>}
                viz={<><Meter pct={s.powerPct} tone={s.powerPct >= 90 ? "#f59e0b" : "#22c55e"} />
                       <Sparkline points={H.powerW} tone="#22c55e" unit=" W" /></>} />
            )}

            {/* Thermal headroom against the throttle point, not against 100°C. */}
            {s.maxTempC != null && (
              <Stat label="Max Temp" value={`${s.maxTempC}°C`} tone={tempColor(s.maxTempC)}
                sub={<>{[s.avgTempC != null ? `avg ${s.avgTempC}°C` : null,
                         s.maxTempC >= 87 ? "throttling" : s.maxTempC >= 80 ? "hot" : "80°C headroom"]
                        .filter(Boolean).join(" · ")}
                      <br /><Delta points={H.tempC} unit="°C" /></>}
                viz={<><Meter pct={Math.round((s.maxTempC / 95) * 100)} tone={tempColor(s.maxTempC)} />
                       <Sparkline points={H.tempC} tone={tempColor(s.maxTempC)} unit="°C" /></>} />
            )}

            {s.health && s.health !== "unknown" && (
              <Stat label="Health" value={<HealthValue health={s.health} />} valueSize={19}
                sub={<>{s.unhealthyGpus > 0 ? `${s.unhealthyGpus} affected` : "all nominal"}
                      {hist?.available && <><br /><span style={{ opacity: .65 }}>trends: last {hist.window?.hours || 6}h</span></>}</>} />
            )}
          </div>

          {/* Allocation bar — the single most important GPU fact, made visual.
              Every card is either working, reserved, or idle capital. */}
          {data.inventory?.totalGpus > 0 && (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, opacity: .75, letterSpacing: .3 }}>FLEET ALLOCATION</span>
                <span style={{ fontSize: 11.5, color: "var(--text2)" }}>
                  {data.inventory.sharing
                    ? `${data.inventory.totalAllocated} of ${data.inventory.totalGpus} cards in use · ${data.inventory.totalFree} fully free · ${data.inventory.sharing.slicesAllocated}/${data.inventory.sharing.slices} ${data.inventory.sharing.kind} slices`
                    : `${data.inventory.totalAllocated} allocated · ${data.inventory.totalFree} free`}
                  {data.inventory.pendingGpus > 0 && ` · ${data.inventory.pendingGpus} requested and waiting`}
                </span>
              </div>
              <div style={{ display: "flex", height: 12, borderRadius: 999, overflow: "hidden",
                background: "color-mix(in srgb, var(--text2) 15%, transparent)" }}>
                <div title={`${data.inventory.totalAllocated} allocated`}
                  style={{ width: `${(data.inventory.totalAllocated / data.inventory.totalGpus) * 100}%`, background: "#22c55e" }} />
                <div title={`${data.inventory.totalFree} free`}
                  style={{ width: `${(data.inventory.totalFree / data.inventory.totalGpus) * 100}%`,
                    background: "color-mix(in srgb, var(--text2) 22%, transparent)" }} />
              </div>
              {data.inventory.pendingCount > 0 && (
                <div style={{ marginTop: 4, fontSize: 11, color: "#fbbf24" }}>
                  {data.inventory.pendingCount} job(s) queued for GPUs
                  {data.inventory.fragmentation?.largestFreeBlock != null &&
                    ` · largest free block on a single node: ${data.inventory.fragmentation.largestFreeBlock}`}
                </div>
              )}
            </div>
          )}

          {/* Insights — contention and waste, each with its evidence attached.
              These need no telemetry, which is the point: the view stays useful
              when monitoring is broken. */}
          {data.insights?.length > 0 && (
            <div style={{ display: "grid", gap: 8 }}>
              {data.insights.map((ins, i) => {
                const tone = ins.severity === "critical" ? "#ef4444" : ins.severity === "warning" ? "#f59e0b" : "#3b82f6";
                return (
                  <div key={i} style={{
                    padding: "10px 13px", borderRadius: 10,
                    background: `color-mix(in srgb, ${tone} 9%, transparent)`,
                    border: `1px solid color-mix(in srgb, ${tone} 30%, transparent)`,
                  }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: tone }}>{ins.title}</div>
                      <button
                        onClick={() => askAI(`${ins.title}. ${ins.detail} What should I do about this?`)}
                        style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, cursor: "pointer",
                          padding: "3px 9px", borderRadius: 7, border: `1px solid ${tone}`,
                          background: "transparent", color: tone }}>
                        Ask AI
                      </button>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.5, marginTop: 3 }}>{ins.detail}</div>
                    {ins.evidence?.length > 0 && (
                      <ul style={{ margin: "5px 0 0", paddingLeft: 16, fontSize: 11,
                        color: "var(--text2)", opacity: .85, fontFamily: "var(--font-mono, ui-monospace, monospace)" }}>
                        {ins.evidence.map((e, j) => <li key={j}>{e}</li>)}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Who holds the GPUs, and who is waiting for them */}
          {(data.inventory?.consumers?.length > 0 || data.inventory?.pending?.length > 0) && (
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
              {data.inventory.consumers?.length > 0 && <IdleGpus inv={data.inventory} gpus={gpus} />}
              {data.inventory.consumers?.length > 0 && <CardHolders inv={data.inventory} gpus={gpus} />}
              {data.inventory.pending?.length > 0 && (
                <div style={{ border: "1px solid color-mix(in srgb, #f59e0b 35%, transparent)", borderRadius: 10, overflow: "hidden" }}>
                  <div style={{ padding: "6px 11px", fontSize: 11, fontWeight: 700, color: "#f59e0b",
                    borderBottom: "1px solid var(--border)", letterSpacing: .3 }}>
                    WAITING FOR GPUs <span style={{ opacity: .7 }}>({data.inventory.pendingCount})</span>
                  </div>
                  {data.inventory.pending.slice(0, 6).map((p, i) => (
                    <div key={i} style={{ padding: "5px 11px", fontSize: 11.5, borderTop: i ? "1px solid var(--border)" : "none" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          <span style={{ opacity: .6 }}>{p.namespace}/</span>{p.pod}
                        </span>
                        <span style={{ flexShrink: 0, fontWeight: 700, color: "#fbbf24" }}>
                          {p.gpus} GPU · {p.waitingMinutes}m
                        </span>
                      </div>
                      {p.detail && <div style={{ fontSize: 10.5, opacity: .65, marginTop: 1 }}>{p.detail}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Hardware detail — model, memory, driver, MIG. From the API server,
              so it renders whether or not DCGM is reporting. */}
          {data.inventory?.nodes?.length > 0 && (
            <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
              <div style={{ padding: "7px 12px", fontSize: 11.5, fontWeight: 700, opacity: .75,
                borderBottom: "1px solid var(--border)" }}>GPU hardware</div>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                  <thead>
                    <tr style={{ textAlign: "left", opacity: .6 }}>
                      {["NODE", "MODEL", "GPUs", "ALLOCATED", "MEM/GPU", "DRIVER", "MIG"].map((h) => (
                        <th key={h} style={{ padding: "5px 10px", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.inventory.nodes.map((n) => (
                      <tr key={n.name} style={{ borderTop: "1px solid var(--border)" }}>
                        <td style={{ padding: "5px 10px", whiteSpace: "nowrap" }}>
                          {n.name}
                          {!n.ready && <span style={{ color: "#fca5a5", marginLeft: 6 }}>NotReady</span>}
                          {n.ready && !n.schedulable && <span style={{ color: "#fbbf24", marginLeft: 6 }}>cordoned</span>}
                        </td>
                        <td style={{ padding: "5px 10px" }}>{n.product}</td>
                        <td style={{ padding: "5px 10px" }}>
                          {n.capacity}
                          {n.sharing && <div style={{ fontSize: 10.5, opacity: .6 }}>{n.sharing.slices} {n.sharing.kind} slices</div>}
                        </td>
                        <td style={{ padding: "5px 10px" }}>
                          {n.allocatedGpus}<span style={{ opacity: .5 }}> / {n.capacity}{n.sharing ? " cards" : ""}</span>
                          {n.sharing && <div style={{ fontSize: 10.5, opacity: .6 }}>{n.sharing.slicesAllocated}/{n.sharing.slices} slices</div>}
                        </td>
                        <td style={{ padding: "5px 10px", whiteSpace: "nowrap" }}>
                          {n.memoryMiBPerGpu ? `${Math.round(n.memoryMiBPerGpu / 1024)} GiB` : "—"}
                        </td>
                        <td style={{ padding: "5px 10px", whiteSpace: "nowrap" }}>{n.driverVersion || "—"}</td>
                        <td style={{ padding: "5px 10px", whiteSpace: "nowrap" }}>
                          {n.migProfiles
                            ? Object.entries(n.migProfiles).map(([k, v]) => `${v}×${k}`).join(", ")
                            : n.migCapable ? (n.migConfig && n.migConfig !== "all-disabled" ? n.migConfig : "off (capable)") : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Shared cards that are quiet: not waste, but the models on them are idle now. */}
          {s.idleSharedGpus > 0 && (
            <div style={{ padding: "10px 14px", borderRadius: 10, fontSize: 12.5, lineHeight: 1.5,
              border: "1px solid color-mix(in srgb, var(--accent2) 35%, transparent)", background: "color-mix(in srgb, var(--accent2) 7%, transparent)" }}>
              <strong style={{ color: "var(--accent2)" }}>{s.idleSharedGpus} shared GPU{s.idleSharedGpus === 1 ? "" : "s"} quiet right now</strong>
              {" "}— {(s.idleShared || []).reduce((n, x) => n + x.pods.length, 0)} pods hold memory slices on {s.idleSharedGpus === 1 ? "it" : "them"} but nothing is running at this moment
              (usual for model servers between requests). The unreserved memory on these cards is still available to new workloads.
            </div>
          )}

          {/* Idle-but-allocated cost-waste insight (the unique AI angle) */}
          {s.idleAllocatedGpus > 0 && (
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
              padding: "10px 14px", borderRadius: 10,
              background: "color-mix(in srgb, #f59e0b 12%, transparent)",
              border: "1px solid color-mix(in srgb, #f59e0b 35%, transparent)",
            }}>
              <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                <strong style={{ color: "#f59e0b" }}>{s.idleAllocatedGpus} allocated GPU{s.idleAllocatedGpus === 1 ? "" : "s"} sitting idle</strong>
                {" "}— reserved to workloads but effectively unused. GPUs are the fleet’s most expensive resource; reclaiming or MIG-slicing these frees capacity for queued jobs.
              </div>
              <button
                onClick={() => askAI("Which GPUs are allocated but idle, and how can I reclaim or right-size them?")}
                style={{
                  flexShrink: 0, fontSize: 12, fontWeight: 600, cursor: "pointer",
                  padding: "6px 12px", borderRadius: 8, border: "1px solid #f59e0b",
                  background: "transparent", color: "#f59e0b",
                }}>
                Ask AI to reclaim
              </button>
            </div>
          )}

          {/* Error / health callout */}
          {(s.xidErrorGpus > 0 || s.eccErrorGpus > 0) && (
            <div style={{
              display: "flex", alignItems: "center", gap: 10,
              padding: "10px 14px", borderRadius: 10,
              background: "color-mix(in srgb, #ef4444 12%, transparent)",
              border: "1px solid color-mix(in srgb, #ef4444 35%, transparent)",
              fontSize: 12.5, color: "var(--text)",
            }}>
              <span style={{ fontWeight: 700, color: "#ef4444" }}>Hardware faults:</span>
              {s.xidErrorGpus > 0 && <span>{s.xidErrorGpus} GPU(s) reporting XID errors</span>}
              {s.xidErrorGpus > 0 && s.eccErrorGpus > 0 && <span style={{ color: "var(--text2)" }}>·</span>}
              {s.eccErrorGpus > 0 && <span>{s.eccErrorGpus} GPU(s) with uncorrectable ECC errors</span>}
              <button
                onClick={() => askAI("Investigate the GPU XID and ECC hardware errors in the fleet and recommend remediation.")}
                style={{
                  marginLeft: "auto", fontSize: 12, fontWeight: 600, cursor: "pointer",
                  padding: "6px 12px", borderRadius: 8, border: "1px solid #ef4444",
                  background: "transparent", color: "#ef4444",
                }}>
                Investigate
              </button>
            </div>
          )}

          {/* Utilization heatmap — one cell per physical GPU */}
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: "var(--text2)" }}>
                Per-GPU Utilization
              </span>
              <span style={{ fontSize: 11, color: "var(--text2)" }}>
                {gpus.length} device{gpus.length === 1 ? "" : "s"}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))", gap: 8 }}>
              {gpus.map((g) => {
                const tone = utilColor(g.utilPct);
                const alloc = g.allocated;
                const idle = alloc && (g.utilPct == null || g.utilPct < 5);
                return (
                  <div key={g.id}
                    title={[
                      `${g.model}`,
                      `node ${g.node}${g.index != null ? ` · gpu ${g.index}` : ""}`,
                      `util ${g.utilPct == null ? "—" : g.utilPct + "%"}`,
                      g.memTotalMiB ? `mem ${g.memPct}% (${Math.round(g.memUsedMiB)}/${Math.round(g.memTotalMiB)} MiB)` : "",
                      g.tempC != null ? `temp ${g.tempC}°C` : "",
                      g.powerW != null ? `power ${Math.round(g.powerW)} W${g.powerLimitW ? ` / ${Math.round(g.powerLimitW)} W cap` : ""}` : "",
                      g.smClockMHz != null ? `SM clock ${Math.round(g.smClockMHz)} MHz` : "",
                      g.memClockMHz != null ? `mem clock ${Math.round(g.memClockMHz)} MHz` : "",
                      g.smActivePct != null ? `SM active ${g.smActivePct}%` : "",
                      g.tensorActivePct != null ? `tensor core ${g.tensorActivePct}%` : "",
                      g.pod ? `pod ${g.namespace}/${g.pod}` : "unallocated",
                      g.xidError ? `XID ${g.xidError}` : "",
                      g.eccDbe ? `ECC double-bit ${g.eccDbe}` : "",
                      g.eccSbe ? `ECC single-bit ${g.eccSbe}` : "",
                    ].filter(Boolean).join("\n")}
                    style={{
                      padding: "9px 10px", borderRadius: 9,
                      border: `1px solid ${g.status === "critical" ? "#ef4444" : "var(--border)"}`,
                      background: "var(--surface2, var(--card))",
                      position: "relative", overflow: "hidden",
                    }}>
                    {/* util fill bar along the bottom */}
                    <div style={{ position: "absolute", left: 0, bottom: 0, height: 3, width: `${Math.min(100, g.utilPct || 0)}%`, background: tone }} />
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontSize: 18, fontWeight: 800, color: tone }}>{g.utilPct == null ? "—" : `${g.utilPct}%`}</span>
                      <span style={{
                        width: 7, height: 7, borderRadius: "50%", flexShrink: 0,
                        background: HEALTH_TONE[g.status] || "var(--text2)",
                      }} title={g.status} />
                    </div>
                    <div style={{ fontSize: 10.5, color: "var(--text2)", marginTop: 3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {g.model.replace(/^NVIDIA\s+/i, "")}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 4, fontSize: 10, color: "var(--text2)" }}>
                      {g.tempC != null && <span style={{ color: tempColor(g.tempC) }}>{g.tempC}°C</span>}
                      {g.memPct != null && <span>{g.memPct}% mem</span>}
                      {g.tensorActivePct != null && <span style={{ color: "#8b5cf6" }}>{g.tensorActivePct}% TC</span>}
                      {(g.eccDbe > 0 || g.xidError > 0) && (
                        <span style={{ color: "#ef4444", fontWeight: 600 }}>
                          {g.eccDbe > 0 ? "ECC" : `XID ${g.xidError}`}
                        </span>
                      )}
                      {g.sharedBy?.length
                        ? <span title={g.sharedBy.map((x) => `${x.namespace}/${x.pod}`).join("\n")}>{g.sharedBy.length} pod{g.sharedBy.length === 1 ? "" : "s"}</span>
                        : idle ? <span style={{ color: "#f59e0b", fontWeight: 600 }}>idle</span>
                        : !alloc && <span style={{ opacity: .7 }}>free</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Per-node roll-up */}
          {Array.isArray(data.nodes) && data.nodes.length > 1 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {data.nodes.map((n) => (
                <div key={n.name} style={{
                  display: "flex", alignItems: "center", gap: 8,
                  padding: "5px 10px", borderRadius: 999, border: "1px solid var(--border)",
                  fontSize: 11.5,
                }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: utilColor(n.avgUtil) }} />
                  <span style={{ fontWeight: 600, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.name}</span>
                  <span style={{ color: "var(--text2)" }}>{n.gpuCount}× · {n.avgUtil}%</span>
                </div>
              ))}
            </div>
          )}

          <div style={{ fontSize: 10.5, color: "var(--text2)", marginTop: -4 }}>
            Source: DCGM exporter via Prometheus · {gpus.length} GPU device{gpus.length === 1 ? "" : "s"} across {s.nodes} node{s.nodes === 1 ? "" : "s"}
          </div>
        </div>
      )}
    </WidgetCard>
  );
}
