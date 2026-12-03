/**
 * Prevent → Coming up: what is likely to go wrong on a cluster before it does.
 *
 * Measured (Prometheus, Kubernetes API):
 *   - memory      container working set heading for its limit (trend over 6 h)
 *   - storage     volume filling up (trend over 24 h)
 *   - restarts    restart rate speeding up (last hour vs the hour before)
 *   - errors      route 5xx rate far above the same hour last week
 *   - alerts      Prometheus alerts still "pending" (about to fire)
 *   - capacity    no room for the cluster's requests if the largest node fails
 *   - certificates TLS secrets expiring within 30 days
 * Correlated (hub, with the incident history and the knowledge graph):
 *   - the same workload had this problem before (warning sign learned)
 *   - a change (rollout) on the workload in the last 2 h
 *   - Git / Argo CD has reset an earlier fix
 *   - callers that will fail with it (knowledge graph)
 * Numbers come only from the measurements; confidence rises with the fit of
 * the trend and with every independent signal that agrees.
 */
import { X509Certificate } from "node:crypto";

const MiB = 1048576, GiB = 1073741824, H = 3600_000;
export const SOON_HOURS = () => Number(process.env.FORECAST_SOON_HOURS) || 24;
export const MIN_CONFIDENCE = () => Number(process.env.FORECAST_MIN_CONFIDENCE) || 70;
const platformNs = (ns = "") => /^(openshift|kube)-|^openshift$|^default$/.test(ns);
const includePlatform = () => String(process.env.FORECAST_INCLUDE_PLATFORM || "false") === "true";

/* ───────────── pure helpers ───────────── */

/** Least-squares line through [t(ms), v] points: slope per ms, intercept, r². */
export function fitLine(points = []) {
  const p = points.filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v));
  const n = p.length;
  if (n < 3) return null;
  const mx = p.reduce((a, [t]) => a + t, 0) / n, my = p.reduce((a, [, v]) => a + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [t, v] of p) { sxy += (t - mx) * (v - my); sxx += (t - mx) ** 2; syy += (v - my) ** 2; }
  if (!sxx) return null;
  const slope = sxy / sxx, intercept = my - slope * mx;
  const r2 = syy ? Math.max(0, Math.min(1, (sxy * sxy) / (sxx * syy))) : 0;
  return { slope, intercept, r2, n, last: p[n - 1] };
}

/** Hours until the trend reaches `limit` from the latest value (null when not rising). */
export function hoursTo(fit, limit, now = Date.now()) {
  if (!fit || !(fit.slope > 0) || !Number.isFinite(limit)) return null;
  const cur = fit.slope * now + fit.intercept;
  const curVal = Math.max(cur, fit.last[1]);
  if (curVal >= limit) return 0;
  return (limit - curVal) / fit.slope / H;
}

/** Confidence 0–100 from the trend fit, the amount of data and agreeing signals. */
export function confidenceOf({ r2 = null, samples = 0, base = null, signals = [] } = {}) {
  let c = base != null ? base : 35 + Math.round((r2 || 0) * 40) + Math.min(10, Math.round(samples / 8));
  for (const s of signals) c += s.weight || 0;
  return Math.max(0, Math.min(97, Math.round(c)));
}

/** Time window a prediction falls in. */
export function windowOf(hours) {
  if (hours == null) return "later";
  if (hours <= 1) return "hour";
  if (hours <= 6) return "h6";
  if (hours <= 24) return "h24";
  return "later";
}

export function fmtEta(hours) {
  if (hours == null) return "—";
  if (hours < 1) return `${Math.max(5, Math.round(hours * 60 / 5) * 5)} m`;
  if (hours < 48) { const h = Math.floor(hours), m = Math.round((hours - h) * 60 / 10) * 10; return m ? `${h} h ${m} m` : `${h} h`; }
  return `${Math.round(hours / 24)} days`;
}

/** Shown in "Coming up" (top section): soon enough, sure enough, at least 2 signals. */
export function isSoon(p) {
  return p.hours != null && p.hours <= SOON_HOURS() && p.confidence >= MIN_CONFIDENCE() && (p.signals || []).length >= 2;
}

const wlOf = async (pod) => (await import("../utils/workload-name.js")).workloadOf(pod);

/* ───────────── measurements (run against one cluster) ───────────── */

