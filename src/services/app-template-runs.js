// Bring your own templates — onboarding runs.
//
// One run = one requirement document onboarded onto one cluster/namespace:
//
//   plan     read the document (tables first, the model only for prose),
//            match each tier to an approved template, fill the values the
//            template's schema declares, validate them
//   review   a person edits values, swaps a template, confirms assumptions;
//            every change is recorded with who made it
//   render   deterministic: same values → same objects → same fingerprint;
//            the namespace baseline (network policies, config) and tiers no
//            template fits come from the built-in generator
//   deliver  apply now (the agent's own deploy, dry run and verification),
//            or a pull request to the GitOps repository for Argo CD
//
// Runs are hub records (kv store), filed under the target cluster.

import yaml from "js-yaml";
import { kvGet, kvSet } from "../utils/kv-store.js";
import { parseMarkdownText } from "./doc-parser.js";
import { extractDeterministic } from "./ais-extractor.js";
import { generateManifests } from "./manifest-generator.js";
import { cisCheckManifests } from "./manifest-scan.js";
import {
  matchTier, valuesForTier, validateValues, stampObjects, restrictedCheck, fingerprint,
  gitopsFiles, prBody, isSecurityPath, schemaAt, tierProtocol, getPath,
} from "./app-templates.js";
import { renderTemplate } from "./app-template-render.js";
import * as CAT from "./app-template-catalog.js";

const K = { index: "apptpl:runs", run: (id) => `apptpl:run:${id}`, seq: (y) => `apptpl:seq:${y}` };
const RUN_RE = /^ONB-\d{4}-\d{4,}$/;
export const isRunId = (s) => RUN_RE.test(String(s || ""));

async function nextId() {
  const y = new Date().getUTCFullYear();
  const n = Number((await kvGet(K.seq(y))) || 0) + 1;
  await kvSet(K.seq(y), n);
  return `ONB-${y}-${String(n).padStart(4, "0")}`;
}

async function save(run) {
  run.updatedAt = new Date().toISOString();
  await kvSet(K.run(run.id), run);
  const idx = (await kvGet(K.index)) || [];
  const row = { id: run.id, cluster: run.cluster, appName: run.appName, namespace: run.namespace, status: run.status, tiers: run.tiers.length, templated: run.tiers.filter((t) => t.template).length, by: run.by, createdAt: run.createdAt, updatedAt: run.updatedAt, pr: run.pr ? { number: run.pr.number, url: run.pr.url, state: run.pr.state } : null };
  await kvSet(K.index, [row, ...idx.filter((r) => r.id !== run.id)].slice(0, 500));
  return run;
}

export async function getRun(id) { return isRunId(id) ? kvGet(K.run(id)) : null; }
export async function listRuns({ cluster, limit = 30 } = {}) {
  const idx = (await kvGet(K.index)) || [];
  return idx.filter((r) => !cluster || r.cluster === cluster).slice(0, limit);
}

const history = (run, by, kind, text) => { run.history = [...(run.history || []), { at: new Date().toISOString(), by, kind, text }].slice(-200); };

const tplRef = (t) => ({ id: t.id, name: t.name, version: t.version, type: t.type, commit: t.source?.commit || null, repoUrl: t.source?.kind === "git" ? t.source.repoUrl : null, root: t.source?.root || null });

/** What the built-in generator will use for a tier — shown so the review is complete. */
function builtinRows(tier) {
  const rows = [];
  const add = (path, value, note) => { if (value !== undefined && value !== null && value !== "") rows.push({ path, value, source: "document", note }); };
  add("image", tier.image, "Tier table · image"); add("port", tier.port, "Tier table · port");
  add("replicas", tier.replicas?.min, "Tier table · replicas");
  add("expose", tier.expose || undefined, "Tier table · expose externally");
  if (tier.storage) add("storage", tier.storage.size, "Tier table · storage");
  return rows;
}

