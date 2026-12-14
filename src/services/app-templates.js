// Bring your own templates — the pure engine.
//
// A platform team's approved templates (Helm charts, OpenShift Templates,
// Kustomize bases) are the contract for HOW an application is deployed. The
// requirement document supplies WHAT: image, port, replicas, environment,
// resources, who calls whom. The AI (or the deterministic table reader) only
// ever fills VALUES the template's own schema declares; it never writes YAML,
// never adds an object or a field the template does not render, and never
// touches a security setting — those live in the template.
//
// Everything here is pure: no network, no cluster, no binaries. Rendering
// (helm / kustomize) lives in app-template-render.js; the catalog and runs in
// app-template-catalog.js and app-template-runs.js.

import yaml from "js-yaml";
import crypto from "node:crypto";
import AjvMod from "ajv";
import { kindPath } from "./deploy-verifier.js";

const Ajv = AjvMod.default || AjvMod;

export const TEMPLATE_TYPES = { helm: "Helm chart", openshift: "OpenShift Template", kustomize: "Kustomize base", builtin: "Built in" };
export const META_FILE = "tcs-template.yaml";

/* ───────────────────────────── small helpers ───────────────────────────── */

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function getPath(obj, path) {
  let cur = obj;
  for (const k of String(path).split(".")) { if (!isObj(cur) && !Array.isArray(cur)) return undefined; cur = cur[k]; }
  return cur;
}
export function setPath(obj, path, value) {
  const keys = String(path).split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) { if (!isObj(cur[keys[i]])) cur[keys[i]] = {}; cur = cur[keys[i]]; }
  cur[keys[keys.length - 1]] = value;
  return obj;
}
export function unsetPath(obj, path) {
  const keys = String(path).split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) { if (!isObj(cur[keys[i]])) return obj; cur = cur[keys[i]]; }
  delete cur[keys[keys.length - 1]];
  // prune empty parents
  for (let n = keys.length - 1; n > 0; n--) {
    const parent = keys.slice(0, n).join(".");
    const v = getPath(obj, parent);
    if (isObj(v) && Object.keys(v).length === 0) unsetPath(obj, parent); else break;
  }
  return obj;
}
export function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return clone(over === undefined ? base : over);
  const out = clone(base);
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : clone(v);
  return out;
}
/** Leaf paths of a plain object ("a.b.c"), arrays are leaves. */
export function leafPaths(obj, prefix = "", out = []) {
  if (!isObj(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isObj(v) && Object.keys(v).length) leafPaths(v, p, out); else out.push(p);
  }
  return out;
}
/** Stable JSON: object keys sorted, so the same values always give the same bytes. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const globRe = (g) => new RegExp("^" + String(g).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i");
export function cmpSemver(a, b) {
  const pa = String(a).split(/[-+]/)[0].split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[-+]/)[0].split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  const ra = /-/.test(a), rb = /-/.test(b); // a pre-release sorts before its release
  return ra === rb ? String(a).localeCompare(String(b)) : ra ? -1 : 1;
}

/* ───────────────────────── discovery and parsing ───────────────────────── */

function loadYaml(text) { try { return yaml.load(text); } catch { return undefined; } }
function loadAllYaml(text) { try { return yaml.loadAll(text).filter(Boolean); } catch { return []; } }
const isTemplateObj = (d) => isObj(d) && d.kind === "Template" && Array.isArray(d.objects);

/**
 * Find the templates in a repository tree. `files` is { "path/in/repo": text }.
 * A template is: a directory with Chart.yaml (Helm), a directory with
 * kustomization.yaml AND tcs-template.yaml (Kustomize — a base without the
 * metadata file is just a base), or a YAML file holding kind: Template.
 * Returns [{ root, type, files: { relPath: text } }].
 */