/**
 * Collect raw predictions on the current cluster.
 * deps: { query(expr) → [{metric, value}], range(expr, startS, endS, step) → [{metric, values}], get(path) }
 */
export async function collect({ query, range, get, now = Date.now() } = {}) {
  const out = [], errors = [];
  const nowS = Math.floor(now / 1000);
  const keep = (ns) => ns && (includePlatform() || !platformNs(ns));
  const safe = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`${name}: ${e.message}`); } };

  // Memory heading for the limit.
  await safe("memory", async () => {
    const rows = await query(`max by (namespace,pod,container) (container_memory_working_set_bytes{container!="",container!="POD"}) / on (namespace,pod,container) max by (namespace,pod,container) (kube_pod_container_resource_limits{resource="memory"}) > 0.6`);
    const seen = new Set();
    const cand = rows.filter((r) => keep(r.metric?.namespace)).sort((a, b) => Number(b.value?.[1]) - Number(a.value?.[1])).slice(0, 25);
    for (const r of cand) {
      const { namespace: ns, pod, container } = r.metric;
      const wl = await wlOf(pod);
      const id = `memory:${ns}/${wl}/${container}`;
      if (seen.has(id)) continue; seen.add(id);
      const sel = `namespace="${ns}",pod="${pod}",container="${container}"`;
      const [ser] = await range(`max(container_memory_working_set_bytes{${sel}})`, nowS - 6 * 3600, nowS, "300");
      const [lim] = await query(`max(kube_pod_container_resource_limits{${sel},resource="memory"})`);
      const limit = Number(lim?.value?.[1]);
      const pts = (ser?.values || []).map(([t, v]) => [t * 1000, Number(v)]);
      const fit = fitLine(pts);
      const hours = hoursTo(fit, limit, now);
      if (hours == null || hours > 7 * 24) continue;
      const cur = pts.at(-1)?.[1];
      // Steady growth, not the daily peak: the trend must explain most of the movement.
      if (!fit || fit.r2 < 0.5) continue;
      out.push({ id, kind: "memory", what: "out of memory", namespace: ns, workload: wl, container, pod,
        title: `${ns}/${wl} will run out of memory`,
        detail: `memory ${Math.round(cur / MiB)} / ${Math.round(limit / MiB)} Mi, growing ${Math.round((fit.slope * H) / MiB)} Mi/h`,
        hours, r2: fit.r2, samples: pts.length,
        series: pts.map(([t, v]) => [t, Math.round(v / MiB)]), limit: Math.round(limit / MiB), unit: "Mi",
        metric: "container_memory_working_set_bytes · 6 h",
        signals: [{ key: "trend", label: "Prometheus trend", strength: fit.r2 >= 0.8 ? "strong" : "medium", text: `${Math.round(cur / MiB)} / ${Math.round(limit / MiB)} Mi, +${Math.round((fit.slope * H) / MiB)} Mi/h, reaches the limit in ${fmtEta(hours)}`, source: "container_memory_working_set_bytes · 6 h" }],
        detect: { rule: "oomKilled", container, signal: "PredictedOOM" } });
    }
  });

  // Volumes filling up.
  await safe("storage", async () => {
    const rows = await query(`max by (namespace,persistentvolumeclaim) (kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes) > 0.6`);
    for (const r of rows.filter((x) => keep(x.metric?.namespace)).slice(0, 25)) {
      const { namespace: ns, persistentvolumeclaim: pvc } = r.metric;
      const sel = `namespace="${ns}",persistentvolumeclaim="${pvc}"`;
      const [ser] = await range(`max(kubelet_volume_stats_used_bytes{${sel}})`, nowS - 24 * 3600, nowS, "900");
      const [cap] = await query(`max(kubelet_volume_stats_capacity_bytes{${sel}})`);
      const capacity = Number(cap?.value?.[1]);
      const pts = (ser?.values || []).map(([t, v]) => [t * 1000, Number(v)]);
      const fit = fitLine(pts);
      const hours = hoursTo(fit, capacity, now);
      if (hours == null || hours > 14 * 24 || !fit || fit.r2 < 0.5) continue;
      const cur = pts.at(-1)?.[1];
      out.push({ id: `storage:${ns}/${pvc}`, kind: "storage", what: "volume full", namespace: ns, workload: pvc, pvc,
        title: `${ns}/${pvc} volume will be full`,
        detail: `${Math.round((cur / capacity) * 100)}% used, +${((fit.slope * 24 * H) / GiB).toFixed(1)} GB/day`,
        hours, r2: fit.r2, samples: pts.length,
        series: pts.map(([t, v]) => [t, +(v / GiB).toFixed(2)]), limit: +(capacity / GiB).toFixed(1), unit: "GiB",
        metric: "kubelet_volume_stats_used_bytes · 24 h",
        signals: [{ key: "trend", label: "Prometheus trend", strength: fit.r2 >= 0.8 ? "strong" : "medium", text: `${Math.round((cur / capacity) * 100)}% used, +${((fit.slope * 24 * H) / GiB).toFixed(1)} GB/day, full in ${fmtEta(hours)}`, source: "kubelet_volume_stats_used_bytes · 24 h" }],
        detect: { rule: "pvcFilling", signal: "PredictedVolumeFull" } });
    }
  });

  // Restarts speeding up (before CrashLoopBackOff).
  await safe("restarts", async () => {
    const rows = await query(`sum by (namespace,pod) (increase(kube_pod_container_status_restarts_total[1h])) >= 2`);
    const prev = await query(`sum by (namespace,pod) (increase(kube_pod_container_status_restarts_total[1h] offset 1h))`);
    const before = new Map(prev.map((r) => [`${r.metric.namespace}/${r.metric.pod}`, Number(r.value?.[1]) || 0]));
    const seen = new Set();
    for (const r of rows.filter((x) => keep(x.metric?.namespace)).slice(0, 25)) {
      const { namespace: ns, pod } = r.metric;
      const nowN = Number(r.value?.[1]) || 0, wasN = before.get(`${ns}/${pod}`) || 0;
      if (nowN < 2 || nowN < wasN * 2) continue;
      const wl = await wlOf(pod);
      const id = `restarts:${ns}/${wl}`;
      if (seen.has(id)) continue; seen.add(id);
      out.push({ id, kind: "restarts", what: "crash loop", namespace: ns, workload: wl, pod,
        title: `${ns}/${wl} restarts are speeding up`,
        detail: `${Math.round(nowN)} restarts in the last hour (${Math.round(wasN)} the hour before)`,
        hours: nowN >= 4 ? 0.5 : 1, base: 50 + Math.min(20, Math.round((nowN - wasN) * 4)), samples: 2,
        signals: [{ key: "trend", label: "restart rate", strength: nowN >= 4 ? "strong" : "medium", text: `${Math.round(nowN)} restarts in 1 h, ${Math.round(wasN)} the hour before`, source: "kube_pod_container_status_restarts_total" }],
        detect: { rule: "crashLoop", signal: "PredictedCrashLoop" } });
    }
  });

  // Errors far above the same hour last week (OpenShift router).
  await safe("errors", async () => {
    const cur = await query(`sum by (exported_namespace,route) (rate(haproxy_backend_http_responses_total{code="5xx"}[15m])) / sum by (exported_namespace,route) (rate(haproxy_backend_http_responses_total[15m])) > 0.01`);
    for (const r of cur.filter((x) => keep(x.metric?.exported_namespace)).slice(0, 15)) {
      const { exported_namespace: ns, route } = r.metric;
      const nowR = Number(r.value?.[1]);
      const [wk] = await query(`sum(rate(haproxy_backend_http_responses_total{code="5xx",exported_namespace="${ns}",route="${route}"}[15m] offset 1w)) / sum(rate(haproxy_backend_http_responses_total{exported_namespace="${ns}",route="${route}"}[15m] offset 1w))`);
      const was = Number(wk?.value?.[1]) || 0;
      if (was && nowR < was * 3) continue;
      out.push({ id: `errors:${ns}/${route}`, kind: "errors", what: "users see errors", namespace: ns, workload: route,
        title: `${ns}/${route} error rate is rising`,
        detail: `${(nowR * 100).toFixed(1)}% of requests fail (${(was * 100).toFixed(1)}% the same time last week)`,
        hours: 1, base: 48 + Math.min(20, Math.round(nowR * 400)), samples: 2,
        signals: [{ key: "trend", label: "errors vs last week", strength: nowR > 0.05 ? "strong" : "medium", text: `${(nowR * 100).toFixed(1)}% 5xx now, ${(was * 100).toFixed(1)}% a week ago`, source: "haproxy_backend_http_responses_total" }] });
    }
  });

  // Alerts about to fire.
  await safe("alerts", async () => {
    const rows = await query(`ALERTS{alertstate="pending",severity=~"warning|critical"}`);
    for (const r of rows.slice(0, 20)) {
      const m = r.metric || {}, ns = m.namespace || "";
      if (ns && !keep(ns)) continue;
      const target = m.pod || m.deployment || m.persistentvolumeclaim || m.node || m.instance || "";
      out.push({ id: `alert:${m.alertname}:${ns}/${target}`, kind: "alert", what: "alert fires", namespace: ns || null, workload: target || m.alertname,
        title: `${m.alertname} is about to fire${target ? ` on ${target}` : ""}`,
        detail: `${m.severity} alert pending — fires if it holds for its "for" period`,
        hours: 0.25, base: m.severity === "critical" ? 62 : 55, samples: 1,
        signals: [{ key: "alert", label: "Alertmanager pending", strength: "medium", text: `${m.alertname} (${m.severity}) pending`, source: "ALERTS" }] });
    }
  });

  // No room for the requests if the largest node fails (N+1).
  await safe("capacity", async () => {
    const nodes = ((await get("/api/v1/nodes"))?.items || []).filter((n) => !n.spec?.unschedulable && !(n.metadata?.labels || {})["node-role.kubernetes.io/master"] && !(n.metadata?.labels || {})["node-role.kubernetes.io/control-plane"]);
    if (nodes.length < 2) return;
    const memMi = (q) => { const m = /^(\d+(?:\.\d+)?)([KMGT]i?)?$/.exec(String(q || "")); if (!m) return 0; const f = { Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1048576, K: 1 / 1024, M: 1, G: 1024 }[m[2]] ?? 1 / MiB; return parseFloat(m[1]) * f; };
    const alloc = nodes.map((n) => memMi(n.status?.allocatable?.memory));
    const [req] = await query(`sum(kube_pod_container_resource_requests{resource="memory"} * on (namespace,pod) group_left() (max by (namespace,pod) (kube_pod_status_phase{phase="Running"}) == 1) * on (node) group_left() max by (node) (kube_node_role{role="worker"}))`).catch(() => []);
    const reqMi = Number(req?.value?.[1]) / MiB;
    if (!Number.isFinite(reqMi) || !reqMi) return;
    const total = alloc.reduce((a, b) => a + b, 0), lost = Math.max(...alloc);
    const after = reqMi / (total - lost);
    if (after < 0.9) return;
    out.push({ id: "capacity:workers", kind: "capacity", what: "no room if a node fails", namespace: null, workload: "worker nodes",
      title: after >= 1 ? "No room for all workloads if a worker node fails" : "Worker nodes nearly full if one fails",
      detail: `memory requests ${Math.round(reqMi / 1024)} Gi of ${Math.round(total / 1024)} Gi; without the largest node ${Math.round(after * 100)}% used`,
      hours: null, base: after >= 1 ? 72 : 60, samples: 1,
      signals: [{ key: "capacity", label: "capacity (N+1)", strength: after >= 1 ? "strong" : "medium", text: `${Math.round(after * 100)}% of memory requested if the largest worker fails`, source: "nodes · kube_pod_container_resource_requests" }],
      advice: "Add a worker node, or lower the memory requests of the largest workloads" });
  });

  // Certificates expiring (names and dates only; secret data never leaves this function).
  await safe("certificates", async () => {
    const list = (await get("/api/v1/secrets?fieldSelector=type%3Dkubernetes.io%2Ftls&limit=500"))?.items || [];
    for (const s of list) {
      const ns = s.metadata?.namespace;
      if (!keep(ns) && !/^openshift-(ingress|config)$/.test(ns || "")) continue;
      const pem = s.data?.["tls.crt"];
      if (!pem) continue;
      let to;
      try { to = Date.parse(new X509Certificate(Buffer.from(pem, "base64")).validTo); } catch { continue; }
      const days = (to - now) / (24 * H);
      if (!(days < 30)) continue;
      out.push({ id: `cert:${ns}/${s.metadata.name}`, kind: "certificate", what: "certificate expires", namespace: ns, workload: s.metadata.name,
        title: `Certificate ${ns}/${s.metadata.name} ${days < 0 ? "has expired" : "expires"}`,
        detail: `valid until ${new Date(to).toISOString().slice(0, 10)}`,
        hours: Math.max(0, days * 24), base: 90, samples: 1,
        signals: [{ key: "cert", label: "certificate date", strength: "strong", text: `expires ${new Date(to).toISOString().slice(0, 10)}`, source: "TLS secret" }],
        advice: "Renew the certificate (cert-manager or the issuing CA) and update the secret" });
    }
  });

  // A rollout on the workload in the last 2 h (recent change).
  await safe("changes", async () => {
    const byNs = new Map();
    for (const p of out.filter((x) => ["memory", "restarts", "errors"].includes(x.kind) && x.namespace)) {
      if (!byNs.has(p.namespace)) byNs.set(p.namespace, ((await get(`/apis/apps/v1/namespaces/${p.namespace}/replicasets`).catch(() => null))?.items) || []);
      const owner = p.workload;
      const rs = byNs.get(p.namespace).filter((r) => (r.metadata?.ownerReferences || []).some((o) => o.name === owner || owner.startsWith(o.name)))
        .sort((a, b) => Date.parse(b.metadata.creationTimestamp) - Date.parse(a.metadata.creationTimestamp))[0];
      const at = rs ? Date.parse(rs.metadata.creationTimestamp) : NaN;
      if (Number.isFinite(at) && now - at < 2 * H && (rs.metadata?.annotations || {})["deployment.kubernetes.io/revision"] !== "1") {
        const img = rs.spec?.template?.spec?.containers?.[0]?.image || "";
        p.signals.push({ key: "change", label: "recent change", strength: "medium", weight: 10, text: `new rollout ${Math.round((now - at) / 60000)} min ago${img ? ` (${img.split("/").pop()})` : ""}`, source: "ReplicaSet history" });
        p.change = { at: new Date(at).toISOString(), image: img };
      }
    }
  });

  return { predictions: out, errors, at: new Date(now).toISOString() };
}