/** (Re)compute one tier: values, rows, validation. */
async function compute(run, tp) {
  const tier = (run.ais.tiers || []).find((t) => t.name === tp.tier);
  if (!tp.template) {
    Object.assign(tp, { values: {}, rows: builtinRows(tier), notApplied: [], assumptions: [], validation: { ok: true, errors: [] } });
    return tp;
  }
  const t = await CAT.getItem(tp.template.id);
  if (!t) {
    Object.assign(tp, { values: {}, rows: [], notApplied: [], assumptions: [], validation: { ok: false, errors: [{ path: "", message: `Template ${tp.template.id} is no longer in the catalog`, detail: "", fix: "Change the template." }] } });
    return tp;
  }
  const v = valuesForTier(tier, t, run.ais, { extractedBy: run.extractedBy, edits: tp.edits || {}, confirmed: tp.confirmed || [] });
  const val = validateValues(t, v.values);
  const assumptionsConfirmed = (tp.confirmed || []).filter((p) => v.rows.some((r) => r.path === p && r.source === "confirmed"));
  Object.assign(tp, { values: v.values, rows: v.rows, notApplied: v.notApplied, assumptions: v.assumptions, assumptionsConfirmed, validation: { ok: val.ok, errors: val.errors } });
  return tp;
}

/**
 * Plan a run from a requirement. `extractAI(parsedDoc)` is the model-backed
 * extractor, used only when the document has no tables the reader understands.
 */
export async function planRun({ requirement, namespace, cluster, by, source = {}, extractAI }) {
  const text = String(requirement || "");
  if (!text.trim()) throw new Error("Provide a requirement document");
  const parsed = parseMarkdownText(text);
  let ais = extractDeterministic(parsed), extractedBy = "document";
  if (!ais?.tiers?.length && extractAI) {
    ais = await extractAI(parsed);
    extractedBy = "ai";
  }
  if (!ais?.tiers?.length) throw new Error("No application tiers found in the document");
  if (namespace) ais.namespace = namespace;
  ais.namespace = ais.namespace || ais.appName;
  ais.appName = ais.appName || ais.namespace;
  if (!ais.namespace || !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(ais.namespace)) throw new Error(`Namespace "${ais.namespace || ""}" is not a valid name — set one`);
  const approved = await CAT.approvedTemplates();
  const order = ais.deployOrder?.length ? ais.deployOrder : ais.tiers.map((t) => t.name);
  const tiers = [];
  for (const name of [...order, ...ais.tiers.map((t) => t.name).filter((n) => !order.includes(n))]) {
    const tier = ais.tiers.find((t) => t.name === name);
    if (!tier || tiers.some((x) => x.tier === name)) continue;
    const m = matchTier(tier, approved);
    tiers.push({
      tier: tier.name, role: tier.role, protocol: tierProtocol(tier), image: tier.image || null, expose: !!tier.expose,
      match: { by: m.by, reason: m.reason, candidates: m.candidates },
      template: m.template ? tplRef(m.template) : null, edits: {}, confirmed: [],
    });
  }
  const run = {
    id: await nextId(), cluster, namespace: ais.namespace, appName: ais.appName,
    source: { name: source.name || null, url: source.url || null, chars: text.length },
    extractedBy, ais, tiers, status: "planned", by, createdAt: new Date().toISOString(), history: [],
  };
  for (const tp of run.tiers) await compute(run, tp);
  history(run, by, "plan", `${tiers.length} tiers · ${tiers.filter((t) => t.template).length} to templates · ${tiers.filter((t) => !t.template).length} to the built-in generator · values read by ${extractedBy === "ai" ? "the model from prose" : "the table reader"}`);
  return save(run);
}

/**
 * A reviewer's change to one tier: { template: "name@version" | "builtin",
 * set: { path: value }, unset: [path], confirm: [path] | "all" }.
 */