export function discoverTemplates(files) {
  const paths = Object.keys(files);
  const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const under = (root) => paths.filter((p) => (root ? p.startsWith(root + "/") : true));
  const rel = (root, p) => (root ? p.slice(root.length + 1) : p);
  const out = [];
  const helmRoots = paths.filter((p) => /(^|\/)Chart\.ya?ml$/.test(p)).map(dirOf)
    // a vendored subchart (…/charts/<name>/Chart.yaml) belongs to its parent
    .filter((d, _, all) => !all.some((o) => o !== d && d.startsWith(o ? o + "/charts/" : "charts/")));
  const claimed = new Set();
  for (const root of helmRoots) {
    const f = {};
    for (const p of under(root)) { f[rel(root, p)] = files[p]; claimed.add(p); }
    out.push({ root, type: "helm", files: f });
  }
  const kRoots = paths.filter((p) => /(^|\/)kustomization\.ya?ml$/.test(p)).map(dirOf)
    .filter((d) => paths.includes(d ? `${d}/${META_FILE}` : META_FILE))
    .filter((d) => !helmRoots.some((h) => d === h || d.startsWith(h + "/")));
  for (const root of kRoots) {
    const f = {};
    for (const p of under(root)) { if (claimed.has(p)) continue; f[rel(root, p)] = files[p]; claimed.add(p); }
    out.push({ root, type: "kustomize", files: f });
  }
  for (const p of paths) {
    if (claimed.has(p) || !/\.(ya?ml|json)$/i.test(p) || p.endsWith(META_FILE)) continue;
    const text = files[p];
    if (typeof text !== "string" || !/kind:\s*["']?Template\b|"kind"\s*:\s*"Template"/.test(text)) continue;
    if (loadAllYaml(text).some(isTemplateObj)) {
      const f = { [p.split("/").pop()]: text };
      // A sibling "<file>.tcs-template.yaml" or a tcs-template.yaml in a
      // directory holding only this template carries the metadata.
      const side = p.replace(/\.(ya?ml|json)$/i, "") + "." + META_FILE;
      if (files[side]) f[META_FILE] = files[side];
      out.push({ root: p, type: "openshift", files: f });
    }
  }
  return out;
}

/** Infer the match rules from a template's name when its owner declared none. */
export function inferMatch(name) {
  const n = String(name || "").toLowerCase();
  const m = { roles: [], protocols: [], images: [], inferred: true };
  for (const db of ["redis", "postgres", "postgresql", "mysql", "mariadb", "mongo", "mongodb", "kafka", "rabbitmq", "memcached", "elasticsearch"]) {
    if (n.includes(db)) { m.images.push(`*${db === "postgresql" ? "postgres" : db}*`); m.roles.push("database"); }
  }
  if (/grpc/.test(n)) { m.protocols.push("grpc"); m.roles.push("app"); }
  if (/web|http|frontend|ui\b|nginx|static/.test(n)) { m.protocols.push("http"); m.roles.push("frontend"); }
  if (/api|backend|service/.test(n) && !m.roles.length) { m.roles.push("app"); }
  if (/batch|job|cron/.test(n)) m.roles.push("job");
  m.roles = [...new Set(m.roles)]; m.protocols = [...new Set(m.protocols)]; m.images = [...new Set(m.images)];
  return m;
}

function openshiftSchema(tpl) {
  const props = {}, required = [], defaults = {};
  for (const p of tpl.parameters || []) {
    if (!p?.name) continue;
    props[p.name] = { type: "string", ...(p.description ? { description: String(p.description) } : {}), ...(p.displayName ? { title: String(p.displayName) } : {}) };
    if (p.generate === "expression") props[p.name]["x-generated"] = String(p.from || "[a-zA-Z0-9]{16}");
    if (p.value != null) { props[p.name].default = String(p.value); defaults[p.name] = String(p.value); }
    if (p.required && p.value == null && p.generate !== "expression") required.push(p.name);
  }
  return { schema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", additionalProperties: false, properties: props, ...(required.length ? { required } : {}) }, defaults };
}

function schemaDefaults(schema, prefix = "", out = {}) {
  if (!isObj(schema?.properties)) return out;
  for (const [k, s] of Object.entries(schema.properties)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (s && s.default !== undefined) setPath(out, p, clone(s.default));
    else if (s?.type === "object") schemaDefaults(s, p, out);
  }
  return out;
}

/**
 * Parse a discovered template into its catalog form.
 * { name, version, type, description, owner, match, valuesMap, schema, defaults,
 *   kustomize?, readme?, problems[] }
 */
export function parseTemplate({ type, files, root = "" }) {
  const problems = [];
  const meta = files[META_FILE] ? loadYaml(files[META_FILE]) || {} : {};
  if (files[META_FILE] && !isObj(meta)) problems.push(`${META_FILE} is not valid YAML`);
  const M = isObj(meta) ? (isObj(meta.metadata) ? { ...meta, ...meta.metadata } : meta) : {};
  let name, version, description, owner, schema = null, defaults = {}, kustomize = null, annotations = {};
  if (type === "helm") {
    const chart = loadYaml(files["Chart.yaml"] || files["Chart.yml"] || "") || {};
    name = chart.name; version = chart.version; description = chart.description; annotations = chart.annotations || {};
    owner = annotations["tcs.io/owner"] || (Array.isArray(chart.maintainers) && chart.maintainers[0]?.name) || null;
    defaults = isObj(loadYaml(files["values.yaml"] || "")) ? loadYaml(files["values.yaml"]) : {};
    if (files["values.schema.json"]) {
      try { schema = JSON.parse(files["values.schema.json"]); } catch (e) { problems.push(`values.schema.json is not valid JSON: ${e.message}`); }
    } else problems.push("No values.schema.json — without a schema any value could be set, so the chart cannot be approved");
    const deps = Array.isArray(chart.dependencies) ? chart.dependencies : [];
    for (const d of deps) {
      const vendored = Object.keys(files).some((p) => p.startsWith(`charts/${d.name}/`) || new RegExp(`^charts/${d.name}-[^/]+\\.tgz$`).test(p));
      if (!vendored) problems.push(`Dependency ${d.name} is not vendored under charts/ — templates render offline, run "helm dependency update" and commit charts/`);
    }
  } else if (type === "openshift") {
    const fname = Object.keys(files).find((p) => p !== META_FILE);
    const tpl = loadAllYaml(files[fname] || "").find(isTemplateObj);
    if (!tpl) { problems.push("No kind: Template object found"); return { type, root, name: fname, version: "0.0.0", problems, schema: null, defaults: {} }; }
    annotations = tpl.metadata?.annotations || {};
    name = tpl.metadata?.name; description = annotations.description || annotations["openshift.io/display-name"];
    version = annotations["tcs.io/version"] || annotations["template.openshift.io/version"] || tpl.metadata?.labels?.["app.kubernetes.io/version"] || null;
    owner = annotations["tcs.io/owner"] || annotations["openshift.io/provider-display-name"] || null;
    ({ schema, defaults } = openshiftSchema(tpl));
  } else if (type === "kustomize") {
    const k = loadYaml(files["kustomization.yaml"] || files["kustomization.yml"] || "") || {};
    schema = isObj(M.schema) ? M.schema : null;
    if (!schema) problems.push(`${META_FILE} declares no schema — the values a Kustomize base accepts must be declared`);
    defaults = schema ? schemaDefaults(schema) : {};
    kustomize = isObj(M.kustomize) ? M.kustomize : {};
    const remote = [...(k.resources || []), ...(k.bases || []), ...(k.components || [])].filter((r) => /^(https?:|git@|github\.com\/|ssh:)/i.test(String(r)));
    if (remote.length) problems.push(`Remote resources are not allowed (${remote.join(", ")}) — templates render offline from the reviewed commit`);
    if (k.helmCharts) problems.push("helmCharts inside a kustomization is not allowed — publish the chart as a Helm template instead");
  }
  name = M.name || name; version = String(M.version || version || "0.0.0"); description = M.description || description || "";
  owner = M.owner || owner || null;
  if (!name) problems.push("The template has no name");
  if (!/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) problems.push(`Version "${version}" is not semantic (x.y.z)`);
  let match = isObj(M.match) ? { roles: [].concat(M.match.roles || []), protocols: [].concat(M.match.protocols || []).map((p) => String(p).toLowerCase()), images: [].concat(M.match.images || []), ...(M.match.exposed !== undefined ? { exposed: !!M.match.exposed } : {}), ...(M.match.storage !== undefined ? { storage: !!M.match.storage } : {}), priority: Number(M.match.priority) || 0 } : null;
  if (!match && annotations["tcs.io/match-roles"]) match = { roles: String(annotations["tcs.io/match-roles"]).split(","), protocols: String(annotations["tcs.io/match-protocols"] || "").split(",").filter(Boolean), images: String(annotations["tcs.io/match-images"] || "").split(",").filter(Boolean), priority: 0 };
  if (!match) match = inferMatch(name);
  match.roles = (match.roles || []).map((r) => String(r).trim().toLowerCase()).filter(Boolean);
  match.protocols = (match.protocols || []).map((r) => String(r).trim().toLowerCase()).filter(Boolean);
  match.images = (match.images || []).map((r) => String(r).trim()).filter(Boolean);
  const valuesMap = isObj(M.values) ? M.values : isObj(M.valuesMap) ? M.valuesMap : {};
  const readme = files["README.md"] || files["readme.md"] || null;
  return { type, root, name: String(name || "").trim(), version, description: String(description).slice(0, 300), owner, match, valuesMap, schema, defaults, ...(kustomize ? { kustomize } : {}), readme: readme ? String(readme).slice(0, 8000) : null, problems };
}

/** Digest of a template's files: content changes under the same version are caught. */
export function filesDigest(files) {
  return "sha256:" + sha256(Object.keys(files).sort().map((p) => `${p}\n${typeof files[p] === "string" ? files[p] : files[p]?.b64 || ""}`).join("\n\u0000\n"));
}

/* ───────────────────────────── schema walking ───────────────────────────── */

/** The schema node at a dotted path (properties only), or undefined. */
export function schemaAt(schema, path) {
  let s = schema;
  for (const k of String(path).split(".")) {
    if (!isObj(s)) return undefined;
    if (isObj(s.properties) && s.properties[k]) { s = s.properties[k]; continue; }
    if (isObj(s.additionalProperties)) { s = s.additionalProperties; continue; }
    return undefined;
  }
  return s;
}

const SECURITY_KEYS = /^(securityContext|podSecurityContext|containerSecurityContext|privileged|hostNetwork|hostPID|hostIPC|hostPath|runAsUser|runAsGroup|runAsNonRoot|fsGroup|capabilities|allowPrivilegeEscalation|seccompProfile|readOnlyRootFilesystem|serviceAccountName|automountServiceAccountToken)$/;
/** Schema paths that would let a value change a security setting. */
export function securityPaths(schema, prefix = "", out = []) {
  if (!isObj(schema?.properties)) return out;
  for (const [k, s] of Object.entries(schema.properties)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (SECURITY_KEYS.test(k)) out.push(p);
    else if (isObj(s)) securityPaths(s, p, out);
  }
  return out;
}
export const isSecurityPath = (path) => String(path).split(".").some((k) => SECURITY_KEYS.test(k));

/* ───────────────────────────── tier matching ───────────────────────────── */

export const PROTO_LABEL = { grpc: "gRPC", http: "HTTP", tcp: "TCP" };
export function tierProtocol(tier) {
  const p = String(tier?.protocol || "").toLowerCase();
  const probe = `${tier?.probes?.liveness?.type || ""} ${tier?.probes?.readiness?.type || ""}`.toLowerCase();
  if (p.includes("grpc") || probe.includes("grpc")) return "grpc";
  if (p.includes("http")) return "http";
  if (tier?.expose || tier?.probes?.liveness?.type === "http" || tier?.probes?.readiness?.type === "http") return "http";
  return "tcp";
}

/**
 * Pick the approved template for a tier. Image beats protocol beats role; a
 * declared exposed/storage requirement that the tier contradicts disqualifies.
 * Returns { template|null, by, reason, score, candidates: [{ id, score, by }] }.
 */
export function matchTier(tier, templates) {
  const proto = tierProtocol(tier);
  const role = String(tier?.role || "app").toLowerCase();
  const image = String(tier?.image || "");
  const imageName = image.split("/").pop();
  const scored = [];
  for (const t of templates) {
    const m = t.match || {};
    if (m.exposed !== undefined && !!tier.expose !== m.exposed) continue;
    if (m.storage !== undefined && !!tier.storage !== m.storage) continue;
    // A template for a network service does not fit a tier that listens on nothing.
    // …nor one that speaks a different protocol.
    if ((m.protocols || []).length && (!tier.port || !m.protocols.includes(proto))) continue;
    let score = 0, by = null;
    if ((m.images || []).some((g) => globRe(g).test(image) || globRe(g).test(imageName))) { score += 100; by = by || "image"; }
    if ((m.protocols || []).includes(proto)) { score += 40; by = by || "protocol"; }
    if ((m.roles || []).includes(role)) { score += 30; by = by || "role"; }
    if (m.exposed !== undefined) score += 10;
    if (m.storage !== undefined) score += 10;
    if (score >= 30) scored.push({ t, score: score + (Number(m.priority) || 0), by });
  }
  scored.sort((a, b) => b.score - a.score || cmpSemver(b.t.version, a.t.version) || a.t.name.localeCompare(b.t.name));
  const best = scored[0];
  const candidates = scored.slice(0, 5).map((s) => ({ id: `${s.t.name}@${s.t.version}`, score: s.score, by: s.by }));
  if (!best) {
    return { template: null, by: null, score: 0, candidates, reason: `No approved template fits ${/^[aeiou]/.test(tier?.expose ? "exposed" : role) ? "an" : "a"} ${tier?.expose ? "exposed " : ""}${role} ${PROTO_LABEL[proto]} tier — the built-in generator builds it` };
  }
  const why = best.by === "image" ? `image ${imageName || image}` : best.by === "protocol" ? `${PROTO_LABEL[proto]} protocol` : `role ${role}`;
  return { template: best.t, by: best.by, score: best.score, candidates, reason: `Matched by ${why}${scored.length > 1 ? ` · ${scored.length - 1} other candidate${scored.length > 2 ? "s" : ""}` : ""}` };
}

/** Newest approved version per template name — a stable release wins over a pre-release. */
export function latestApproved(catalog) {
  const by = new Map();
  const pre = (v) => /-/.test(String(v));
  for (const t of catalog || []) {
    if (t.state !== "approved") continue;
    const cur = by.get(t.name);
    if (!cur || (pre(cur.version) && !pre(t.version)) || (pre(cur.version) === pre(t.version) && cmpSemver(t.version, cur.version) > 0)) by.set(t.name, t);
  }
  return [...by.values()];
}

/* ─────────────────────────── values for a tier ─────────────────────────── */

// Where each fact from the document goes, by convention. The first path the
// template's schema declares wins; a template overrides with `values:` in
// tcs-template.yaml ({ "<values path>": "<fact>" }).
const CONVENTIONS = {
  fullname: ["fullnameOverride", "NAME", "APPLICATION_NAME", "APP_NAME", "SERVICE_NAME", "DATABASE_SERVICE_NAME"],
  image: ["image", "IMAGE", "APPLICATION_IMAGE", "IMAGE_NAME"],
  imageRepository: ["image.repository"],
  imageTag: ["image.tag"],
  replicas: ["replicas", "replicaCount", "REPLICAS"],
  minReplicas: ["autoscaling.minReplicas", "MIN_REPLICAS"],
  maxReplicas: ["autoscaling.maxReplicas", "MAX_REPLICAS"],
  autoscaling: ["autoscaling.enabled"],
  port: ["port", "service.port", "containerPort", "PORT", "CONTAINER_PORT"],
  env: ["env", "extraEnv", "environment"],
  secretEnv: ["secretEnv", "envFromSecret"],
  passwordSecret: ["auth.existingSecret", "existingSecret", "auth.secretName"],
  cpuRequest: ["resources.requests.cpu", "CPU_REQUEST"],
  cpuLimit: ["resources.limits.cpu", "CPU_LIMIT"],
  memoryRequest: ["resources.requests.memory", "MEMORY_REQUEST"],
  memoryLimit: ["resources.limits.memory", "MEMORY_LIMIT"],
  storageSize: ["persistence.size", "storage.size", "VOLUME_CAPACITY", "STORAGE_SIZE"],
  storageClass: ["persistence.storageClass", "storage.storageClass", "STORAGE_CLASS"],
  expose: ["route.enabled", "expose", "ingress.enabled"],
  hostname: ["route.host", "ingress.host", "HOSTNAME", "APPLICATION_DOMAIN"],
  callers: ["networkPolicy.from", "allowFrom"],
  namespace: ["NAMESPACE"],
  partOf: ["partOf", "APP_PART_OF"],
};

const ROLE_RESOURCES = {
  database: { cpuRequest: "250m", memoryRequest: "512Mi", cpuLimit: "1", memoryLimit: "2Gi" },
  frontend: { cpuRequest: "50m", memoryRequest: "64Mi", cpuLimit: "200m", memoryLimit: "256Mi" },
  app: { cpuRequest: "100m", memoryRequest: "256Mi", cpuLimit: "500m", memoryLimit: "1Gi" },
};

/** The facts the document states about a tier, each with where it was read. */
export function tierFacts(tier, ais = {}) {
  const f = [];
  const add = (key, value, note) => { if (value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length) && !(isObj(value) && !Object.keys(value).length)) f.push({ key, value, note }); };
  add("fullname", tier.name, `tier name — the Service answers as ${tier.name}`);
  if (tier.image) {
    add("image", tier.image, "Tier table · image");
    const at = tier.image.lastIndexOf(":"), slash = tier.image.lastIndexOf("/");
    if (tier.image.includes("@")) { add("imageRepository", tier.image.split("@")[0], "Tier table · image"); add("imageTag", "@" + tier.image.split("@")[1], "Tier table · image digest"); }
    else if (at > slash) { add("imageRepository", tier.image.slice(0, at), "Tier table · image"); add("imageTag", tier.image.slice(at + 1), "Tier table · image"); }
    else add("imageRepository", tier.image, "Tier table · image");
  }
  const min = tier.replicas?.min, max = tier.replicas?.max;
  if (min) add("replicas", min, "Tier table · replicas");
  if (max && min && max > min) { add("minReplicas", min, "Tier table · replicas min"); add("maxReplicas", max, "Tier table · replicas max"); add("autoscaling", true, "replicas max > min"); }
  add("port", tier.port, "Tier table · port");
  const env = {}, secretEnv = {};
  for (const e of tier.envVars || []) {
    if (e.fromSecret) secretEnv[e.name] = { secret: e.fromSecret, key: e.secretKey || e.name };
    else if (e.value !== undefined) env[e.name] = String(e.value);
  }
  add("env", env, "Environment variables table");
  add("secretEnv", secretEnv, "Environment variables table · from Secret");
  const pw = (tier.envVars || []).find((e) => e.fromSecret && /pass/i.test(e.name));
  if (pw) add("passwordSecret", pw.fromSecret, `Environment variables table · ${pw.name} from Secret`);
  const r = tier.resources || {};
  add("cpuRequest", r.cpuReq, "Tier table · CPU request"); add("cpuLimit", r.cpuLim, "Tier table · CPU limit");
  add("memoryRequest", r.memReq, "Tier table · memory request"); add("memoryLimit", r.memLim, "Tier table · memory limit");
  if (tier.storage) { add("storageSize", tier.storage.size, "Tier table · storage size"); if (tier.storage.storageClass && tier.storage.storageClass !== "default") add("storageClass", tier.storage.storageClass, "Tier table · storage class"); }
  if (tier.expose) add("expose", true, "Tier table · expose externally");
  add("hostname", tier.hostname, "Tier table · hostname");
  // Only real tiers: "internet" / "router" rows are exposure, which the Route decides.
  const tierNames = new Set((ais.tiers || []).map((t) => t.name));
  const callers = [...new Set((ais.networkPolicies || []).filter((n) => n.allowed && n.to === tier.name && tierNames.has(n.from)).map((n) => n.from))];
  add("callers", callers, "Network connectivity matrix · callers");
  add("namespace", ais.namespace, "Target platform · namespace");
  add("partOf", ais.appName, "Application overview · name");
  return f;
}

function coerce(value, s) {
  const t = Array.isArray(s?.type) ? s.type.find((x) => x !== "null") : s?.type;
  if (t === "string") return isObj(value) || Array.isArray(value) ? JSON.stringify(value) : String(value);
  if (t === "integer") { const n = parseInt(value, 10); return Number.isFinite(n) ? n : value; }
  if (t === "number") { const n = Number(value); return Number.isFinite(n) ? n : value; }
  if (t === "boolean") return value === true || /^(true|yes|1)$/i.test(String(value));
  if (t === "array" && isObj(value)) {
    // env as a list: [{ name, value }] / secret env as [{ name, secret, key }]
    return Object.entries(value).map(([name, v]) => (isObj(v) ? { name, ...v } : { name, value: v }));
  }
  if (t === "array" && !Array.isArray(value)) return [value];
  return value;
}

/**
 * Values for one tier: only paths the template's schema declares are set.
 * Returns {
 *   values,                         // the overrides that are reviewed and committed
 *   rows: [{ path, value, source, note }],   // what the review table shows
 *   notApplied: [{ fact, value, note }],      // stated in the document, no place in this template
 *   assumptions: [path]
 * }
 * source: "document" (read from the document's tables), "ai" (extracted from
 * prose by the model), "assumption" (not stated — a conservative default that
 * a reviewer must confirm), "template" (the template's own default),
 * "reviewer" (set by a person).
 */
export function valuesForTier(tier, template, ais = {}, { extractedBy = "document", edits = {}, confirmed = [] } = {}) {
  const schema = template.schema || {};
  const values = {}, rows = [], notApplied = [], assumptions = [];
  const map = {};
  for (const [p, fact] of Object.entries(template.valuesMap || {})) map[fact] = [p];
  const pathFor = (fact) => (map[fact] || CONVENTIONS[fact] || []).find((p) => schemaAt(schema, p) !== undefined && !isSecurityPath(p));
  const facts = tierFacts(tier, ais);
  const used = new Set();
  // image: one string, or repository + tag — never both
  const imageWhole = pathFor("image");
  for (const { key, value, note } of facts) {
    if ((key === "imageRepository" || key === "imageTag") && imageWhole) continue;
    if (key === "image" && !imageWhole) continue;
    const path = pathFor(key);
    if (!path) {
      if (!["fullname", "imageRepository", "imageTag", "namespace", "partOf", "minReplicas", "autoscaling"].includes(key)) notApplied.push({ fact: key, value, note });
      continue;
    }
    if (used.has(path)) continue;
    used.add(path);
    const v = coerce(value, schemaAt(schema, path));
    setPath(values, path, v);
    rows.push({ path, value: v, source: key === "fullname" || key === "namespace" || key === "partOf" ? "document" : extractedBy, note });
  }
  // Resources the document is silent on: the template's default if it has
  // one, else a conservative default for the role that a person confirms.
  const want = ROLE_RESOURCES[tier.role] || ROLE_RESOURCES.app;
  for (const key of ["cpuRequest", "memoryRequest", "cpuLimit", "memoryLimit"]) {
    const path = pathFor(key);
    if (!path || used.has(path)) continue;
    if (getPath(template.defaults || {}, path) !== undefined) continue;
    used.add(path);
    const v = coerce(want[key], schemaAt(schema, path));
    setPath(values, path, v);
    assumptions.push(path);
    rows.push({ path, value: v, source: confirmed.includes(path) ? "confirmed" : "assumption", note: `not stated · conservative default for a ${tier.role || "app"} tier` });
  }
  // A person's edits win, and are labelled as theirs.
  for (const [path, v] of Object.entries(edits || {})) {
    const i = rows.findIndex((r) => r.path === path);
    if (v === null) { unsetPath(values, path); if (i >= 0) rows.splice(i, 1); const a = assumptions.indexOf(path); if (a >= 0) assumptions.splice(a, 1); continue; }
    const cv = coerce(v, schemaAt(schema, path));
    setPath(values, path, cv);
    const row = { path, value: cv, source: "reviewer", note: i >= 0 ? `was ${JSON.stringify(rows[i].value)} (${rows[i].source})` : "added by the reviewer" };
    if (i >= 0) rows[i] = row; else rows.push(row);
    const a = assumptions.indexOf(path); if (a >= 0) assumptions.splice(a, 1);
  }
  // Template defaults that still apply — shown, not committed.
  for (const p of leafPaths(template.defaults || {})) {
    if (rows.some((r) => r.path === p || p.startsWith(r.path + ".") || r.path.startsWith(p + "."))) continue;
    rows.push({ path: p, value: getPath(template.defaults, p), source: "template", note: "template default" });
  }
  const order = { document: 0, ai: 1, assumption: 2, confirmed: 3, reviewer: 4, template: 5 };
  rows.sort((a, b) => order[a.source] - order[b.source]);
  return { values, rows, notApplied, assumptions: assumptions.filter((p) => !confirmed.includes(p)) };
}

/* ────────────────────────────── validation ────────────────────────────── */

const ajvCache = new Map();
function compile(schema) {
  const key = sha256(canonicalJson(schema));
  if (!ajvCache.has(key)) {
    const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false, allowUnionTypes: true });
    ajvCache.set(key, ajv.compile(schema));
    if (ajvCache.size > 200) ajvCache.delete(ajvCache.keys().next().value);
  }
  return ajvCache.get(key);
}

