/**
 * Pre-deployment checks: catch a broken change before it rolls out.
 *
 *   image      the image exists in its registry (OCI distribution API, anonymous
 *              or with a mounted pull secret; OpenShift's internal registry is
 *              read through ImageStreamTags)
 *   memory     the new memory limit is not below the workload's measured peak,
 *              with a safe value (peak + 25 %, rounded up to 32 Mi)
 *   probes     every probe's port is a port the container declares
 *   replicas   a tier-1 workload keeps 2+ replicas
 *   latest     the image tag is pinned (not 'latest')
 *   peak       not inside peak hours
 *
 * Each check: pass | fail | warn | unknown. A check that cannot run (registry
 * unreachable, no Prometheus) is "unknown" and never blocks. Mode: off | warn
 * (report, never block) | enforce (a failing check holds the change).
 * Pure apart from the injected fetch / ImageStreamTag / Prometheus readers.
 */
import { inPeak } from "./change-risk.js";

export const CHECKS = [
  { id: "image", label: "Image exists in the registry" },
  { id: "memory", label: "Memory limit not below measured peak" },
  { id: "probes", label: "Probe ports match the container" },
  { id: "replicas", label: "Tier-1 services keep 2+ replicas" },
  { id: "latest", label: "No image tag 'latest'" },
  { id: "peak", label: "Not during peak hours" },
];
export const DEFAULT_SETTINGS = { mode: process.env.PRECHECK_MODE || "warn", namespaces: [], checks: Object.fromEntries(CHECKS.map((c) => [c.id, true])), pending: null };

/* ───────────── image references ───────────── */

/** "redis:alpine" → { registry: "registry-1.docker.io", repo: "library/redis", tag: "alpine" }. */
export function parseImage(ref = "") {
  let s = String(ref).trim();
  let digest = null;
  const at = s.indexOf("@");
  if (at > 0) { digest = s.slice(at + 1); s = s.slice(0, at); }
  const slash = s.indexOf("/");
  const first = slash > 0 ? s.slice(0, slash) : "";
  const hasRegistry = slash > 0 && (first.includes(".") || first.includes(":") || first === "localhost");
  let registry = hasRegistry ? first : "docker.io";
  let path = hasRegistry ? s.slice(slash + 1) : s;
  let tag = null;
  const colon = path.lastIndexOf(":");
  if (colon > path.lastIndexOf("/")) { tag = path.slice(colon + 1); path = path.slice(0, colon); }
  if (!tag && !digest) tag = "latest";
  if (registry === "docker.io" || registry === "index.docker.io") { registry = "registry-1.docker.io"; if (!path.includes("/")) path = `library/${path}`; }
  return { registry, repo: path, tag, digest, ref: String(ref) };
}
const INTERNAL = /^image-registry\.openshift-image-registry\.svc(:\d+)?$|^default-route-openshift-image-registry\./;

/** Basic credentials for a registry from a .dockerconfigjson object. */
export function credsFor(dockerConfig, registry) {
  const auths = dockerConfig?.auths || {};
  const keys = [registry, `https://${registry}`, registry === "registry-1.docker.io" ? "https://index.docker.io/v1/" : null, registry === "registry-1.docker.io" ? "docker.io" : null].filter(Boolean);
  for (const k of keys) {
    const a = auths[k];
    if (!a) continue;
    if (a.auth) return a.auth;
    if (a.username) return Buffer.from(`${a.username}:${a.password || ""}`).toString("base64");
  }
  return null;
}

const ACCEPT = ["application/vnd.oci.image.index.v1+json", "application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json", "application/vnd.docker.distribution.manifest.v2+json"].join(", ");

/**
 * Does the image exist? deps: { fetchImpl, dockerConfig, istag(ns, name, tag), namespace, timeoutMs }.
 * → { status: pass|fail|unknown, detail }
 */