export async function updateTier(id, tierName, change, by) {
  const run = await getRun(id);
  if (!run) throw Object.assign(new Error(`Onboarding ${id} not found`), { status: 404 });
  if (["pr_open", "pr_merged"].includes(run.status)) throw new Error("A pull request is open for this onboarding — change the values in the pull request, or start a new onboarding");
  const tp = run.tiers.find((t) => t.tier === tierName);
  if (!tp) throw Object.assign(new Error(`Tier ${tierName} not found`), { status: 404 });
  const errBefore = new Map((tp.validation?.errors || []).map((e) => [e.path, e]));
  if (change.template !== undefined) {
    if (change.template === "builtin") { tp.template = null; history(run, by, "template", `${tierName}: built-in generator`); }
    else {
      const t = await CAT.getItem(String(change.template));
      if (!t || t.state !== "approved") throw new Error(`${change.template} is not an approved template`);
      tp.template = tplRef(t);
      history(run, by, "template", `${tierName}: ${t.name} ${t.version}`);
    }
    tp.edits = {}; tp.confirmed = [];
    tp.match = { ...tp.match, by: "reviewer", reason: "Chosen by the reviewer" };
  }
  for (const [path, value] of Object.entries(change.set || {})) {
    if (!/^[A-Za-z0-9_.-]+$/.test(path)) throw new Error(`Bad value path ${path}`);
    if (isSecurityPath(path)) throw new Error(`${path} is a security setting — it lives in the template, not in values`);
    const shown = (tp.rows || []).find((r) => r.path === path)?.value;
    const old = getPath(tp.values || {}, path) ?? shown;
    tp.edits = { ...(tp.edits || {}), [path]: value };
    const e = errBefore.get(path);
    history(run, by, e ? "fix" : "edit", `${tierName} · ${path}: ${old === undefined || old === "" ? "(not set)" : JSON.stringify(old)} → ${JSON.stringify(value)}${e ? ` (fixes: ${e.message})` : ""}`);
  }
  for (const path of [].concat(change.unset || [])) {
    tp.edits = { ...(tp.edits || {}), [path]: null };
    const e = errBefore.get(path);
    history(run, by, e ? "fix" : "edit", `${tierName} · ${path} dropped${e ? ` (fixes: ${e.message})` : ""}`);
  }
  if (change.confirm) {
    const list = change.confirm === "all" ? [...(tp.assumptions || [])] : [].concat(change.confirm);
    tp.confirmed = [...new Set([...(tp.confirmed || []), ...list])];
    tp.confirmedBy = by;
    if (list.length) history(run, by, "confirm", `${tierName} · confirmed ${list.join(", ")}`);
  }
  await compute(run, tp);
  run.status = "planned"; run.render = null;
  return save(run);
}

const TIER_KINDS = /^(ServiceAccount|PersistentVolumeClaim|Deployment|StatefulSet|Service|Route|Ingress|HorizontalPodAutoscaler|Job|CronJob|PodDisruptionBudget|ServiceMonitor)$/;
function ownerTier(o, names) {
  const app = o.metadata?.labels?.app;
  if (app && names.includes(app) && o.kind !== "NetworkPolicy") return app;
  if (!TIER_KINDS.test(o.kind)) return null;
  const n = o.metadata?.name || "";
  return names.find((t) => n === t || n.startsWith(`${t}-`)) || null;
}

const maskSecrets = (objs) => objs.map((o) => (o.kind === "Secret" ? { ...o, data: o.data ? Object.fromEntries(Object.keys(o.data).map((k) => [k, "<generated — not stored>"])) : undefined, stringData: o.stringData ? Object.fromEntries(Object.keys(o.stringData).map((k) => [k, "<generated — not stored>"])) : undefined } : o));
const dumpAll = (objs) => objs.map((o) => yaml.dump(o, { lineWidth: 120, noRefs: true }).trimEnd()).join("\n---\n") + "\n";

/**
 * Render a reviewed run. Returns { run, manifests, yaml } — the manifests and
 * YAML carry generated secret values for the deploy; the stored run does not.
 */