function plainError(e, effective, templateName) {
  const path = (e.instancePath || "").replace(/^\//, "").replace(/\//g, ".");
  const at = path || "(values)";
  const cur = path ? getPath(effective, path) : undefined;
  const p = e.params || {};
  switch (e.keyword) {
    case "additionalProperties": {
      const full = path ? `${path}.${p.additionalProperty}` : p.additionalProperty;
      return { path: full, message: `Unknown value ${full}: ${JSON.stringify(getPath(effective, full))}`, detail: `Not in the ${templateName} schema (additionalProperties: false). The template does not allow it.`, fix: "Remove it, or ask the template owner to add it in a new template version." };
    }
    case "required": {
      const full = path ? `${path}.${p.missingProperty}` : p.missingProperty;
      return { path: full, message: `${full} is required`, detail: `The ${templateName} schema requires it and neither the document nor the template sets it.`, fix: "Set a value." };
    }
    case "minimum": case "exclusiveMinimum": case "maximum": case "exclusiveMaximum":
      return { path, message: `${at} = ${JSON.stringify(cur)}`, detail: `${templateName} schema: ${at} ${e.keyword} ${p.limit}${e.parentSchema?.description ? ` — ${e.parentSchema.description}` : ""}`, fix: `Set ${/min/i.test(e.keyword) ? "at least" : "at most"} ${p.limit}, or choose another template.` };
    case "enum":
      return { path, message: `${at} = ${JSON.stringify(cur)}`, detail: `${templateName} schema allows only ${(p.allowedValues || []).map((v) => JSON.stringify(v)).join(", ")}`, fix: "Pick one of the allowed values." };
    case "type":
      return { path, message: `${at} = ${JSON.stringify(cur)}`, detail: `${templateName} schema: ${at} must be ${p.type}`, fix: `Give a ${p.type}.` };
    case "minLength": case "maxLength":
      return { path, message: `${at} = ${cur === "" ? "(empty)" : JSON.stringify(cur)}`, detail: `${templateName} schema: ${at} needs ${e.keyword === "minLength" ? "at least" : "at most"} ${p.limit} character${p.limit === 1 ? "" : "s"}${e.parentSchema?.description ? ` — ${e.parentSchema.description}` : ""}`, fix: cur === "" ? "Set a value." : "Correct the length." };
    case "not":
      return { path, message: `${at} = ${JSON.stringify(cur)}`, detail: `${templateName} schema does not allow this value${e.parentSchema?.description ? ` — ${e.parentSchema.description}` : ""}`, fix: "Use an allowed value." };
    case "pattern":
      return { path, message: `${at} = ${JSON.stringify(cur)}`, detail: `${templateName} schema: must match ${p.pattern}`, fix: "Correct the format." };
    case "if": return null; // the failing "then" branch carries the real reason
    default:
      return { path, message: `${at}: ${e.message}`, detail: `${templateName} schema (${e.keyword})`, fix: "Correct the value." };
  }
}

/**
 * Check a tier's values against its template's schema. The template's own
 * defaults are merged first, exactly as the renderer would see them.
 * Returns { ok, errors: [{ path, message, detail, fix }], effective }.
 */
export function validateValues(template, values) {
  const effective = deepMerge(template.defaults || {}, values || {});
  const errors = [];
  for (const p of leafPaths(values || {})) {
    if (isSecurityPath(p)) errors.push({ path: p, message: `${p} cannot be set from values`, detail: "Security settings live in the template, not in values.", fix: "Remove it. A different security posture needs a new template version, reviewed by its owner." });
  }
  if (!template.schema) return { ok: false, errors: [...errors, { path: "", message: "The template has no schema", detail: "Values cannot be checked.", fix: "Publish a schema with the template." }], effective };
  const v = compile(template.schema);
  // OpenShift Template parameters are strings: check the strings it will see.
  if (!v(effective)) for (const e of v.errors || []) { const pe = plainError(e, effective, template.name); if (pe && !errors.some((x) => x.path === pe.path && x.message === pe.message)) errors.push(pe); }
  return { ok: errors.length === 0, errors, effective };
}

/** Values a template is checked with on sync: its defaults plus a stand-in for each required value. */
export function checkValues(template) {
  const out = {};
  const fill = (schema, prefix) => {
    for (const req of schema?.required || []) {
      const p = prefix ? `${prefix}.${req}` : req;
      const dv = getPath(template.defaults || {}, p);
      const s = schemaAt(template.schema, p) || {};
      if (isObj(dv)) { fill(s, p); continue; }
      if (dv !== undefined && dv !== "" && dv !== null) continue;
      const t = Array.isArray(s.type) ? s.type[0] : s.type;
      let v;
      if (s.default !== undefined) v = s.default;
      else if (Array.isArray(s.examples) && s.examples.length) v = s.examples[0];
      else if (Array.isArray(s.enum)) v = s.enum[0];
      else if (t === "integer" || t === "number") v = s.minimum ?? 1;
      else if (t === "boolean") v = false;
      else if (t === "array") v = [];
      else if (t === "object") { v = {}; setPath(out, p, v); fill(s, p); continue; }
      else if (/image/i.test(req)) v = "registry.invalid/template-check:1.0.0";
      else if (/replica|port|count/i.test(req)) v = template.type === "openshift" ? "1" : 1;
      else if (/capacity|size/i.test(req)) v = "1Gi";
      else if (/memory/i.test(req)) v = "256Mi";
      else if (/cpu/i.test(req)) v = "100m";
      else v = "template-check";
      setPath(out, p, v);
    }
  };
  fill(template.schema || {}, "");
  return out;
}

/* ──────────────────────── OpenShift Template processing ──────────────────────── */

const CLASSES = { "\\w": "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_", "\\d": "0123456789", "\\a": "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", "\\A": "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~" };
/** The OpenShift `generate: expression` subset: [a-zA-Z0-9]{16}, \w{8}, \d{4} … */
export function generateFrom(expr, rand = (n) => crypto.randomInt(n)) {
  let out = "";
  const re = /(\[[^\]]+\]|\\[wdaA]|.)(\{(\d+)\})?/g;
  let m;
  while ((m = re.exec(String(expr || "[a-zA-Z0-9]{16}")))) {
    const [, cls, , n] = m;
    let chars;
    if (cls.startsWith("[")) {
      chars = "";
      const body = cls.slice(1, -1);
      for (let i = 0; i < body.length; i++) {
        if (body[i] === "\\" && CLASSES["\\" + body[i + 1]]) { chars += CLASSES["\\" + body[i + 1]]; i++; continue; }
        if (body[i + 1] === "-" && body[i + 2]) { for (let c = body.charCodeAt(i); c <= body.charCodeAt(i + 2); c++) chars += String.fromCharCode(c); i += 2; continue; }
        chars += body[i];
      }
    } else chars = CLASSES[cls] || cls;
    for (let k = 0; k < (n ? parseInt(n, 10) : 1); k++) out += chars[rand(chars.length)];
  }
  return out;
}