export async function imageExists(ref, { fetchImpl = fetch, dockerConfig = null, istag = null, namespace = null, timeoutMs = 3500 } = {}) {
  const im = parseImage(ref);
  if (!im.repo) return { status: "unknown", detail: "no image in the change" };
  if (INTERNAL.test(im.registry)) {
    if (!istag) return { status: "unknown", detail: "internal registry: ImageStream lookup not available" };
    const [isNs, isName] = im.repo.includes("/") ? im.repo.split("/") : [namespace, im.repo];
    try {
      const ok = await istag(isNs, isName, im.tag || "latest");
      return ok ? { status: "pass", detail: `ImageStreamTag ${isNs}/${isName}:${im.tag} exists` } : { status: "fail", detail: `ImageStreamTag ${isNs}/${isName}:${im.tag} not found` };
    } catch (e) { return { status: "unknown", detail: `ImageStream lookup failed: ${e.message}` }; }
  }
  const url = `https://${im.registry}/v2/${im.repo}/manifests/${im.digest || im.tag}`;
  const basic = credsFor(dockerConfig, im.registry);
  const call = async (u, headers, method = "HEAD") => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try { return await fetchImpl(u, { method, headers, signal: ctl.signal }); } finally { clearTimeout(t); }
  };
  try {
    let r = await call(url, { Accept: ACCEPT, ...(basic ? { Authorization: `Basic ${basic}` } : {}) });
    if (r.status === 401) {
      // Token flow: WWW-Authenticate: Bearer realm="…",service="…",scope="…"
      const h = r.headers.get("www-authenticate") || "";
      const p = Object.fromEntries([...h.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      if (/^bearer/i.test(h) && p.realm) {
        const q = new URLSearchParams({ ...(p.service ? { service: p.service } : {}), scope: p.scope || `repository:${im.repo}:pull` });
        const tr = await call(`${p.realm}?${q}`, basic ? { Authorization: `Basic ${basic}` } : {}, "GET");
        const tok = tr.ok ? (await tr.json().catch(() => ({}))) : {};
        const bearer = tok.token || tok.access_token;
        if (bearer) r = await call(url, { Accept: ACCEPT, Authorization: `Bearer ${bearer}` });
      }
    }
    if (r.status === 200) return { status: "pass", detail: `${im.ref} found in ${im.registry}` };
    if (r.status === 404) return { status: "fail", detail: `${im.ref}: manifest unknown (registry answered 404)` };
    if (r.status === 401 || r.status === 403) {
      // Many registries answer 401 for a repository that does not exist; without credentials we cannot tell.
      return { status: "unknown", detail: `${im.registry} refused anonymous access (${r.status}) — mount a pull secret to check private images` };
    }
    return { status: "unknown", detail: `${im.registry} answered ${r.status}` };
  } catch (e) {
    return { status: "unknown", detail: `${im.registry} not reachable from the hub (${e.name === "AbortError" ? "timed out" : e.message})` };
  }
}

/* ───────────── workload checks ───────────── */

export function parseMi(q) {
  const m = /^(\d+(?:\.\d+)?)\s*(Ki|Mi|Gi|Ti|K|M|G|T|)?$/.exec(String(q ?? "").trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  const f = { "": 1 / 1048576, Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1048576, K: 1e3 / 1048576, M: 1e6 / 1048576, G: 1e9 / 1048576, T: 1e12 / 1048576 }[m[2] || ""];
  return Math.round(n * f);
}
/** Peak + 25 %, rounded up to a 32 Mi step. */
export const safeLimit = (peakMi) => `${Math.ceil((peakMi * 1.25) / 32) * 32}Mi`;

export function memoryCheck(limit, peakMi, { quotaMi = null } = {}) {
  const lim = parseMi(limit);
  if (lim == null) return { status: "warn", detail: "no memory limit on the container" };
  if (peakMi == null) return { status: "unknown", detail: `limit ${limit}; no usage history (Prometheus not available)` };
  if (lim < peakMi) {
    const safe = safeLimit(peakMi);
    const capped = quotaMi && parseMi(safe) > quotaMi ? `; the namespace quota allows at most ${quotaMi}Mi` : "";
    return { status: "fail", detail: `${limit} is below the 7-day peak (${peakMi}Mi) — safe value ${safe} (peak + 25%)${capped}`, safe };
  }
  if (lim < peakMi * 1.1) return { status: "warn", detail: `${limit} leaves under 10% headroom over the 7-day peak (${peakMi}Mi)`, safe: safeLimit(peakMi) };
  return { status: "pass", detail: `${limit} vs 7-day peak ${peakMi}Mi` };
}

/** Every probe port is declared by its container (a named port must exist; a number must be listed). */
export function probeCheck(podSpec = {}) {
  const issues = [];
  let probes = 0, undeclared = 0;
  for (const c of podSpec.containers || []) {
    const ports = (c.ports || []);
    for (const kind of ["readinessProbe", "livenessProbe", "startupProbe"]) {
      const p = c[kind];
      if (!p) continue;
      const port = p.httpGet?.port ?? p.tcpSocket?.port ?? p.grpc?.port;
      if (port == null) continue;
      probes++;
      if (!ports.length) { undeclared++; continue; }
      const ok = typeof port === "string" && !/^\d+$/.test(port) ? ports.some((x) => x.name === port) : ports.some((x) => x.containerPort === Number(port));
      if (!ok) issues.push(`${c.name} ${kind.replace("Probe", "")} probe uses port ${port}; the container declares ${ports.map((x) => x.containerPort + (x.name ? ` (${x.name})` : "")).join(", ")}`);
    }
  }
  if (issues.length) return { status: "fail", detail: issues.join("; ") };
  if (!probes) return { status: "warn", detail: "no probes: traffic reaches pods before they are ready" };
  if (undeclared === probes) return { status: "unknown", detail: "the container lists no ports, so probe ports cannot be compared" };
  return { status: "pass", detail: `${probes} probe${probes === 1 ? "" : "s"} on declared ports` };
}

/* ───────────── the evaluation ───────────── */

/**
 * input: { image, imageChanged, podSpec, replicas, tier, memoryLimit, memoryChanged, peakMi, quotaMi, at, imageResult }
 * settings: { mode, checks }
 * → { verdict: allow|warn|hold, checks: [{ id, label, status, detail }], fails, safeMemory, todo: [] }
 */
export function evaluate(input = {}, settings = DEFAULT_SETTINGS) {
  const on = (id) => settings.checks?.[id] !== false;
  const rows = [];
  const add = (id, r) => { if (on(id) && r) rows.push({ id, label: CHECKS.find((c) => c.id === id).label, ...r }); };
  add("image", input.imageResult || (input.image ? { status: "unknown", detail: "not checked" } : null));
  add("memory", input.memoryLimit !== undefined ? memoryCheck(input.memoryLimit, input.peakMi, { quotaMi: input.quotaMi }) : null);
  add("probes", input.podSpec ? probeCheck(input.podSpec) : null);
  if (input.tier === 1) add("replicas", (input.replicas ?? 1) < 2 ? { status: "warn", detail: `${input.replicas ?? 1} replica — any failed start is an outage` } : { status: "pass", detail: `${input.replicas} replicas` });
  if (input.image) add("latest", /:latest$|^[^:@]+$/.test(String(input.image).split("/").pop()) ? { status: "warn", detail: "tag 'latest': the version deployed is not pinned" } : { status: "pass", detail: "tag pinned" });
  add("peak", inPeak(input.at ? new Date(input.at) : new Date()) ? { status: "warn", detail: "inside peak hours" } : { status: "pass", detail: "outside peak hours" });
  const fails = rows.filter((r) => r.status === "fail");
  const verdict = settings.mode === "off" ? "allow" : fails.length ? (settings.mode === "enforce" ? "hold" : "warn") : rows.some((r) => r.status === "warn") ? "warn" : "allow";
  const todo = [];
  const img = rows.find((r) => r.id === "image" && r.status === "fail");
  if (img) todo.push(input.previousImage ? `Fix the image in the pipeline — the last image that ran is ${input.previousImage}` : "Fix the image name or tag in the pipeline");
  const mem = rows.find((r) => r.id === "memory" && (r.status === "fail" || r.status === "warn") && r.safe);
  if (mem) todo.push(`Keep the memory limit at ${mem.safe} or more (measured peak + 25%)`);
  const pr = rows.find((r) => r.id === "probes" && r.status === "fail");
  if (pr) todo.push("Point the probe at a port the container listens on");
  if (rows.find((r) => r.id === "replicas" && r.status === "warn")) todo.push("Run 2 or more replicas so one failed start is not an outage");
  if (fails.length) todo.push("Re-run the pipeline — it is checked again automatically");
  return { verdict, mode: settings.mode, checks: rows, fails: fails.map((f) => f.id), safeMemory: mem?.safe || null, todo };
}

/** One line per failing check, for an admission warning or denial (each under 300 characters). */
export function messages(result, { workload } = {}) {
  return result.checks.filter((c) => c.status === "fail" || (result.verdict !== "hold" && c.status === "warn" && c.id === "memory"))
    .map((c) => `TCS Agentic AI pre-check${workload ? ` (${workload})` : ""}: ${c.status === "fail" ? "✗" : "!"} ${c.detail}`.slice(0, 290));
}
