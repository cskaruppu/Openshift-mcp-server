// Bring your own templates — the catalog.
//
// The platform team keeps its templates in Git. Sync reads the repository at
// one commit, finds the templates (Helm charts, OpenShift Templates,
// Kustomize bases), and checks every version before anything can use it:
//
//   structure     the template parses; it has a version and a values schema
//   values        the schema does not let a value change a security setting
//   render        it renders offline with its defaults
//   restricted    every pod passes OpenShift restricted-v2 / Pod Security "restricted"
//   CIS           the workload CIS controls pass on the default render
//
// A version that passes is approved by policy (APP_TEMPLATE_APPROVAL=checks,
// the default) or waits for a reviewer (=reviewer). A version that fails stays
// Proposed; an administrator may still approve it, with a recorded reason.
// Changed content under an unchanged version number is caught by digest and
// goes back to Proposed. Nothing is ever deleted: a template removed from Git
// is marked Removed so past onboardings still say what built them.

import { kvGet, kvSet } from "../utils/kv-store.js";
import { cisCheckManifests } from "./manifest-scan.js";
import {
  discoverTemplates, parseTemplate, filesDigest, checkValues, validateValues, securityPaths,
  stampObjects, restrictedCheck, deepMerge, cmpSemver, latestApproved, TEMPLATE_TYPES,
} from "./app-templates.js";
import { renderTemplate, toolVersions } from "./app-template-render.js";

const K = { catalog: "apptpl:catalog", settings: "apptpl:settings", src: "apptpl:src", files: (id) => `apptpl:files:${id}` };
const MAX_FILE = 1 << 20, MAX_TOTAL = 24 << 20, MAX_FILES = 1500;
export const REASON_MIN = 15;

let mem = null; // in-process cache of the catalog record

export function defaultSettings() {
  return {
    templatesRepoUrl: process.env.APP_TEMPLATES_REPO || "",
    templatesBranch: process.env.APP_TEMPLATES_BRANCH || "",
    templatesPath: process.env.APP_TEMPLATES_PATH || "",
    appsRepoUrl: process.env.APP_GITOPS_REPO || "",
    appsBranch: process.env.APP_GITOPS_BRANCH || "",
    appsPath: process.env.APP_GITOPS_PATH || "apps",
    argoNamespace: process.env.ARGOCD_NAMESPACE || "openshift-gitops",
    argoProject: process.env.ARGOCD_PROJECT || "default",
    argoAutoSync: process.env.ARGOCD_AUTO_SYNC === "true",
    approval: process.env.APP_TEMPLATE_APPROVAL === "reviewer" ? "reviewer" : "checks",
    syncMinutes: Number(process.env.APP_TEMPLATES_SYNC_MINUTES || 60),
    destinations: {},
  };
}

const SETTING_KEYS = Object.keys(defaultSettings());
const URL_RE = /^(https:\/\/[\w.-]+(:\d+)?\/[\w.\/-]+?(\.git)?|[\w.-]+@[\w.-]+:[\w.\/-]+?(\.git)?)$/;

export async function getSettings() {
  return { ...defaultSettings(), ...((await kvGet(K.settings)) || {}) };
}