/**
 * Process an OpenShift Template the way `oc process` does: ${P} inside a
 * string is replaced by the value; a whole-string ${{P}} becomes the parsed
 * (non-string) value; unknown references are left as they are.
 * Returns { objects, generated: [names], errors: [] }.
 */
export function processOpenShiftTemplate(text, params = {}, { rand } = {}) {
  const tpl = loadAllYaml(text).find(isTemplateObj);
  if (!tpl) return { objects: [], generated: [], errors: ["No kind: Template object found"] };
  const vals = {}, generated = [], errors = [];
  for (const p of tpl.parameters || []) {
    let v = params[p.name];
    if (v === undefined || v === null || v === "") v = p.value;
    if ((v === undefined || v === null || v === "") && p.generate === "expression") { v = generateFrom(p.from, rand); generated.push(p.name); }
    if ((v === undefined || v === null || v === "") && p.required) { errors.push(`Parameter ${p.name} is required`); continue; }
    if (v !== undefined && v !== null) vals[p.name] = String(v);
  }
  const sub = (s) => {
    const whole = s.match(/^\$\{\{(\w+)\}\}$/);
    if (whole && whole[1] in vals) { const parsed = loadYaml(vals[whole[1]]); return parsed === undefined ? vals[whole[1]] : parsed; }
    return s.replace(/\$\{\{?(\w+)\}?\}/g, (all, n) => (n in vals ? vals[n] : all));
  };
  const walk = (v) => (Array.isArray(v) ? v.map(walk) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : typeof v === "string" ? sub(v) : v);
  const objects = (tpl.objects || []).map((o) => walk(clone(o)));
  for (const o of objects) {
    // A Template's own labels apply to every object it creates.
    if (isObj(tpl.labels)) o.metadata = { ...(o.metadata || {}), labels: { ...walk(tpl.labels), ...(o.metadata?.labels || {}) } };
  }
  return { objects, generated, errors };
}

