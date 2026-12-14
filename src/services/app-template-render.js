// Bring your own templates — rendering.
//
// Helm charts render with `helm template`, Kustomize bases with
// `kustomize build`, OpenShift Templates in-process with the same rules as
// `oc process`. Every render is offline (no chart repository, no remote
// base, no cluster lookup) from the exact files that were checked and
// approved, in a throw-away directory that is removed afterwards.
//
//   HELM_BIN       default "helm"       (installed in the image)
//   KUSTOMIZE_BIN  default "kustomize"  (installed in the image)
//   APP_TEMPLATE_WORKDIR  default the OS temp directory

import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { processOpenShiftTemplate } from "./app-templates.js";

const TIMEOUT_MS = Number(process.env.APP_TEMPLATE_RENDER_TIMEOUT_MS || 30000);

function exec(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: TIMEOUT_MS, maxBuffer: 32 << 20, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const missing = err.code === "ENOENT";
        const msg = missing ? `${path.basename(bin)} is not installed in this image` : String(stderr || err.message).trim().split("\n").filter(Boolean).slice(-4).join(" · ");
        return reject(Object.assign(new Error(msg), { missing }));
      }
      resolve(String(stdout));
    });
  });
}

let versions = null, versionsAt = 0;
/** { helm: "v3.16.4" | null, kustomize: "v5.5.0" | null } — cached for 5 minutes. */
export async function toolVersions({ force = false } = {}) {
  if (!force && versions && Date.now() - versionsAt < 300_000) return versions;
  const v = async (bin, args) => { try { return (await exec(bin, args, { timeout: 5000 })).trim().split(/\s+/)[0].replace(/^\{?Version:"?/, "").replace(/[",}].*$/, ""); } catch { return null; } };
  versions = { helm: await v(process.env.HELM_BIN || "helm", ["version", "--short"]), kustomize: await v(process.env.KUSTOMIZE_BIN || "kustomize", ["version"]) };
  versionsAt = Date.now();
  return versions;
}
export function _setToolVersions(v) { versions = v; versionsAt = v ? Date.now() : 0; }

/** Write a template's files under `dir`. Paths are relative and may not climb out. */
async function writeFiles(dir, files, skip = []) {
  for (const [rel, content] of Object.entries(files || {})) {
    if (skip.includes(rel)) continue;
    const norm = path.normalize(rel);
    if (path.isAbsolute(norm) || norm.startsWith("..")) throw new Error(`Refusing template file outside its directory: ${rel}`);
    const full = path.join(dir, norm);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, typeof content === "string" ? content : Buffer.from(content?.b64 || "", "base64"));
  }
}

const parseDocs = (text) => yaml.loadAll(text).filter((d) => d && typeof d === "object" && d.kind);

async function withDir(fn) {
  const dir = await mkdtemp(path.join(process.env.APP_TEMPLATE_WORKDIR || os.tmpdir(), "tcs-tpl-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

async function renderHelm(template, files, { release, namespace, values }) {
  return withDir(async (dir) => {
    const chart = path.join(dir, "chart");
    await writeFiles(chart, files, ["tcs-template.yaml"]);
    const vf = path.join(dir, "values.json");
    await writeFile(vf, JSON.stringify(values || {}));
    const home = path.join(dir, ".helm");
    const env = { PATH: process.env.PATH, HOME: home, HELM_CACHE_HOME: `${home}/cache`, HELM_CONFIG_HOME: `${home}/config`, HELM_DATA_HOME: `${home}/data` };
    const args = ["template", release, chart, "--namespace", namespace, "--values", vf, "--no-hooks", "--skip-tests"];
    const out = await exec(process.env.HELM_BIN || "helm", args, { env });
    return { objects: parseDocs(out), tool: `helm template ${template.name} ${template.version}` };
  });
}

/** The overlay a Kustomize template's values become. Pure, so it is testable. */
export function kustomizeOverlay(template, values = {}, namespace, release) {
  const k = template.kustomize || {};
  const ov = { apiVersion: "kustomize.config.k8s.io/v1beta1", kind: "Kustomization", resources: ["../base"] };
  if (namespace) ov.namespace = namespace;
  // Two tiers built from one base must not collide: name the objects after the tier.
  if (k.namePrefix === true && release) ov.namePrefix = `${release}-`;
  if (values.image && k.image) {
    const img = String(values.image);
    const entry = { name: k.image };
    if (img.includes("@")) { entry.newName = img.split("@")[0]; entry.digest = img.split("@")[1]; }
    else { const at = img.lastIndexOf(":"), sl = img.lastIndexOf("/"); if (at > sl) { entry.newName = img.slice(0, at); entry.newTag = img.slice(at + 1); } else entry.newName = img; }
    ov.images = [entry];
  }
  if (values.replicas !== undefined && k.workload) ov.replicas = [{ name: k.workload, count: Number(values.replicas) }];
  if (values.env && typeof values.env === "object" && k.configMap) {
    ov.configMapGenerator = [{ name: k.configMap, behavior: "merge", literals: Object.entries(values.env).sort(([a], [b]) => a.localeCompare(b)).map(([a, b]) => `${a}=${b}`) }];
  }
  const patches = [];
  for (const b of k.bindings || []) {
    if (!b?.value || !b.target?.kind || !b.path) continue;
    const v = values[b.value];
    if (v === undefined) continue;
    patches.push({ target: { kind: b.target.kind, ...(b.target.name ? { name: b.target.name } : {}) }, patch: yaml.dump([{ op: "add", path: b.path, value: v }]) });
  }
  if (patches.length) ov.patches = patches;
  return ov;
}

async function renderKustomize(template, files, { namespace, values, release }) {
  return withDir(async (dir) => {
    await writeFiles(path.join(dir, "base"), files, ["tcs-template.yaml"]);
    await mkdir(path.join(dir, "overlay"), { recursive: true });
    await writeFile(path.join(dir, "overlay", "kustomization.yaml"), yaml.dump(kustomizeOverlay(template, values, namespace, release)));
    const out = await exec(process.env.KUSTOMIZE_BIN || "kustomize", ["build", path.join(dir, "overlay")], { env: { PATH: process.env.PATH, HOME: dir } });
    return { objects: parseDocs(out), tool: `kustomize build ${template.name} ${template.version}` };
  });
}

/**
 * Render a template with the effective values (template defaults + reviewed
 * values). Returns { objects, tool, generated? }. Throws with a plain reason.
 */
export async function renderTemplate(template, files, { release, namespace, values, rand } = {}) {
  if (template.type === "helm") return renderHelm(template, files, { release, namespace, values });
  if (template.type === "kustomize") return renderKustomize(template, files, { namespace, values, release });
  if (template.type === "openshift") {
    const fname = Object.keys(files).find((p) => p !== "tcs-template.yaml");
    const params = Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    const r = processOpenShiftTemplate(files[fname], params, { rand });
    if (r.errors.length) throw new Error(r.errors.join("; "));
    return { objects: r.objects, generated: r.generated, tool: `oc process ${template.name} ${template.version}` };
  }
  throw new Error(`Unknown template type ${template.type}`);
}