export async function renderRun(id, { by, profile } = {}) {
  const run = await getRun(id);
  if (!run) throw Object.assign(new Error(`Onboarding ${id} not found`), { status: 404 });
  for (const tp of run.tiers) await compute(run, tp);
  const invalid = run.tiers.filter((t) => !t.validation?.ok);
  if (invalid.length) {
    await save(run);
    throw Object.assign(new Error(`${invalid.length} tier(s) have values the template does not accept: ${invalid.map((t) => t.tier).join(", ")}`), { status: 409, code: "invalid_values" });
  }
  const open = run.tiers.flatMap((t) => (t.assumptions || []).map((p) => `${t.tier} · ${p}`));
  if (open.length) throw Object.assign(new Error(`Confirm ${open.length} assumption(s) first: ${open.slice(0, 4).join(", ")}${open.length > 4 ? " …" : ""}`), { status: 409, code: "unconfirmed" });

  // The built-in generator gives the namespace baseline and every tier no template covers.
  const gen = generateManifests(run.ais);
  const names = run.ais.tiers.map((t) => t.name);
  const templated = new Set(run.tiers.filter((t) => t.template).map((t) => t.tier));
  const baseline = [], builtinByTier = new Map();
  for (const m of gen.manifests) {
    const o = m.json;
    const owner = ownerTier(o, names);
    if (!owner) baseline.push(o);
    else if (!templated.has(owner)) { if (!builtinByTier.has(owner)) builtinByTier.set(owner, []); builtinByTier.get(owner).push(o); }
  }
  const tiers = [];
  const errors = [];
  for (const tp of run.tiers) {
    if (!tp.template) {
      const objs = builtinByTier.get(tp.tier) || [];
      tiers.push({ tier: tp.tier, template: null, tool: "built-in generator", objects: objs, count: objs.length, fingerprint: fingerprint(objs), notes: [] });
      continue;
    }
    const t = await CAT.getItem(tp.template.id);
    const files = await CAT.templateFiles(tp.template.id);
    if (!t || !files) { errors.push(`${tp.tier}: template ${tp.template.id} is not available`); continue; }
    const v = validateValues(t, tp.values);
    try {
      const r = await renderTemplate(t, files, { release: tp.tier, namespace: run.namespace, values: v.effective });
      const st = stampObjects(r.objects, { tier: tp.tier, namespace: run.namespace, appName: run.appName, template: { ...t, commit: tp.template.commit } });
      if (st.errors.length) { errors.push(...st.errors.map((e) => `${tp.tier}: ${e}`)); continue; }
      const notes = [...st.notes];
      if (r.generated?.length) notes.push(`Generated by the template: ${r.generated.join(", ")}`);
      const callers = (run.ais.networkPolicies || []).some((n) => n.allowed && n.to === tp.tier);
      if (callers && !st.objects.some((o) => o.kind === "Service" && o.metadata?.name === tp.tier)) notes.push(`No Service named ${tp.tier} — callers in the document address it as ${tp.tier}`);
      tiers.push({ tier: tp.tier, template: tp.template, tool: r.tool, objects: st.objects, count: st.objects.length, fingerprint: fingerprint(st.objects), notes });
    } catch (e) { errors.push(`${tp.tier}: ${e.message}`); }
  }
  // Two tiers must not render the same object.
  const seen = new Map();
  for (const o of baseline) seen.set(`${o.kind}/${o.metadata?.name}`, "namespace baseline");
  for (const t of tiers) for (const o of t.objects) {
    const k = `${o.kind}/${o.metadata?.name}`;
    if (seen.has(k)) errors.push(`${t.tier} renders ${k}, which ${seen.get(k)} already creates`);
    else seen.set(k, t.tier);
  }
  if (errors.length) {
    history(run, by, "render-failed", errors.slice(0, 5).join(" · "));
    await save(run);
    throw Object.assign(new Error(errors.slice(0, 6).join(" · ")), { status: 422, code: "render_failed", errors });
  }
  const all = [...baseline, ...tiers.flatMap((t) => t.objects)];
  const restricted = restrictedCheck(all);
  const c = cisCheckManifests(all, { profile });
  const scored = (c.controls || []).filter((x) => x.status !== "N/A");
  const cis = { passed: scored.filter((x) => x.status === "PASS").length, total: scored.length, profile: c.profile?.name ? `${c.profile.name} ${c.profile.version || ""}`.trim() : null, failing: scored.filter((x) => x.status !== "PASS").map((x) => `${x.id} ${x.title}`) };
  // What changed since the last render of the same app on the same cluster.
  const prevRow = (await listRuns({ cluster: run.cluster, limit: 200 })).find((r) => r.id !== run.id && r.namespace === run.namespace && ["rendered", "applied", "pr_open", "pr_merged"].includes(r.status));
  let previous = null;
  if (prevRow) {
    const prev = await getRun(prevRow.id);
    if (prev?.render) {
      const before = new Map(prev.render.tiers.map((t) => [t.tier, t]));
      previous = {
        id: prev.id, at: prev.render.at,
        tiers: tiers.map((t) => ({ tier: t.tier, change: !before.has(t.tier) ? "new" : before.get(t.tier).fingerprint === t.fingerprint ? "same" : "changed", before: before.get(t.tier)?.fingerprint || null })),
        removed: [...before.keys()].filter((k) => !tiers.some((t) => t.tier === k)),
      };
    }
  }
  run.render = {
    at: new Date().toISOString(), by,
    tiers: tiers.map((t) => ({ ...t, objects: maskSecrets(t.objects) })),
    baseline: maskSecrets(baseline),
    checks: { restricted, cis },
    totals: { tiers: tiers.length, objects: all.length, templated: tiers.filter((t) => t.template).length },
    previous,
  };
  run.status = "rendered";
  history(run, by, "render", `${all.length} objects · CIS ${cis.passed}/${cis.total} · restricted ${restricted.ok ? "pass" : `${restricted.findings.length} finding(s)`}`);
  await save(run);
  return { run, manifests: all, yaml: dumpAll(all) };
}