/* ─────────────────────── after render: normalise and check ─────────────────────── */

const CLUSTER_SCOPED = /^(Namespace|ClusterRole|ClusterRoleBinding|CustomResourceDefinition|PersistentVolume|StorageClass|SecurityContextConstraints|PriorityClass|MutatingWebhookConfiguration|ValidatingWebhookConfiguration|APIService|Node|ClusterVersion)$/;

export function podSpecOf(o) {
  const k = o?.kind;
  if (k === "Pod") return o.spec;
  if (k === "CronJob") return o.spec?.jobTemplate?.spec?.template?.spec;
  if (/^(Deployment|StatefulSet|DaemonSet|ReplicaSet|Job|DeploymentConfig)$/.test(k)) return o.spec?.template?.spec;
  return null;
}
function podMetaOf(o) {
  if (o?.kind === "CronJob") return o.spec?.jobTemplate?.spec?.template?.metadata;
  if (/^(Deployment|StatefulSet|DaemonSet|ReplicaSet|Job|DeploymentConfig)$/.test(o?.kind)) return o.spec?.template?.metadata;
  return null;
}

/**
 * Put a rendered tier into the application: its namespace, ownership labels,
 * and the `app: <tier>` pod label the document's network rules select on.
 * Nothing else is changed. Objects the agent cannot (or must not) create are
 * reported, not silently dropped.
 * Returns { objects, notes: [], errors: [] }.
 */