/* ───────────── correlation with history (hub) ───────────── */

const KIND_OF = { memory: /oom/i, storage: /pvc|volume|disk/i, restarts: /crash|backoff|restart/i, errors: /5xx|error|latency/i };

/**
 * Add what the incident history says: the same problem before (and the warning
 * sign it showed), an earlier fix that Git / Argo CD reset, and the callers.
 */
export function correlate(preds = [], { sessions = [], depends = {}, resetOf = null, now = Date.now() } = {}) {
  for (const p of preds) {
    const re = KIND_OF[p.kind];
    const past = re ? sessions.filter((s) => s.namespace === p.namespace && (s.target === p.workload || String(s.target || "").startsWith(p.workload) || String(s.signature || "").includes(`:${p.workload}`))
      && re.test(`${s.signal || ""} ${s.signature || ""} ${s.title || ""}`) && now - Date.parse(s.detectedAt || 0) < 90 * 24 * H) : [];
    if (past.length) {
      const nums = past.map((s) => s.incidentNumber).filter(Boolean).slice(0, 3);
      // Learned warning sign: how full memory was when each past incident started.
      const pct = past.map((s) => { const m = s.rca?.trend?.memorySeries || []; const lim = Number(s.remediation?.beforeMemory?.replace?.(/Mi$/, "")) || null; return m.length && lim ? Math.round((Math.max(...m.slice(-6).map(([, v]) => v)) / lim) * 100) : null; }).filter(Boolean);
      p.signals.push({ key: "history", label: `matches ${past.length} past incident${past.length === 1 ? "" : "s"}`, strength: past.length >= 2 ? "strong" : "medium", weight: past.length >= 2 ? 15 : 9,
        text: `same problem ${past.length}× in 90 days${nums.length ? ` (${nums.join(", ")})` : ""}${pct.length ? ` — memory was ~${Math.round(pct.reduce((a, b) => a + b, 0) / pct.length)}% of the limit before each` : ""}`, source: "incident history" });
      p.pastIncidents = past.slice(0, 5).map((s) => ({ id: s.id, number: s.incidentNumber || null, at: s.detectedAt, downtimeMin: s.resolvedAt ? Math.round((Date.parse(s.resolvedAt) - Date.parse(s.detectedAt)) / 60000) : null }));
      const latest = [...past].sort((a, b) => Date.parse(b.detectedAt || 0) - Date.parse(a.detectedAt || 0))[0];
      const reset = resetOf ? resetOf(latest) : null;
      if (reset) p.signals.push({ key: "gitops", label: "Argo CD may undo the fix", strength: "medium", weight: 8, text: String(reset).slice(0, 200), source: "change history · Git" });
    }
    const dep = depends[p.id];
    if (dep?.callers?.length) {
      p.callers = dep.callers.map((c) => c.name || c).slice(0, 8);
      p.signals.push({ key: "graph", label: `knowledge graph: ${dep.callers.length} caller${dep.callers.length === 1 ? "" : "s"}`, strength: "info", weight: 0, text: `${p.callers.join(", ")} call it and would fail with it`, source: "knowledge graph" });
    }
    p.confidence = confidenceOf({ r2: p.r2, samples: p.samples, base: p.base, signals: p.signals });
    p.window = windowOf(p.hours);
    p.eta = fmtEta(p.hours);
    p.etaAt = p.hours != null ? new Date(now + p.hours * H).toISOString() : null;
  }
  return preds.sort((a, b) => (a.hours ?? 1e9) - (b.hours ?? 1e9) || b.confidence - a.confidence);
}

