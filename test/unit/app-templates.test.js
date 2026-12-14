import { describe, it, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "apptpl-test-"));
const E = await import("../../src/services/app-templates.js");
const RENDER = await import("../../src/services/app-template-render.js");
const CAT = await import("../../src/services/app-template-catalog.js");
const RUNS = await import("../../src/services/app-template-runs.js");
const GIT = await import("../../src/services/remediation/git-providers.js");

const has = (bin) => { try { execFileSync(bin, ["version"], { stdio: "ignore" }); return true; } catch { return false; } };
const HELM = has(process.env.HELM_BIN || "helm");
const KUSTOMIZE = has(process.env.KUSTOMIZE_BIN || "kustomize");

const ROOT = new URL("../../deploy/app-templates/", import.meta.url).pathname;
const repoFiles = () => {
  const files = {};
  const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else files[path.relative(ROOT, p)] = readFileSync(p, "utf8"); } };
  walk(ROOT);
  return files;
};
const BOUTIQUE = readFileSync(new URL("../../docs/sample-requirements/04-ecommerce-online-boutique.md", import.meta.url), "utf8");

const fakeGit = (files, commit = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678") => ({
  parseRepoUrl: GIT.parseRepoUrl,
  defaultBranch: async () => "main",
  headCommit: async () => commit,
  listFilesWithSha: async () => Object.keys(files).map((p) => ({ path: p, sha: E.sha256(String(files[p])).slice(0, 12) })),
  getFileBytes: async (_r, _ref, p) => (files[p] === undefined ? null : { data: Buffer.from(files[p]), sha: "x" }),
});

describe("discovery and parsing", () => {
  it("finds Helm charts, Kustomize bases with metadata, and OpenShift Templates", () => {
    const found = E.discoverTemplates(repoFiles());
    const by = Object.fromEntries(found.map((f) => [f.root, f.type]));
    assert.equal(by["web-service"], "helm");
    assert.equal(by["grpc-service"], "helm");
    assert.equal(by["redis-cache"], "helm");
    assert.equal(by["batch-job"], "kustomize");
    assert.equal(by["openshift/postgres-statefulset.yaml"], "openshift");
  });
  it("a Kustomize base without tcs-template.yaml is not a template; a vendored subchart belongs to its parent", () => {
    const found = E.discoverTemplates({ "base/kustomization.yaml": "resources: []", "app/Chart.yaml": "name: app\nversion: 1.0.0", "app/charts/dep/Chart.yaml": "name: dep\nversion: 0.1.0" });
    assert.deepEqual(found.map((f) => f.root), ["app"]);
    assert.ok(found[0].files["charts/dep/Chart.yaml"]);
  });
  it("parses Helm metadata, schema and defaults; flags a missing schema and unvendored dependencies", () => {
    const files = repoFiles();
    const web = E.parseTemplate(E.discoverTemplates(files).find((f) => f.root === "web-service"));
    assert.equal(web.name, "web-service"); assert.equal(web.version, "3.4.0"); assert.equal(web.owner, "platform-team");
    assert.deepEqual(web.match.protocols, ["http"]); assert.equal(web.match.exposed, true);
    assert.equal(web.defaults.replicas, 2); assert.ok(web.schema.properties.image);
    const bad = E.parseTemplate({ type: "helm", files: { "Chart.yaml": "name: x\nversion: 1.0.0\ndependencies:\n  - name: pg\n    version: 1.x", "values.yaml": "a: 1" } });
    assert.ok(bad.problems.some((p) => /values\.schema\.json/.test(p)));
    assert.ok(bad.problems.some((p) => /not vendored/.test(p)));
  });
  it("turns OpenShift Template parameters into a strict schema", () => {
    const pg = E.parseTemplate(E.discoverTemplates(repoFiles()).find((f) => f.type === "openshift"));
    assert.equal(pg.version, "2.2.0");
    assert.equal(pg.schema.additionalProperties, false);
    assert.deepEqual(pg.schema.required, ["NAME"]);
    assert.ok(pg.schema.properties.POSTGRESQL_PASSWORD["x-generated"]);
    assert.deepEqual(pg.match.images, ["*postgres*"]);
  });
  it("rejects remote Kustomize resources", () => {
    const k = E.parseTemplate({ type: "kustomize", files: { "kustomization.yaml": "resources:\n  - https://github.com/x/y//base", "tcs-template.yaml": "name: k\nversion: 1.0.0\nschema: { type: object }" } });
    assert.ok(k.problems.some((p) => /Remote resources/.test(p)));
  });
  it("digests file content so a change under the same version is visible", () => {
    assert.notEqual(E.filesDigest({ a: "1" }), E.filesDigest({ a: "2" }));
    assert.equal(E.filesDigest({ a: "1", b: "2" }), E.filesDigest({ b: "2", a: "1" }));
  });
});