/** Validate and save settings. Returns the saved settings or throws. */
export async function saveSettings(patch, by) {
  const cur = await getSettings();
  const next = { ...cur };
  for (const k of SETTING_KEYS) if (patch[k] !== undefined) next[k] = patch[k];
  for (const k of ["templatesRepoUrl", "appsRepoUrl"]) {
    next[k] = String(next[k] || "").trim();
    if (next[k] && !URL_RE.test(next[k])) throw new Error(`${k === "appsRepoUrl" ? "GitOps repository" : "Template repository"} must be an https:// or git@ URL`);
  }
  for (const k of ["templatesBranch", "appsBranch", "templatesPath", "appsPath", "argoNamespace", "argoProject"]) {
    next[k] = String(next[k] || "").trim();
    if (/\.\.|[\s;$`|&]/.test(next[k])) throw new Error(`${k} contains characters that are not allowed`);
  }
  next.argoAutoSync = !!next.argoAutoSync;
  next.approval = next.approval === "reviewer" ? "reviewer" : "checks";
  next.syncMinutes = Math.max(0, Math.min(1440, Number(next.syncMinutes) || 0));
  if (next.destinations && typeof next.destinations !== "object") next.destinations = {};
  next.updatedBy = by; next.updatedAt = new Date().toISOString();
  await kvSet(K.settings, next);
  return next;
}

export async function loadCatalog() {
  if (mem) return mem;
  mem = (await kvGet(K.catalog)) || { items: [], syncedAt: null, source: null, lastError: null };
  return mem;
}
async function saveCatalog(c) { mem = c; await kvSet(K.catalog, c); }
export function _reset() { mem = null; }

export async function templateFiles(id) { return (await kvGet(K.files(id))) || null; }

/** Catalog rows for the list: no files, no full schema. */
export function summary(t) {
  return {
    id: t.id, name: t.name, version: t.version, type: t.type, typeLabel: TEMPLATE_TYPES[t.type] || t.type,
    description: t.description, owner: t.owner, state: t.state, source: t.source,
    parameters: Object.keys(t.schema?.properties || {}).length, schemaKind: t.type === "helm" ? "values.schema.json" : t.type === "openshift" ? "template parameters" : "declared values",
    checks: t.checks ? { ok: t.checks.ok, cis: t.checks.cis, restricted: t.checks.restricted?.ok, failing: (t.checks.items || []).filter((i) => !i.ok).map((i) => i.label) } : null,
    usedBy: (t.usedBy || []).length, match: t.match, decidedBy: t.decidedBy || null, decidedAt: t.decidedAt || null, note: t.note || null,
    exception: t.exception || null, syncedAt: t.syncedAt,
  };
}

/**
 * Check one template version. `files` is its own file map. Returns
 * { ok, items: [{ id, label, ok, detail }], cis: { passed, total }, restricted, renderer, objects }.
 */
export async function checkTemplate(t, files, { profile } = {}) {
  const items = [];
  const add = (id, label, ok, detail) => items.push({ id, label, ok: !!ok, detail });
  add("structure", "Template structure", !(t.problems || []).length, (t.problems || []).join(" · ") || `${TEMPLATE_TYPES[t.type]} ${t.version} parses`);
  add("schema", "Values schema", !!t.schema, t.schema ? `${Object.keys(t.schema.properties || {}).length} declared values${t.schema.additionalProperties === false ? ", no others allowed" : ""}` : "No schema");
  const sec = t.schema ? securityPaths(t.schema) : [];
  add("security-values", "Security lives in the template", sec.length === 0, sec.length ? `Values could change security settings: ${sec.slice(0, 6).join(", ")}` : "No value can change a security setting");
  let cis = null, restricted = null, objects = 0, renderer = null;
  const tools = await toolVersions();
  const toolFor = t.type === "helm" ? "helm" : t.type === "kustomize" ? "kustomize" : null;
  if (toolFor && !tools[toolFor]) {
    add("render", "Renders offline", false, `${toolFor} is not installed in this image — rebuild the image with template tools (see docs/APP-TEMPLATES.md)`);
  } else if (t.schema) {
    try {
      const vals = checkValues(t);
      const v = validateValues(t, vals);
      const r = await renderTemplate(t, files, { release: t.name.slice(0, 40), namespace: "template-check", values: v.effective });
      renderer = r.tool;
      const st = stampObjects(r.objects, { tier: t.name, namespace: "template-check", appName: "template-check", template: t });
      objects = st.objects.length;
      add("render", "Renders offline", st.errors.length === 0 && objects > 0, st.errors.length ? st.errors.slice(0, 3).join(" · ") : objects ? `${objects} object(s) with its defaults` : "The default render produced no objects");
      restricted = restrictedCheck(st.objects);
      add("restricted", "Restricted SCC", restricted.ok, restricted.ok ? "Every pod passes restricted-v2" : restricted.findings.slice(0, 4).map((f) => `${f.object}: ${f.issue}`).join(" · "));
      const c = cisCheckManifests(st.objects, { profile });
      // Namespace-level controls (a NetworkPolicy exists) belong to the
      // application's baseline, not to one tier's template.
      const scored = (c.controls || []).filter((x) => x.status !== "N/A" && x.id !== "CIS-5.3.2");
      const passed = scored.filter((x) => x.status === "PASS").length;
      cis = { passed, total: scored.length, failing: scored.filter((x) => x.status !== "PASS").map((x) => `${x.id} ${x.title}`) };
      add("cis", "CIS controls", passed === scored.length, passed === scored.length ? `${passed}/${scored.length} pass` : `${passed}/${scored.length} pass — ${cis.failing.slice(0, 3).join("; ")}`);
    } catch (e) {
      add("render", "Renders offline", false, e.message);
    }
  }
  return { ok: items.every((i) => i.ok), items, cis, restricted, renderer, objects, checkedAt: new Date().toISOString() };
}

function addHistory(t, entry) { t.history = [...(t.history || []), { at: new Date().toISOString(), ...entry }].slice(-40); }

/**
 * Bring one template version into the catalog (from a sync or an upload).
 * Returns the stored item.
 */
async function upsert(catalog, parsed, files, { source, approval, by, profile }) {
  const id = `${parsed.name}@${parsed.version}`;
  const digest = filesDigest(files);
  const now = new Date().toISOString();
  let item = catalog.items.find((x) => x.id === id);
  if (item && item.digest === digest && item.state !== "removed") {
    item.source = { ...item.source, ...source }; item.syncedAt = now;
    return item;
  }
  const checks = await checkTemplate(parsed, files, { profile });
  const prev = item;
  item = { ...parsed, id, digest, source, checks, syncedAt: now, usedBy: prev?.usedBy || [], history: prev?.history || [], createdAt: prev?.createdAt || now };
  await kvSet(K.files(id), files);
  if (prev && prev.state === "approved" && prev.digest !== digest) {
    item.state = "proposed";
    item.note = `Content changed under version ${parsed.version} — checked again; needs approval again. Publish changes as a new version.`;
    addHistory(item, { by: "sync", action: "reopened", text: item.note });
  } else if (prev && ["rejected", "retired"].includes(prev.state) && prev.digest === digest) {
    item.state = prev.state;
  } else if (checks.ok && approval === "checks" && !/-/.test(parsed.version)) {
    item.state = "approved"; item.decidedBy = "policy: all checks passed"; item.decidedAt = now; item.note = null;
    addHistory(item, { by: "policy", action: "approved", text: "All checks passed" });
  } else {
    item.state = "proposed";
    item.note = !checks.ok ? "Needs a reviewer — a check failed" : /-/.test(parsed.version) ? "Pre-release — a reviewer approves it" : "Checks passed — waiting for a reviewer";
    addHistory(item, { by: by || "sync", action: "proposed", text: item.note });
  }
  catalog.items = [...catalog.items.filter((x) => x.id !== id), item];
  return item;
}

const looksBinary = (buf) => buf.includes(0);

/**
 * Sync from the template repository. `git` is the git-providers module.
 * Returns { added, changed, unchanged, removed, commit, errors }.
 */
export async function syncFromGit({ git, by = "sync", profile } = {}) {
  const settings = await getSettings();
  const catalog = await loadCatalog();
  if (!settings.templatesRepoUrl) throw new Error("No template repository configured — set it under Sources");
  const repo = git.parseRepoUrl(settings.templatesRepoUrl);
  if (!repo) throw new Error(`Unsupported repository URL ${settings.templatesRepoUrl}`);
  try {
    const ref = settings.templatesBranch || await git.defaultBranch(repo);
    const commit = await git.headCommit(repo, ref);
    const dir = settings.templatesPath.replace(/^\/+|\/+$/g, "");
    const listed = (await git.listFilesWithSha(repo, commit, dir, undefined, MAX_FILES))
      .filter((f) => !/(^|\/)\.(git|github)\//.test(f.path));
    const cache = (await kvGet(K.src)) || {};
    const nextCache = {};
    const files = {};
    let total = 0;
    for (const f of listed) {
      const rel = dir ? f.path.slice(dir.length + 1) : f.path;
      let content = cache[f.path]?.sha === f.sha ? cache[f.path].content : undefined;
      if (content === undefined) {
        const got = await git.getFileBytes(repo, commit, f.path);
        if (!got) continue;
        if (got.data.length > MAX_FILE) continue;
        content = looksBinary(got.data) ? { b64: got.data.toString("base64") } : got.data.toString("utf8");
      }
      total += typeof content === "string" ? content.length : content.b64.length;
      if (total > MAX_TOTAL) throw new Error(`Template repository is larger than ${MAX_TOTAL >> 20} MB under ${dir || "/"} — point Sources at the templates folder`);
      files[rel] = content;
      nextCache[f.path] = { sha: f.sha, content };
    }
    await kvSet(K.src, nextCache);
    const found = discoverTemplates(files);
    const seen = new Set();
    const res = { added: 0, changed: 0, unchanged: 0, removed: 0, commit, errors: [] };
    for (const d of found) {
      const parsed = parseTemplate(d);
      if (!parsed.name) { res.errors.push(`${d.root}: no name`); continue; }
      const before = catalog.items.find((x) => x.id === `${parsed.name}@${parsed.version}`);
      const item = await upsert(catalog, parsed, d.files, {
        source: { kind: "git", repoUrl: settings.templatesRepoUrl, webUrl: repo.webUrl, ref, commit, root: dir ? `${dir}/${d.root}` : d.root },
        approval: settings.approval, by, profile,
      });
      seen.add(item.id);
      if (!before) res.added++; else if (before.digest !== item.digest) res.changed++; else res.unchanged++;
    }
    for (const it of catalog.items) {
      if (it.source?.kind === "git" && !seen.has(it.id) && it.state !== "removed") {
        addHistory(it, { by, action: "removed", text: "No longer in the template repository" });
        it.state = "removed"; res.removed++;
      }
    }
    catalog.syncedAt = new Date().toISOString();
    catalog.source = { repoUrl: settings.templatesRepoUrl, webUrl: repo.webUrl, ref, commit, path: dir, found: found.length };
    catalog.lastError = null;
    await saveCatalog(catalog);
    return res;
  } catch (e) {
    catalog.lastError = { at: new Date().toISOString(), message: e.message };
    await saveCatalog(catalog);
    throw e;
  }
}

/**
 * Add a template that is not in Git: an OpenShift Template pasted as YAML, or
 * a packaged Helm chart (.tgz). It is checked like any other and is never
 * auto-approved — someone uploaded it by hand, so a reviewer approves it.
 */
export async function addUploaded({ files, by, profile }) {
  const found = discoverTemplates(files);
  if (!found.length) throw new Error("No template found — expected a Helm chart (Chart.yaml), an OpenShift Template (kind: Template) or a Kustomize base with tcs-template.yaml");
  const catalog = await loadCatalog();
  const out = [];
  for (const d of found) {
    const parsed = parseTemplate(d);
    if (!parsed.name) throw new Error("The template has no name");
    const exists = catalog.items.find((x) => x.id === `${parsed.name}@${parsed.version}` && x.state !== "removed");
    if (exists && exists.digest !== filesDigest(d.files)) throw new Error(`${parsed.name} ${parsed.version} already exists with different content — bump the version`);
    out.push(await upsert(catalog, parsed, d.files, { source: { kind: "upload", by, at: new Date().toISOString() }, approval: "reviewer", by, profile }));
  }
  await saveCatalog(catalog);
  return out;
}

/**
 * approve | reject | retire | reopen. Approving a version whose checks failed
 * needs `isAdmin` and a reason — it is recorded as an exception.
 */
export async function decide(id, { decision, reason = "", by, isAdmin = false }) {
  const catalog = await loadCatalog();
  const t = catalog.items.find((x) => x.id === id);
  if (!t) throw Object.assign(new Error(`Template ${id} not found`), { status: 404 });
  const why = String(reason || "").trim();
  const now = new Date().toISOString();
  if (decision === "approve") {
    if (!["proposed", "rejected"].includes(t.state)) throw new Error(`${id} is ${t.state}`);
    if (!t.checks?.ok) {
      if (!isAdmin) throw Object.assign(new Error("A check failed: only an administrator can approve it, with a reason"), { status: 403 });
      if (why.length < REASON_MIN) throw new Error(`Give a reason of at least ${REASON_MIN} characters for approving a version whose checks failed`);
      t.exception = { by, at: now, reason: why, failing: (t.checks?.items || []).filter((i) => !i.ok).map((i) => i.label) };
    }
    t.state = "approved"; t.note = null;
  } else if (decision === "reject") {
    if (why.length < 5) throw new Error("Say why it is rejected");
    t.state = "rejected"; t.note = why;
  } else if (decision === "retire") {
    if (t.state !== "approved") throw new Error("Only an approved version can be retired");
    t.state = "retired"; t.note = why || "Retired";
  } else if (decision === "reopen") {
    if (!["rejected", "retired"].includes(t.state)) throw new Error(`${id} is ${t.state}`);
    t.state = "proposed"; t.note = "Reopened for review";
  } else throw new Error("decision must be approve, reject, retire or reopen");
  t.decidedBy = by; t.decidedAt = now;
  addHistory(t, { by, action: decision, text: why || decision });
  await saveCatalog(catalog);
  return t;
}

/** Re-run the checks of one version (after a tool upgrade, say). */
export async function recheck(id, { profile, approval } = {}) {
  const catalog = await loadCatalog();
  const t = catalog.items.find((x) => x.id === id);
  if (!t) throw Object.assign(new Error(`Template ${id} not found`), { status: 404 });
  const files = await templateFiles(id);
  if (!files) throw new Error("The template's files are not stored — sync again");
  t.checks = await checkTemplate(t, files, { profile });
  if (t.state === "proposed" && t.checks.ok && !/-/.test(t.version) && (approval || (await getSettings()).approval) === "checks" && t.source?.kind === "git") {
    t.state = "approved"; t.decidedBy = "policy: all checks passed"; t.decidedAt = new Date().toISOString(); t.note = null;
    addHistory(t, { by: "policy", action: "approved", text: "All checks passed on re-check" });
  }
  await saveCatalog(catalog);
  return t;
}

export async function approvedTemplates() { return latestApproved((await loadCatalog()).items); }

/** Remember which applications a version built — "Used by N apps". */
export async function markUsed(ids, appKey) {
  const catalog = await loadCatalog();
  let changed = false;
  for (const id of ids) {
    const t = catalog.items.find((x) => x.id === id);
    if (t && !(t.usedBy || []).includes(appKey)) { t.usedBy = [...(t.usedBy || []), appKey].slice(-500); changed = true; }
  }
  if (changed) await saveCatalog(catalog);
}

/** Catalog list: newest version first within each name. */
export async function listCatalog() {
  const c = await loadCatalog();
  const items = [...c.items].sort((a, b) => a.name.localeCompare(b.name) || cmpSemver(b.version, a.version));
  return { items: items.map(summary), syncedAt: c.syncedAt, source: c.source, lastError: c.lastError };
}

export async function getTemplate(id) {
  const c = await loadCatalog();
  const t = c.items.find((x) => x.id === id);
  if (!t) return null;
  const files = await templateFiles(id);
  return { ...summary(t), schema: t.schema, defaults: t.defaults, valuesMap: t.valuesMap, kustomize: t.kustomize, readme: t.readme, problems: t.problems, checks: t.checks, history: t.history || [], files: files ? Object.keys(files).sort() : [], digest: t.digest };
}

/** The full stored item (with schema and defaults), for planning. */
export async function getItem(id) { return (await loadCatalog()).items.find((x) => x.id === id) || null; }

export { deepMerge };