/** What happens if nothing is done, in plain words. */
export function ifNothing(p) {
  const callers = p.callers?.length ? ` → ${p.callers.length} service${p.callers.length === 1 ? "" : "s"} that call it fail (${p.callers.slice(0, 3).join(", ")})` : "";
  const cost = p.pastIncidents?.some((x) => x.downtimeMin) ? ` Past incidents cost ${p.pastIncidents.reduce((a, x) => a + (x.downtimeMin || 0), 0)} min in total.` : "";
  const t = { memory: `the container is killed (OOMKilled) and restarts${callers}.`, storage: `the volume is full: writes fail and the database or app stops${callers}.`, restarts: `the pod goes into CrashLoopBackOff and stops serving${callers}.`, errors: `more users get errors; the error budget burns${callers}.`, alert: "the alert fires and pages the on-call team.", capacity: "if a worker node fails, some pods cannot be rescheduled and stay Pending.", certificate: `clients reject the connection (certificate expired).` }[p.kind];
  return `${t || "the problem happens."}${cost}`;
}

/** Counts for the tabs and the Needs you link line. */
export function summarize(preds = []) {
  const soon = preds.filter(isSoon);
  const byWindow = { hour: 0, h6: 0, h24: 0, later: 0 };
  for (const p of preds) byWindow[p.window || windowOf(p.hours)]++;
  const byKind = {};
  for (const p of preds) byKind[p.kind] = (byKind[p.kind] || 0) + 1;
  return { all: preds.length, soon: soon.length, byWindow, byKind };
}