describe("matching tiers to templates", () => {
  const T = (name, match) => ({ name, version: "1.0.0", match: { roles: [], protocols: [], images: [], ...match } });
  const tpls = [T("web", { roles: ["frontend"], protocols: ["http"], exposed: true }), T("grpc", { roles: ["app"], protocols: ["grpc"], exposed: false }), T("redis", { images: ["*redis*"], roles: ["database"] })];
  it("image beats role; protocol comes from the probes", () => {
    assert.equal(E.matchTier({ name: "cart", role: "database", image: "docker.io/redis:7", port: 6379 }, tpls).template.name, "redis");
    const m = E.matchTier({ name: "cartservice", role: "app", image: "x/cart:1", port: 7070, probes: { liveness: { type: "grpc" } } }, tpls);
    assert.equal(m.template.name, "grpc"); assert.equal(m.by, "protocol");
  });
  it("falls back to the built-in generator when nothing fits — a TCP tool is not a gRPC service", () => {
    const m = E.matchTier({ name: "loadgenerator", role: "app", image: "x/load:1", port: 8089 }, tpls);
    assert.equal(m.template, null);
    assert.match(m.reason, /built-in generator/);
  });
  it("an exposed-only template never takes an internal tier", () => {
    assert.equal(E.matchTier({ name: "api", role: "frontend", port: 8080, protocol: "http", expose: false }, tpls).template, null);
  });
  it("uses the newest approved version", () => {
    const list = [{ name: "a", version: "1.2.0", state: "approved" }, { name: "a", version: "1.10.0", state: "approved" }, { name: "a", version: "2.0.0", state: "proposed" }];
    assert.equal(E.latestApproved(list)[0].version, "1.10.0");
  });
});

describe("values and validation", () => {
  const files = repoFiles();
  const tpl = (root) => E.parseTemplate(E.discoverTemplates(files).find((f) => f.root === root));
  const tier = { name: "frontend", role: "frontend", image: "reg/frontend:v1", port: 8080, replicas: { min: 1, max: 1 }, envVars: [{ name: "PORT", value: "8080" }, { name: "DB_PASSWORD", fromSecret: "db", secretKey: "password" }], resources: {}, expose: true };
  it("sets only values the schema declares, each with where it came from", () => {
    const v = E.valuesForTier(tier, tpl("web-service"), { tiers: [tier, { name: "checkout" }], networkPolicies: [{ from: "checkout", to: "frontend", allowed: true }, { from: "internet", to: "frontend", allowed: true }] });
    assert.equal(v.values.image, "reg/frontend:v1");
    assert.equal(v.values.fullnameOverride, "frontend");
    assert.deepEqual(v.values.networkPolicy.from, ["checkout"]);
    assert.equal(v.rows.find((r) => r.path === "image").source, "document");
    assert.ok(v.notApplied.some((n) => n.fact === "secretEnv")); // web-service has no secret env value
    assert.ok(v.rows.some((r) => r.source === "template" && r.path === "probes.path"));
  });
  it("an unstated resource with no template default becomes an assumption to confirm", () => {
    const t = { name: "t", version: "1.0.0", schema: { type: "object", properties: { resources: { type: "object", properties: { limits: { type: "object", properties: { memory: { type: "string" } } } } } } }, defaults: {} };
    const v = E.valuesForTier({ name: "x", role: "app" }, t, {});
    assert.deepEqual(v.assumptions, ["resources.limits.memory"]);
    assert.equal(v.rows[0].source, "assumption");
    const c = E.valuesForTier({ name: "x", role: "app" }, t, {}, { confirmed: ["resources.limits.memory"] });
    assert.deepEqual(c.assumptions, []);
    assert.equal(c.rows[0].source, "confirmed");
  });
  it("schema rules stop a value in plain words (if/then minimum for exposed services)", () => {
    const v = E.validateValues(tpl("web-service"), { image: "reg/frontend:v1", replicas: 1 });
    assert.equal(v.ok, false);
    const e = v.errors.find((x) => x.path === "replicas");
    assert.match(e.message, /replicas = 1/); assert.match(e.detail, /minimum 2/); assert.match(e.fix, /at least 2/);
  });
  it("an unknown value is refused because the template does not allow it", () => {
    const v = E.validateValues(tpl("redis-cache"), { auth: { existingSecret: "s" }, extra: true });
    assert.ok(v.errors.some((x) => x.path === "extra" && /additionalProperties: false/.test(x.detail)));
  });
  it("security settings can never come from values", () => {
    const v = E.validateValues(tpl("grpc-service"), { image: "a/b:1", hostNetwork: true });
    assert.ok(v.errors.some((x) => x.path === "hostNetwork" && /cannot be set from values/.test(x.message)));
    assert.deepEqual(E.securityPaths({ properties: { podSecurityContext: {}, a: { properties: { privileged: {} } } } }), ["podSecurityContext", "a.privileged"]);
  });
  it("a reviewer edit wins and is labelled", () => {
    const v = E.valuesForTier(tier, tpl("web-service"), {}, { edits: { replicas: 3 } });
    assert.equal(v.values.replicas, 3);
    assert.equal(v.rows.find((r) => r.path === "replicas").source, "reviewer");
  });
});