export function stampObjects(objects, { tier, namespace, appName, template }) {
  const out = [], notes = [], errors = [];
  let addedPodLabel = 0;
  for (const raw of objects || []) {
    if (!isObj(raw) || !raw.kind) continue;
    const o = clone(raw);
    const id = `${o.kind}/${o.metadata?.name || "?"}`;
    if (CLUSTER_SCOPED.test(o.kind)) { errors.push(`${id} is cluster-scoped — templates may only create objects inside the application's namespace`); continue; }
    if (!kindPath(o.kind, "x")) { errors.push(`${id}: kind ${o.kind} is not one the App Deployment Agent deploys`); continue; }
    o.metadata = o.metadata || {};
    if (o.metadata.namespace && o.metadata.namespace !== namespace) notes.push(`${id}: namespace ${o.metadata.namespace} replaced by ${namespace}`);
    o.metadata.namespace = namespace;
    o.metadata.labels = {
      ...(o.metadata.labels || {}),
      "app.kubernetes.io/part-of": appName,
      "app.kubernetes.io/managed-by": "tcs-agentic-ai",
      ...(template ? { "tcs.io/template": `${template.name}-${template.version}`.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 63) } : {}),
    };
    if (template) o.metadata.annotations = { ...(o.metadata.annotations || {}), "tcs.io/template": `${template.name}@${template.version}`, ...(template.commit ? { "tcs.io/template-commit": template.commit } : {}) };
    if (podSpecOf(o)) {
      let meta = podMetaOf(o);
      if (!meta) {
        const holder = o.kind === "Pod" ? o : o.kind === "CronJob" ? o.spec.jobTemplate.spec.template : o.spec.template;
        holder.metadata = holder.metadata || {};
        meta = holder.metadata;
      }
      meta.labels = meta.labels || {};
      if (!meta.labels.app) { meta.labels.app = tier; addedPodLabel++; }
      else if (meta.labels.app !== tier) notes.push(`${id}: pods are labelled app=${meta.labels.app}, not ${tier} — network rules from the document select app=${tier}`);
    }
    out.push(o);
  }
  if (addedPodLabel) notes.push(`Pod label app=${tier} added to ${addedPodLabel} workload(s) so the document's network rules apply`);
  return { objects: out, notes, errors };
}