/** The UI reports the dry run / deploy it ran through the agent's own deploy. */
export async function recordDelivery(id, { kind, ok, cluster, deployId, changeRequest, by }) {
  const run = await getRun(id);
  if (!run) throw Object.assign(new Error(`Onboarding ${id} not found`), { status: 404 });
  if (!run.render) throw new Error("Render first");
  if (kind === "dry-run") {
    run.render.checks.dryRun = { ok: !!ok, cluster: cluster || run.cluster, at: new Date().toISOString() };
    history(run, by, "dry-run", ok ? "Server-side dry run passed" : "Server-side dry run failed");
  } else if (kind === "applied") {
    run.status = "applied";
    run.applied = { deployId: deployId || null, changeRequest: changeRequest || null, at: new Date().toISOString(), by };
    history(run, by, "applied", `Applied${deployId ? ` as ${deployId}` : ""}${changeRequest ? ` · ${changeRequest}` : ""}`);
    await CAT.markUsed(run.tiers.filter((t) => t.template).map((t) => t.template.id), `${run.cluster}/${run.namespace}`);
  } else throw new Error("kind must be dry-run or applied");
  return save(run);
}

/**
 * Open the GitOps pull request. deps: { git (git-providers), snow: { createChangeRequest } }.
 */
export async function openPullRequest(id, { git, snow, by }) {
  const run = await getRun(id);
  if (!run) throw Object.assign(new Error(`Onboarding ${id} not found`), { status: 404 });
  if (!run.render) throw new Error("Render the onboarding first");
  if (run.pr && run.pr.state === "open") return run;
  const settings = await CAT.getSettings();
  if (!settings.appsRepoUrl) throw new Error("No GitOps repository configured — set it under Sources");
  const repo = git.parseRepoUrl(settings.appsRepoUrl);
  if (!repo) throw new Error(`Unsupported repository URL ${settings.appsRepoUrl}`);
  if (!repo.configured) throw new Error(`No Git token for ${repo.host} (${repo.tokenEnv}) — add it to the server's secret`);
  const base = settings.appsBranch || await git.defaultBranch(repo);
  const { files, secretsNotCommitted, applications } = gitopsFiles(run, settings);
  for (const f of files) {
    const cur = await git.getFile(repo, base, f.path).catch(() => null);
    if (cur) { f.sha = cur.sha; f.action = "update"; } else f.action = "create";
  }
  let change = null;
  if (snow?.createChangeRequest) {
    const cr = snow.createChangeRequest({
      shortDescription: `Onboard ${run.appName} to ${run.cluster}/${run.namespace} via GitOps (${run.tiers.length} tiers)`,
      description: run.tiers.map((t) => ` - ${t.tier}: ${t.template ? `${t.template.name} ${t.template.version}` : "built-in generator"}`).join("\n"),
      type: "normal", category: "Software", risk: "low",
      implementationPlan: `Merge the pull request in ${repo.webUrl}; Argo CD (${settings.argoNamespace}) syncs ${applications} Application(s). Onboarding ${run.id}.`,
      backoutPlan: "Revert the pull request; Argo CD removes or restores the objects on sync.",
      testPlan: `App Deployment Agent verification of namespace ${run.namespace}: rollout, stability, service wiring, route access.`,
    }).then((r) => ({ number: r?.number || r?.result?.number || null, sysId: r?.sys_id || r?.result?.sys_id || null })).catch(() => null);
    change = await Promise.race([cr, new Promise((r) => setTimeout(() => r(null), 6000))]);
  }
  const slugApp = String(run.appName).toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 40);
  const title = `Onboard ${run.appName} (${run.tiers.length} tiers) · from requirement document`;
  const body = prBody(run, { change, secretsNotCommitted, files });
  const pr = await git.openChange(repo, { base, branch: `onboard/${slugApp}-${run.id.toLowerCase()}`, title, body, files, labels: ["app-onboarding", "gitops"] });
  run.pr = { ...pr, state: "open", checks: "none", repo: repo.webUrl, files: files.map((f) => ({ path: f.path, lines: f.content.split("\n").length, action: f.action })), secretsNotCommitted, applications, openedBy: by, openedAt: new Date().toISOString() };
  run.change = change;
  run.status = "pr_open";
  history(run, by, "pr", `Pull request #${pr.number} opened${change?.number ? ` · ${change.number}` : ""}`);
  await CAT.markUsed(run.tiers.filter((t) => t.template).map((t) => t.template.id), `${run.cluster}/${run.namespace}`);
  return save(run);
}

export async function refreshPullRequest(id, { git }) {
  const run = await getRun(id);
  if (!run?.pr) return run;
  const settings = await CAT.getSettings();
  const repo = git.parseRepoUrl(settings.appsRepoUrl || run.pr.repo);
  if (!repo) return run;
  const s = await git.changeStatus(repo, run.pr.number);
  if (s.state !== run.pr.state || s.checks !== run.pr.checks) {
    run.pr = { ...run.pr, state: s.state, checks: s.checks, mergeSha: s.mergeSha, checkedAt: new Date().toISOString() };
    if (s.state === "merged") { run.status = "pr_merged"; history(run, "git", "pr", `Pull request #${run.pr.number} merged — Argo CD syncs it`); }
    if (s.state === "closed") { run.status = "pr_closed"; history(run, "git", "pr", `Pull request #${run.pr.number} closed without merging`); }
    await save(run);
  }
  return run;
}

/** Open pull requests to look at on the background poll. */
export async function openPullRequests() {
  return ((await kvGet(K.index)) || []).filter((r) => r.status === "pr_open").map((r) => r.id);
}

export { schemaAt };