describe("OpenShift Template processing", () => {
  const text = readFileSync(path.join(ROOT, "openshift/postgres-statefulset.yaml"), "utf8");
  it("substitutes ${P} in strings and ${{P}} as typed values; generates expressions", () => {
    const r = E.processOpenShiftTemplate(text, { NAME: "orders-db", REPLICAS: "1" }, { rand: () => 0 });
    assert.deepEqual(r.errors, []);
    const sts = r.objects.find((o) => o.kind === "StatefulSet");
    assert.equal(sts.metadata.name, "orders-db");
    assert.equal(sts.spec.replicas, 1);
    assert.equal(sts.spec.template.spec.containers[0].ports[0].containerPort, 5432);
    assert.deepEqual(r.generated.sort(), ["POSTGRESQL_PASSWORD", "POSTGRESQL_USER"]);
    assert.equal(r.objects.find((o) => o.kind === "Secret").stringData["database-user"], "useraaaaaa");
    assert.equal(sts.metadata.labels.template, "postgres-statefulset");
  });
  it("a required parameter must be given", () => {
    assert.match(E.processOpenShiftTemplate(text, {}).errors[0], /NAME is required/);
  });
  it("generate expressions honour classes and counts", () => {
    assert.match(E.generateFrom("[a-z0-9]{12}"), /^[a-z0-9]{12}$/);
    assert.match(E.generateFrom("\\d{4}"), /^\d{4}$/);
  });
});