/* ───────────── outcomes: snooze, not a problem, prevented, came true ───────────── */

/** Accuracy from issued predictions and what happened after. */
export function accuracy(state = {}, sessions = [], now = Date.now()) {
  const issued = Object.values(state.issued || {});
  let right = 0, wrong = 0, open = 0;
  for (const i of issued) {
    if (state.prevented?.[i.id]) continue;
    if (state.dismissed?.[i.id]) { wrong++; continue; }
    const came = sessions.some((s) => s.namespace === i.namespace && (KIND_OF[i.kind]?.test(`${s.signal || ""} ${s.signature || ""}`)) && String(s.target || s.signature || "").includes(i.workload) && Date.parse(s.detectedAt || 0) >= Date.parse(i.at) && Date.parse(s.detectedAt || 0) <= Date.parse(i.etaAt || i.at) + 2 * H && !s.predicted);
    if (came) right++;
    else if (Date.parse(i.etaAt || i.at) + 2 * H < now) wrong++;
    else open++;
  }
  const week = now - 7 * 24 * H;
  return {
    right, wrong, open, rated: right + wrong, pct: right + wrong ? Math.round((right / (right + wrong)) * 100) : null,
    prevented: Object.values(state.prevented || {}).length,
    preventedWeek: Object.values(state.prevented || {}).filter((x) => Date.parse(x.at) >= week).length,
    notAProblem: Object.values(state.dismissed || {}).length,
  };
}