/**
 * OpenShift restricted-v2 SCC / Pod Security "restricted": what every pod a
 * template renders must satisfy. Returns { ok, findings: [{ object, issue }] }.
 */
export function restrictedCheck(objects) {
  const findings = [];
  for (const o of objects || []) {
    const ps = podSpecOf(o);
    if (!ps) continue;
    const id = `${o.kind}/${o.metadata?.name || "?"}`;
    const psc = ps.securityContext || {};
    if (ps.hostNetwork || ps.hostPID || ps.hostIPC) findings.push({ object: id, issue: "uses a host namespace (hostNetwork / hostPID / hostIPC)" });
    for (const v of ps.volumes || []) if (v.hostPath) findings.push({ object: id, issue: `mounts hostPath ${v.hostPath.path || ""}`.trim() });
    if (psc.runAsUser !== undefined) findings.push({ object: id, issue: `fixes runAsUser ${psc.runAsUser} — restricted-v2 assigns a UID from the project range` });
    for (const c of [...(ps.initContainers || []), ...(ps.containers || [])]) {
      const sc = c.securityContext || {};
      const cid = `${id} · ${c.name}`;
      if (sc.privileged) findings.push({ object: cid, issue: "privileged" });
      if (sc.allowPrivilegeEscalation !== false) findings.push({ object: cid, issue: "allowPrivilegeEscalation not false" });
      if (!(sc.capabilities?.drop || []).map((x) => String(x).toUpperCase()).includes("ALL")) findings.push({ object: cid, issue: "capabilities not dropped (drop: [ALL])" });
      const added = (sc.capabilities?.add || []).filter((x) => String(x).toUpperCase() !== "NET_BIND_SERVICE");
      if (added.length) findings.push({ object: cid, issue: `adds capabilities ${added.join(", ")}` });
      if (!(sc.runAsNonRoot === true || (psc.runAsNonRoot === true && sc.runAsNonRoot !== false))) findings.push({ object: cid, issue: "runAsNonRoot not true" });
      if (sc.runAsUser !== undefined) findings.push({ object: cid, issue: `fixes runAsUser ${sc.runAsUser}` });
      const seccomp = sc.seccompProfile?.type || psc.seccompProfile?.type;
      if (!seccomp || !/^(RuntimeDefault|Localhost)$/.test(seccomp)) findings.push({ object: cid, issue: "seccompProfile not RuntimeDefault" });
    }
  }
  return { ok: findings.length === 0, findings };
}

/** Same objects → same fingerprint. Secret values (random by design) are masked. */
export function fingerprint(objects) {
  const masked = (objects || []).map((o) => {
    if (o?.kind !== "Secret") return o;
    const c = clone(o);
    for (const k of ["data", "stringData"]) if (isObj(c[k])) c[k] = Object.fromEntries(Object.keys(c[k]).map((x) => [x, "<secret>"]));
    return c;
  });
  return "sha256:" + sha256(canonicalJson(masked));
}

/* ──────────────────────────── GitOps: the change ──────────────────────────── */

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "app";

function headerComment(lines) { return lines.map((l) => `# ${l}`).join("\n") + "\n"; }

/**
 * The files a pull request carries for a rendered onboarding run.
 * Helm tiers: the reviewed values file + an Argo CD Application whose chart
 * source is pinned to the template commit. Other tiers and the namespace
 * baseline: the rendered manifests, applied by one directory Application.
 * Secrets are NEVER committed — they are listed for the secret manager.
 * Returns { files: [{ path, content }], secretsNotCommitted: [names], applications: n }.
 */