describe("after render: stamping, restricted check, fingerprint", () => {
  const dep = { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web" }, spec: { selector: { matchLabels: { "app.kubernetes.io/name": "web" } }, template: { metadata: { labels: { "app.kubernetes.io/name": "web" } }, spec: { containers: [{ name: "c", image: "i", securityContext: { allowPrivilegeEscalation: false, runAsNonRoot: true, capabilities: { drop: ["ALL"] }, seccompProfile: { type: "RuntimeDefault" } } }] } } } };
  it("puts objects in the namespace, adds ownership labels and the app pod label, refuses cluster-scoped kinds", () => {
    const st = E.stampObjects([dep, { kind: "ClusterRole", metadata: { name: "x" } }, { kind: "Widget", metadata: { name: "w" } }], { tier: "frontend", namespace: "shop", appName: "shop", template: { name: "web-service", version: "3.4.0" } });
    assert.equal(st.objects.length, 1);
    const o = st.objects[0];
    assert.equal(o.metadata.namespace, "shop");
    assert.equal(o.spec.template.metadata.labels.app, "frontend");
    assert.deepEqual(o.spec.selector.matchLabels, { "app.kubernetes.io/name": "web" }); // selector untouched
    assert.equal(o.metadata.annotations["tcs.io/template"], "web-service@3.4.0");
    assert.equal(st.errors.length, 2);
  });
  it("restricted check names what breaks restricted-v2", () => {
    assert.equal(E.restrictedCheck([dep]).ok, true);
    const bad = JSON.parse(JSON.stringify(dep));
    bad.spec.template.spec.hostNetwork = true;
    bad.spec.template.spec.containers[0].securityContext = { privileged: true, runAsUser: 0 };
    const r = E.restrictedCheck([bad]);
    assert.equal(r.ok, false);
    for (const re of [/host namespace/, /privileged/, /allowPrivilegeEscalation/, /capabilities/, /runAsNonRoot/, /runAsUser 0/, /seccomp/]) assert.ok(r.findings.some((f) => re.test(f.issue)), re);
  });
  it("same objects, same fingerprint — key order and Secret values do not matter", () => {
    const a = [{ kind: "Secret", metadata: { name: "s" }, data: { p: "one" } }, dep];
    const b = [{ metadata: { name: "s" }, kind: "Secret", data: { p: "two" } }, JSON.parse(JSON.stringify(dep))];
    assert.equal(E.fingerprint(a), E.fingerprint(b));
    const c = JSON.parse(JSON.stringify(b)); c[1].metadata.name = "web2";
    assert.notEqual(E.fingerprint(a), E.fingerprint(c));
  });
});

describe("Kustomize overlay", () => {
  it("values become images, replicas, a merged config map, bindings and a tier prefix", () => {
    const t = { kustomize: { image: "app-image", workload: "w", configMap: "cfg", namePrefix: true, bindings: [{ value: "schedule", target: { kind: "CronJob", name: "batch-job" }, path: "/spec/schedule" }] } };
    const ov = RENDER.kustomizeOverlay(t, { image: "reg/job:2.1", replicas: 2, env: { B: "2", A: "1" }, schedule: "*/5 * * * *" }, "ns", "nightly");
    assert.deepEqual(ov.images, [{ name: "app-image", newName: "reg/job", newTag: "2.1" }]);
    assert.deepEqual(ov.replicas, [{ name: "w", count: 2 }]);
    assert.deepEqual(ov.configMapGenerator[0].literals, ["A=1", "B=2"]);
    assert.equal(ov.namePrefix, "nightly-");
    assert.deepEqual(yaml.load(ov.patches[0].patch), [{ op: "add", path: "/spec/schedule", value: "*/5 * * * *" }]);
  });
});

describe("GitOps change", () => {
  const run = {
    id: "ONB-2026-0001", appName: "shop", namespace: "shop", cluster: "cluster01", source: { name: "req.docx" },
    tiers: [
      { tier: "frontend", template: { name: "web-service", version: "3.4.0", type: "helm", commit: "abc123def456", repoUrl: "https://github.com/corp/tpl.git", root: "web-service" }, values: { image: "a/b:1" }, rows: [{ path: "image", source: "document" }] },
      { tier: "db", template: { name: "postgres", version: "2.2.0", type: "openshift" }, values: {}, rows: [] },
      { tier: "load", template: null, values: {}, rows: [] },
    ],
    render: {
      tiers: [{ tier: "frontend", fingerprint: "sha256:aa", objects: [] }, { tier: "db", fingerprint: "sha256:bb", objects: [{ kind: "Secret", metadata: { name: "db-credentials" } }, { kind: "StatefulSet", metadata: { name: "db" } }] }, { tier: "load", fingerprint: "sha256:cc", objects: [{ kind: "Deployment", metadata: { name: "load" } }] }],
      baseline: [{ kind: "NetworkPolicy", metadata: { name: "default-deny" } }],
      checks: { cis: { passed: 10, total: 10 }, restricted: { ok: true, findings: [] } },
    },
  };
  it("commits Helm values with a pinned chart source, rendered manifests otherwise, and never a Secret", () => {
    const g = E.gitopsFiles(run, { appsRepoUrl: "https://github.com/corp/apps.git", appsPath: "apps" });
    const paths = g.files.map((f) => f.path);
    assert.ok(paths.includes("apps/shop/frontend/values.yaml"));
    assert.ok(paths.includes("apps/shop/manifests/db.yaml"));
    assert.ok(paths.includes("apps/shop/manifests/load.yaml"));
    assert.ok(paths.includes("apps/shop/manifests/00-namespace-baseline.yaml"));
    assert.deepEqual(g.secretsNotCommitted, ["db-credentials"]);
    assert.ok(!g.files.some((f) => /kind: Secret/.test(f.content)));
    const apps = yaml.loadAll(g.files.find((f) => f.path.endsWith("argocd-application.yaml")).content);
    const fe = apps.find((a) => a.metadata.name === "shop-frontend");
    assert.equal(fe.spec.sources[0].targetRevision, "abc123def456");
    assert.deepEqual(fe.spec.sources[0].helm.valueFiles, ["$values/apps/shop/frontend/values.yaml"]);
    assert.deepEqual(fe.spec.destination, { name: "cluster01", namespace: "shop" });
    assert.equal(g.applications, 2);
  });
  it("the pull-request description carries the template per tier, checks and the secrets not committed", () => {
    const body = E.prBody(run, { change: { number: "CHG0031410" }, secretsNotCommitted: ["db-credentials"], files: [{ path: "x" }] });
    assert.match(body, /web-service 3\.4\.0 @ `abc123de`/);
    assert.match(body, /built-in generator/);
    assert.match(body, /CIS: 10\/10/);
    assert.match(body, /CHG0031410/);
    assert.match(body, /db-credentials/);
  });
});

describe("catalog: checks, policy approval, decisions", () => {
  beforeEach(() => { CAT._reset(); process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "apptpl-cat-")); });
  it("a template whose renderer is missing stays Proposed and says why", async () => {
    RENDER._setToolVersions({ helm: null, kustomize: null });
    await CAT.saveSettings({ templatesRepoUrl: "https://github.com/corp/tpl.git" }, "t");
    const res = await CAT.syncFromGit({ git: fakeGit(repoFiles()) });
    assert.equal(res.added, 5);
    const list = (await CAT.listCatalog()).items;
    const web = list.find((t) => t.name === "web-service");
    assert.equal(web.state, "proposed");
    assert.ok(web.checks.failing.includes("Renders offline"));
    // OpenShift Templates need no tool
    assert.equal(list.find((t) => t.name === "postgres-statefulset").state, "approved");
    RENDER._setToolVersions(null);
  });
  it("approving a failed version needs an administrator and a reason; it is recorded as an exception", async () => {
    RENDER._setToolVersions({ helm: null, kustomize: null });
    await CAT.saveSettings({ templatesRepoUrl: "https://github.com/corp/tpl.git" }, "t");
    await CAT.syncFromGit({ git: fakeGit(repoFiles()) });
    await assert.rejects(CAT.decide("web-service@3.4.0", { decision: "approve", by: "op", isAdmin: false }), /administrator/);
    await assert.rejects(CAT.decide("web-service@3.4.0", { decision: "approve", by: "admin", isAdmin: true, reason: "short" }), /at least 15/);
    const t = await CAT.decide("web-service@3.4.0", { decision: "approve", by: "admin", isAdmin: true, reason: "Helm is being added to the image this sprint" });
    assert.equal(t.state, "approved"); assert.equal(t.exception.by, "admin");
    const r = await CAT.decide("web-service@3.4.0", { decision: "retire", by: "admin", reason: "replaced" });
    assert.equal(r.state, "retired");
    RENDER._setToolVersions(null);
  });
  it("changed content under the same version goes back to Proposed; a removed template is kept as Removed", async () => {
    await CAT.saveSettings({ templatesRepoUrl: "https://github.com/corp/tpl.git" }, "t");
    const files = repoFiles();
    await CAT.syncFromGit({ git: fakeGit(files) });
    assert.equal((await CAT.getItem("postgres-statefulset@2.2.0")).state, "approved");
    const changed = { ...files, "openshift/postgres-statefulset.yaml": files["openshift/postgres-statefulset.yaml"].replace("value: appdb", "value: otherdb") };
    delete changed["batch-job/kustomization.yaml"]; delete changed["batch-job/tcs-template.yaml"];
    const res = await CAT.syncFromGit({ git: fakeGit(changed, "b".repeat(40)) });
    assert.equal(res.changed, 1); assert.equal(res.removed, 1);
    const pg = await CAT.getItem("postgres-statefulset@2.2.0");
    assert.equal(pg.state, "proposed"); assert.match(pg.note, /Content changed/);
    assert.equal((await CAT.getItem("batch-job@1.3.0")).state, "removed");
  });
  it("an uploaded template always waits for a reviewer", async () => {
    const added = await CAT.addUploaded({ files: { "pg.yaml": readFileSync(path.join(ROOT, "openshift/postgres-statefulset.yaml"), "utf8") }, by: "bob" });
    assert.equal(added[0].state, "proposed"); assert.equal(added[0].source.kind, "upload");
  });
  it("settings refuse unsafe values", async () => {
    await assert.rejects(CAT.saveSettings({ templatesRepoUrl: "ftp://x" }, "t"), /https/);
    await assert.rejects(CAT.saveSettings({ appsPath: "../etc" }, "t"), /not allowed/);
  });
});

