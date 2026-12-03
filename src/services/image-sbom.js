/**
 * What's inside an image, from the Trivy Operator on this cluster:
 *   - SBOM reports (sbomreports.aquasecurity.github.io, CycloneDX): every package
 *   - vulnerability reports: which of those packages have known CVEs
 *   - image labels kept in the SBOM (org.opencontainers.image.source / .revision /
 *     .base.name, OpenShift build labels): where it was built from
 * plus what changed since the previous image of the same repository, and a
 * package index across the cluster ("which images contain pyarrow 16.1?").
 * Runs on each cluster's agent; the hub combines clusters.
 */
import { ocpGet } from "../utils/openshift-client.js";

const API = "/apis/aquasecurity.github.io/v1alpha1";
const TTL = 10 * 60_000;
const _cache = new Map(); // path → { at, items }
async function list(path) {
  const hit = _cache.get(path);
  if (hit && Date.now() - hit.at < TTL) return hit.items;
  let items = null;
  try { items = (await ocpGet(path))?.items || []; } catch { items = null; }
  _cache.set(path, { at: Date.now(), items });
  return items;
}
export function _resetSbom() { _cache.clear(); }

/** "quay.io/tcs/mlflow-server:2.16.2" → { repo: "quay.io/tcs/mlflow-server", tag, digest } */
export function splitImage(img = "") {
  const s = String(img);
  const [ref, digest] = s.split("@");
  const i = ref.lastIndexOf(":");
  const hasTag = i > ref.lastIndexOf("/");
  return { repo: (hasTag ? ref.slice(0, i) : ref).replace(/^docker\.io\/(library\/)?/, ""), tag: hasTag ? ref.slice(i + 1) : (digest ? null : "latest"), digest: digest || null };
}
const repoOf = (r) => { const a = r?.report?.artifact || {}; const server = r?.report?.registry?.server || ""; return `${server ? `${server}/` : ""}${a.repository || ""}`.replace(/^index\.docker\.io\/(library\/)?/, ""); };
const sameRepo = (a, b) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/** Packages from a CycloneDX BOM. */
export function packagesOf(bom) {
  return (bom?.components || []).filter((c) => c?.name && c.type !== "operating-system").map((c) => ({
    name: c.name, version: c.version || "", type: (String(c.purl || "").match(/^pkg:([a-z0-9-]+)\//) || [])[1] || c.type || "library",
  }));
}
/** Image labels the scanner kept (property names like "aquasecurity:trivy:Labels:org.opencontainers.image.source"). */
export function labelsOf(bom) {
  const out = {};
  for (const p of bom?.metadata?.component?.properties || []) {
    const m = String(p.name || "").match(/Labels?:(.+)$/i);
    if (m) out[m[1]] = p.value;
  }
  return {
    source: out["org.opencontainers.image.source"] || out["io.openshift.build.source-location"] || out["vcs-url"] || null,
    revision: out["org.opencontainers.image.revision"] || out["io.openshift.build.commit.id"] || out["vcs-ref"] || null,
    message: out["io.openshift.build.commit.message"] || null,
    base: out["org.opencontainers.image.base.name"] || out["io.openshift.build.image"] || null,
    created: out["org.opencontainers.image.created"] || out["build-date"] || null,
    all: out,
  };
}
/** What changed between two package lists (by name). */
export function diffPackages(prev = [], cur = []) {
  const a = new Map(prev.map((p) => [`${p.type}|${p.name}`, p.version])), b = new Map(cur.map((p) => [`${p.type}|${p.name}`, p.version]));
  const changed = [], added = [], removed = [];
  for (const [k, v] of b) { if (!a.has(k)) added.push({ name: k.split("|")[1], version: v }); else if (a.get(k) !== v) changed.push({ name: k.split("|")[1], from: a.get(k), to: v }); }
  for (const [k, v] of a) if (!b.has(k)) removed.push({ name: k.split("|")[1], version: v });
  return { changed, added, removed };
}

/** Everything about one image on this cluster. */
export async function imageInside(image, { ns = null, workload = null } = {}) {
  const want = splitImage(image);
  const reports = await list(ns ? `${API}/namespaces/${ns}/sbomreports` : `${API}/sbomreports?limit=2000`);
  if (reports === null) return { found: false, image, note: "SBOM reports are not readable here: is the Trivy Operator installed, and may the agent read sbomreports.aquasecurity.github.io?" };
  const mine = reports.filter((r) => sameRepo(repoOf(r), want.repo));
  const pick = (r) => (want.digest && r.report?.artifact?.digest === want.digest) || (want.tag && r.report?.artifact?.tag === want.tag);
  const cur = mine.find((r) => pick(r) && (!workload || String(r.metadata?.labels?.["trivy-operator.resource.name"] || "").startsWith(workload))) || mine.find(pick);
  if (!cur) return { found: false, image, note: mine.length ? `No SBOM for tag ${want.tag || want.digest} yet (the Trivy Operator has ${mine.length} report(s) for other tags of this image)` : "No SBOM report for this image: turn on SBOM generation in the Trivy Operator (sbomGenerationEnabled: true)" };
  const bom = cur.report?.components || cur.report?.bom || {};
  const pkgs = packagesOf(bom);
  // The previous image of the same repository (another tag), newest first.
  const prev = mine.filter((r) => r !== cur && (r.report?.artifact?.tag || "") !== (cur.report?.artifact?.tag || "")).sort((a, b) => Date.parse(b.metadata?.creationTimestamp || 0) - Date.parse(a.metadata?.creationTimestamp || 0))[0];
  const diff = prev ? diffPackages(packagesOf(prev.report?.components || prev.report?.bom || {}), pkgs) : null;
  // Vulnerable packages, from the vulnerability report of the same image.
  const vulnReports = await list(ns ? `${API}/namespaces/${ns}/vulnerabilityreports` : `${API}/vulnerabilityreports?limit=2000`) || [];
  const vr = vulnReports.find((r) => sameRepo(repoOf(r), want.repo) && (r.report?.artifact?.tag === cur.report?.artifact?.tag || r.report?.artifact?.digest === cur.report?.artifact?.digest));
  const vulns = {};
  for (const v of vr?.report?.vulnerabilities || []) {
    const sev = String(v.severity || "").toLowerCase();
    if (!["critical", "high"].includes(sev)) continue;
    const k = `${v.resource}@${v.installedVersion}`;
    (vulns[k] ||= []).push({ id: v.vulnerabilityID, severity: sev, fixed: v.fixedVersion || null });
  }
  const byType = {};
  for (const p of pkgs) byType[p.type] = (byType[p.type] || 0) + 1;
  const changedNames = new Set((diff?.changed || []).map((c) => c.name).concat((diff?.added || []).map((c) => c.name)));
  const key = pkgs.filter((p) => changedNames.has(p.name) || vulns[`${p.name}@${p.version}`]).map((p) => ({ ...p, cves: vulns[`${p.name}@${p.version}`] || [], changed: (diff?.changed || []).find((c) => c.name === p.name) || null, added: !!(diff?.added || []).find((c) => c.name === p.name) }));
  return {
    found: true, image, tag: cur.report?.artifact?.tag || null, digest: cur.report?.artifact?.digest || null, scannedAt: cur.metadata?.creationTimestamp || null,
    total: pkgs.length, byType, labels: labelsOf(bom),
    previous: prev ? { tag: prev.report?.artifact?.tag || null, at: prev.metadata?.creationTimestamp || null, ...diff, counts: { changed: diff.changed.length, added: diff.added.length, removed: diff.removed.length } } : null,
    key: key.slice(0, 40), packages: pkgs.slice(0, 600),
  };
}

/** Which images on this cluster contain these packages: names = ["pyarrow@16.1.0", "urllib3"] (version optional). */
export async function packageUsage(names = []) {
  const reports = await list(`${API}/sbomreports?limit=2000`);
  if (reports === null) return { available: false, hits: {} };
  const want = names.map((n) => { const [name, version] = String(n).split("@"); return { key: n, name: name.toLowerCase(), version: version || null }; });
  const hits = Object.fromEntries(want.map((w) => [w.key, { images: new Set(), workloads: new Set() }]));
  for (const r of reports) {
    const img = `${repoOf(r)}:${r.report?.artifact?.tag || ""}`;
    const wl = `${r.metadata?.namespace}/${r.metadata?.labels?.["trivy-operator.resource.name"] || "?"}`;
    for (const p of packagesOf(r.report?.components || r.report?.bom || {})) {
      for (const w of want) if (p.name.toLowerCase() === w.name && (!w.version || p.version.startsWith(w.version))) { hits[w.key].images.add(img); hits[w.key].workloads.add(wl); }
    }
  }
  return { available: true, hits: Object.fromEntries(Object.entries(hits).map(([k, v]) => [k, { images: [...v.images], workloads: [...v.workloads] }])) };
}