export function gitopsFiles(run, settings = {}) {
  const app = slug(run.appName || run.namespace);
  const base = `${String(settings.appsPath || "apps").replace(/^\/+|\/+$/g, "")}/${app}`;
  const argoNs = settings.argoNamespace || "openshift-gitops";
  const project = settings.argoProject || "default";
  const dest = settings.destinations?.[run.cluster] || (run.cluster && run.cluster !== "local" ? { name: run.cluster } : { server: "https://kubernetes.default.svc" });
  const destination = { ...dest, namespace: run.namespace };
  const syncPolicy = { syncOptions: ["ServerSideApply=true", "CreateNamespace=false"], ...(settings.argoAutoSync ? { automated: { prune: false, selfHeal: true } } : {}) };
  const files = [], apps = [], secrets = [];
  const stamp = [`Generated by TCS Agentic AI · onboarding ${run.id}`, `Requirement: ${run.source?.name || run.source?.url || "pasted text"}`, "Review the values; the template decides everything else."];
  const rawDocs = [];
  for (const t of run.tiers || []) {
    const r = (run.render?.tiers || []).find((x) => x.tier === t.tier);
    if (t.template?.type === "helm" && t.template.repoUrl && settings.appsRepoUrl) {
      const path = `${base}/${slug(t.tier)}/values.yaml`;
      files.push({ path, content: headerComment([...stamp, `Template: ${t.template.name} ${t.template.version}${t.template.commit ? ` (commit ${t.template.commit.slice(0, 12)})` : ""}`, ...(t.assumptionsConfirmed?.length ? [`Confirmed assumptions: ${t.assumptionsConfirmed.join(", ")}`] : [])]) + yaml.dump(t.values || {}, { sortKeys: true, lineWidth: 120, noRefs: true }) });
      apps.push({
        apiVersion: "argoproj.io/v1alpha1", kind: "Application",
        metadata: { name: `${app}-${slug(t.tier)}`.slice(0, 63), namespace: argoNs, labels: { "app.kubernetes.io/part-of": app, "app.kubernetes.io/managed-by": "tcs-agentic-ai" }, annotations: { "tcs.io/onboarding": run.id, "tcs.io/template": `${t.template.name}@${t.template.version}`, ...(r?.fingerprint ? { "tcs.io/fingerprint": r.fingerprint } : {}) } },
        spec: {
          project, destination, syncPolicy,
          sources: [
            { repoURL: t.template.repoUrl, path: t.template.root || t.template.name, targetRevision: t.template.commit || settings.templatesBranch || "main", helm: { releaseName: t.tier, valueFiles: [`$values/${path}`] } },
            { repoURL: settings.appsRepoUrl, targetRevision: settings.appsBranch || "main", ref: "values" },
          ],
        },
      });
    } else if (r) {
      for (const o of r.objects || []) (o.kind === "Secret" ? secrets.push(o.metadata?.name) : rawDocs.push({ tier: t.tier, o }));
    }
  }
  for (const o of run.render?.baseline || []) (o.kind === "Secret" ? secrets.push(o.metadata?.name) : rawDocs.push({ tier: "_baseline", o }));
  const byTier = new Map();
  for (const { tier, o } of rawDocs) { if (!byTier.has(tier)) byTier.set(tier, []); byTier.get(tier).push(o); }
  for (const [tier, objs] of byTier) {
    files.push({ path: `${base}/manifests/${tier === "_baseline" ? "00-namespace-baseline" : slug(tier)}.yaml`, content: headerComment([...stamp, tier === "_baseline" ? "Namespace baseline: network policies, config — built in" : `Tier ${tier}: ${(run.tiers.find((x) => x.tier === tier)?.template ? `rendered from ${run.tiers.find((x) => x.tier === tier).template.name}` : "built-in generator")}`]) + objs.map((o) => yaml.dump(o, { lineWidth: 120, noRefs: true }).trimEnd()).join("\n---\n") + "\n" });
  }
  if (byTier.size) {
    apps.push({
      apiVersion: "argoproj.io/v1alpha1", kind: "Application",
      metadata: { name: `${app}-manifests`.slice(0, 63), namespace: argoNs, labels: { "app.kubernetes.io/part-of": app, "app.kubernetes.io/managed-by": "tcs-agentic-ai" }, annotations: { "tcs.io/onboarding": run.id } },
      spec: { project, destination, syncPolicy, source: { repoURL: settings.appsRepoUrl, targetRevision: settings.appsBranch || "main", path: `${base}/manifests` } },
    });
  }
  if (apps.length) files.push({ path: `${base}/argocd-application.yaml`, content: headerComment([...stamp, "Chart sources are pinned to the reviewed template commit."]) + apps.map((a) => yaml.dump(a, { lineWidth: 120, noRefs: true }).trimEnd()).join("\n---\n") + "\n" });
  return { files, secretsNotCommitted: [...new Set(secrets.filter(Boolean))], applications: apps.length };
}

/** Pull-request description: everything a reviewer needs in one place. */
export function prBody(run, { change, secretsNotCommitted = [], files = [] } = {}) {
  const L = [];
  L.push(`## Onboard ${run.appName} (${(run.tiers || []).length} tiers)`);
  L.push("");
  L.push(`Requirement: ${run.source?.url ? `[${run.source.name || run.source.url}](${run.source.url})` : run.source?.name || "pasted text"} · onboarding **${run.id}** · target \`${run.cluster}/${run.namespace}\``);
  L.push("");
  L.push("| Tier | Built with | Values from the document | Fingerprint |");
  L.push("|---|---|---|---|");
  for (const t of run.tiers || []) {
    const r = (run.render?.tiers || []).find((x) => x.tier === t.tier);
    const doc = (t.rows || []).filter((x) => x.source === "document" || x.source === "ai").length;
    L.push(`| ${t.tier} | ${t.template ? `${t.template.name} ${t.template.version}${t.template.commit ? ` @ \`${t.template.commit.slice(0, 8)}\`` : ""}` : "built-in generator"} | ${doc} | \`${String(r?.fingerprint || "").slice(0, 19)}…\` |`);
  }
  const assumed = (run.tiers || []).flatMap((t) => (t.rows || []).filter((r) => r.source === "confirmed").map((r) => `- ${t.tier}: \`${r.path}\` = \`${JSON.stringify(r.value)}\` — not stated in the document, confirmed by ${t.confirmedBy || "the reviewer"}`));
  const edited = (run.tiers || []).flatMap((t) => (t.rows || []).filter((r) => r.source === "reviewer").map((r) => `- ${t.tier}: \`${r.path}\` = \`${JSON.stringify(r.value)}\` (${r.note})`));
  if (assumed.length) { L.push("", "### Assumptions the reviewer confirmed", ...assumed); }
  if (edited.length) { L.push("", "### Values changed by the reviewer", ...edited); }
  const fixed = (run.history || []).filter((h) => h.kind === "fix");
  if (fixed.length) { L.push("", "### Validation findings fixed before render", ...fixed.map((h) => `- ${h.text}`)); }
  const c = run.render?.checks || {};
  L.push("", "### Checks");
  L.push(`- Schema validation: all ${(run.tiers || []).length} tiers valid`);
  if (c.cis) L.push(`- CIS: ${c.cis.passed}/${c.cis.total} controls passed (${c.cis.profile || "profile"})`);
  if (c.restricted) L.push(`- Restricted SCC: ${c.restricted.ok ? "every pod passes" : `${c.restricted.findings.length} finding(s)`}`);
  if (c.dryRun) L.push(`- Server-side dry run: ${c.dryRun.ok ? "passed" : "failed"} on ${c.dryRun.cluster || run.cluster}`);
  if (secretsNotCommitted.length) L.push("", "### Secrets not committed", `${secretsNotCommitted.length} Secret(s) are not in this change — Git is not a secret store. Create them through your secret manager (External Secrets / Sealed Secrets) before sync: ${secretsNotCommitted.map((s) => `\`${s}\``).join(", ")}.`);
  if (change?.number) L.push("", `ServiceNow change: **${change.number}**`);
  L.push("", "### Files", ...files.map((f) => `- \`${f.path}\``));
  L.push("", "_Argo CD syncs after this pull request is merged. The App Deployment Agent verifies the application after sync._");
  return L.join("\n");
}