describe("Helm and Kustomize render for real", { skip: !HELM || !KUSTOMIZE ? "helm/kustomize not on PATH" : false }, () => {
  before(() => RENDER._setToolVersions(null));
  it("every sample template passes every check", async () => {
    for (const d of E.discoverTemplates(repoFiles())) {
      const t = E.parseTemplate(d);
      const c = await CAT.checkTemplate(t, d.files);
      assert.equal(c.ok, true, `${t.name}: ${c.items.filter((i) => !i.ok).map((i) => i.detail).join("; ")}`);
      assert.equal(c.cis.passed, c.cis.total);
    }
  });
  it("Helm enforces the chart's own schema too", async () => {
    const d = E.discoverTemplates(repoFiles()).find((f) => f.root === "web-service");
    const t = E.parseTemplate(d);
    await assert.rejects(RENDER.renderTemplate(t, d.files, { release: "fe", namespace: "ns", values: { ...t.defaults, image: "a/b:1", replicas: 1 } }), /replicas/);
  });
});

describe("onboarding: plan → review → render → deliver", { skip: !HELM || !KUSTOMIZE ? "helm/kustomize not on PATH" : false }, () => {
  let run;
  before(async () => {
    CAT._reset(); process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "apptpl-run-"));
    RENDER._setToolVersions(null);
    await CAT.saveSettings({ templatesRepoUrl: "https://github.com/corp/tpl.git", appsRepoUrl: "https://github.com/corp/apps.git" }, "t");
    await CAT.syncFromGit({ git: fakeGit(repoFiles()) });
  });
  it("matches 11 tiers of the boutique to templates and leaves the load generator to the built-in generator", async () => {
    run = await RUNS.planRun({ requirement: BOUTIQUE, cluster: "cluster01", by: "alice", source: { name: "04-ecommerce-online-boutique.docx" } });
    assert.match(run.id, /^ONB-\d{4}-0001$/);
    assert.equal(run.tiers.length, 12);
    assert.equal(run.tiers.find((t) => t.tier === "cartservice").template.name, "grpc-service");
    assert.equal(run.tiers.find((t) => t.tier === "frontend").template.name, "web-service");
    assert.equal(run.tiers.find((t) => t.tier === "redis-cart").template.name, "redis-cache");
    assert.equal(run.tiers.find((t) => t.tier === "loadgenerator").template, null);
    assert.equal(run.tiers.find((t) => t.tier === "redis-cart").validation.ok, false); // auth secret required
  });
  it("render is refused until the values are valid; a reviewer's fix is recorded", async () => {
    await assert.rejects(RUNS.renderRun(run.id, { by: "alice" }), /does not accept|not accept/);
    await assert.rejects(RUNS.updateTier(run.id, "redis-cart", { set: { hostNetwork: true } }, "alice"), /security setting/);
    run = await RUNS.updateTier(run.id, "redis-cart", { set: { "auth.existingSecret": "redis-auth" } }, "alice");
    assert.equal(run.tiers.find((t) => t.tier === "redis-cart").validation.ok, true);
    assert.ok(run.history.some((h) => h.kind === "fix" && /auth\.existingSecret/.test(h.text)));
  });
  it("renders deterministically, with CIS and restricted checks on the whole set", async () => {
    const a = await RUNS.renderRun(run.id, { by: "alice" });
    assert.equal(a.run.status, "rendered");
    assert.equal(a.run.render.checks.restricted.ok, true);
    assert.equal(a.run.render.checks.cis.passed, a.run.render.checks.cis.total);
    assert.ok(a.manifests.some((m) => m.kind === "Namespace"));
    assert.ok(a.manifests.every((m) => m.kind === "Namespace" || m.metadata.namespace === run.namespace));
    const cart = a.manifests.find((m) => m.kind === "Deployment" && m.metadata.name === "cartservice");
    assert.equal(cart.spec.template.metadata.labels.app, "cartservice");
    const b = await RUNS.renderRun(run.id, { by: "alice" });
    assert.deepEqual(b.run.render.tiers.map((t) => t.fingerprint), a.run.render.tiers.map((t) => t.fingerprint));
    // the stored record never keeps a generated secret value
    assert.ok(!JSON.stringify(await RUNS.getRun(run.id)).includes(a.manifests.find((m) => m.kind === "Secret")?.data?.password || "§none§"));
  });
  it("opens a pull request with values files, pinned Applications and a change request", async () => {
    process.env.GITHUB_TOKEN = "test-token";
    const opened = [];
    const git = { ...fakeGit({}), parseRepoUrl: GIT.parseRepoUrl, getFile: async () => null, openChange: async (repo, ch) => { opened.push({ repo, ch }); return { number: 418, url: "https://github.com/corp/apps/pull/418", branch: ch.branch, base: ch.base }; } };
    const r = await RUNS.openPullRequest(run.id, { git, snow: { createChangeRequest: async () => ({ number: "CHG0031410" }) }, by: "alice" });
    assert.equal(r.status, "pr_open"); assert.equal(r.pr.number, 418); assert.equal(r.change.number, "CHG0031410");
    const files = opened[0].ch.files.map((f) => f.path);
    assert.ok(files.includes("apps/online-boutique/cartservice/values.yaml"));
    assert.ok(files.includes("apps/online-boutique/argocd-application.yaml"));
    assert.ok(opened[0].ch.files.every((f) => f.action === "create"));
    assert.match(opened[0].ch.body, /CHG0031410/);
    await assert.rejects(RUNS.updateTier(run.id, "frontend", { set: { replicas: 3 } }, "alice"), /pull request is open/);
    delete process.env.GITHUB_TOKEN;
  });
  it("lists runs per cluster only", async () => {
    assert.equal((await RUNS.listRuns({ cluster: "cluster01" })).length, 1);
    assert.equal((await RUNS.listRuns({ cluster: "cluster02-gpu" })).length, 0);
  });
});

describe("pre-releases", () => {
  it("a stable release wins over a newer pre-release, and a pre-release is never approved by policy", async () => {
    const list = [{ name: "w", version: "3.4.0", state: "approved" }, { name: "w", version: "3.5.0-rc1", state: "approved" }];
    assert.equal(E.latestApproved(list)[0].version, "3.4.0");
    assert.equal(E.latestApproved([{ name: "w", version: "3.5.0-rc1", state: "approved" }])[0].version, "3.5.0-rc1");
    CAT._reset(); process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "apptpl-pre-"));
    const text = readFileSync(path.join(ROOT, "openshift/postgres-statefulset.yaml"), "utf8").replace("tcs.io/version: 2.2.0", "tcs.io/version: 2.3.0-rc1");
    await CAT.saveSettings({ templatesRepoUrl: "https://github.com/corp/tpl.git" }, "t");
    await CAT.syncFromGit({ git: fakeGit({ "openshift/pg.yaml": text }) });
    const t = await CAT.getItem("postgres-statefulset@2.3.0-rc1");
    assert.equal(t.checks.ok, true); assert.equal(t.state, "proposed"); assert.match(t.note, /Pre-release/);
  });
});
