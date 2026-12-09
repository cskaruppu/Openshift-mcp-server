import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDocument, sectionsOf, maskSecrets, htmlToMarkdown, saveDocument, listDocuments, syncSource, decideDraft, getDocument, _resetSopLibrary } from "../../src/services/sop-library.js";
import { retrieve, planFix, validateAiPlan, driftCheck, draftFromFix, fill, allows, versionOk, provenOf, docApplies, comparePlans } from "../../src/services/sop-rag.js";

const SOP = readFileSync(new URL("../../docs/ops-knowledge-templates/examples/SOP-OCP-014-memory-limits.md", import.meta.url), "utf8");
const CARD = readFileSync(new URL("../../docs/ops-knowledge-templates/examples/service-mlflow.md", import.meta.url), "utf8");
const REDIS = `---
id: RB-07
title: Redis cache recovery
owner: team-shop
applies_to: [crashLoop]
---
# Redis cache recovery
## 1. Symptoms
Checkout fails, redis not reachable.
## 3. Fix
1. **Step:** restart redis
   **Command:** \`oc rollout restart deploy/redis -n shop\`
   **Why:** clears a stuck cache.
2. **Step:** check usage
   **Command:** \`oc adm top pods --heapster-namespace=openshift-infra\`
`;
const session = {
  id: "s1", cluster: "local", namespace: "mlflow", target: "mlflow-server", rule: "oomKilled", signal: "OOMKilled", signature: "oomKilled:mlflow:mlflow-server",
  title: "OOMKilled — mlflow/mlflow-server", rca: { rootCause: "memory limit 389 Mi below peak 540 Mi", impact: "tracking down" },
  remediation: { action: "increase_memory", workloadKind: "Deployment", container: "server", beforeMemory: "389Mi", afterMemory: "576Mi", afterRequest: "420Mi", reversible: true, risk: "medium",
    command: "oc set resources deployment/mlflow-server -n mlflow -c server --limits=memory=576Mi --requests=memory=420Mi", description: "memory 389Mi → 576Mi", sizing: { fits: true } },
  dryRunOk: true,
};

describe("SOP library: parsing", () => {
  it("reads front matter, numbered sections, steps and rollback", () => {
    const d = parseDocument({ name: "SOP-OCP-014-memory-limits.md", text: SOP, source: "git" });
    assert.equal(d.id, "SOP-OCP-014"); assert.equal(d.kind, "sop"); assert.equal(d.owner, "team-platform");
    assert.deepEqual(d.appliesTo, ["oomkilled", "kubepodcrashlooping"]);
    assert.deepEqual(d.scope.namespaces, ["*", "!openshift-*", "!kube-*"]);
    assert.deepEqual(d.sections.map((x) => x.id).slice(0, 7), ["§0", "§1", "§2", "§3", "§4", "§5", "§6"]);
    assert.equal(d.steps.length, 4);
    assert.equal(d.steps[0].section, "§3");
    assert.match(d.steps[2].command, /^oc set resources \{kind\}\/\{workload\}/);
    assert.match(d.steps[0].why, /never double blindly/);
    assert.equal(d.rollback.length, 1);
    assert.ok(d.chunks.length >= 6 && d.chunks.every((c) => c.id.startsWith("SOP-OCP-014§")));
  });
  it("recognises a service card, numbers sub-sections, reads ServiceNow HTML", () => {
    const c = parseDocument({ name: "service-mlflow.md", text: CARD });
    assert.equal(c.kind, "service"); assert.equal(c.id, "mlflow-server");
    assert.deepEqual(sectionsOf("## Fix\n### Size\ntext\n### Apply\nx").map((s) => s.id), ["§1", "§1.1", "§1.2"]);
    const kb = htmlToMarkdown("<h2>Fix</h2><ol><li>Run <code>oc get pods</code></li></ol>");
    assert.match(kb, /## Fix/); assert.match(kb, /1\. Run `oc get pods`/);
  });
  it("masks secrets before anything is stored", () => {
    const m = maskSecrets("password: hunter22 token=ghp_abcdefghijklmnopqrstuvwx host 10.1.2.3");
    assert.doesNotMatch(m, /hunter22|ghp_|10\.1\.2\.3/);
  });
});

describe("SOP RAG: retrieval and the fix plan", () => {
  let docs;
  beforeEach(async () => {
    _resetSopLibrary();
    await saveDocument(parseDocument({ name: "a.md", text: SOP, source: "git", sourceRef: { url: "https://git/x/SOP-OCP-014.md" } }));
    await saveDocument(parseDocument({ name: "b.md", text: CARD, source: "git" }));
    await saveDocument(parseDocument({ name: "c.md", text: REDIS, source: "git" }));
    docs = await listDocuments();
  });
  it("finds the SOP that covers the alert, plus the service card; filters by scope", async () => {
    const r = await retrieve(session, { docs, graph: { names: ["mlflow-db"] } });
    assert.equal(r.hits[0].docId, "SOP-OCP-014");
    assert.ok(r.hits[0].why.includes("covers this alert"));
    assert.ok(r.hits.some((h) => h.docId === "mlflow-server" && h.why.includes("service card of this workload")));
    assert.ok(!r.hits.some((h) => h.docId === "RB-07"), "redis SOP covers crashLoop only");
    const plat = await retrieve({ ...session, namespace: "openshift-monitoring" }, { docs });
    assert.ok(!plat.hits.some((h) => h.docId === "SOP-OCP-014"), "SOP excludes openshift-*");
    assert.equal(r.method, "keyword");
  });
  it("uses embeddings and a re-ranker when they are configured", async () => {
    const vectors = new Map(docs.flatMap((d) => d.chunks.map((c) => [c.id, { vec: d.id === "SOP-OCP-014" ? [1, 0] : [0, 1] }])));
    const r = await retrieve(session, { docs, vectors, embed: async () => [[1, 0]], rerank: async (q, t) => t.map(() => 0.5) });
    assert.equal(r.method, "hybrid+rerank"); assert.equal(r.hits[0].docId, "SOP-OCP-014");
  });
  it("plans the fix: steps quote the SOP, the prepared command is used, confidence from parts", async () => {
    const r = await retrieve(session, { docs });
    const p = planFix(session, { hits: r.hits, docs, proven: { here: 4, elsewhere: 2, failed: 0, clusters: ["cluster02"] }, workloadExists: true, version: "4.16.8" });
    assert.match(p.summary, /Give mlflow-server 576Mi of memory \(request 420Mi\)/);
    assert.ok(p.checks.documented.ok && p.checks.proven.ok && p.checks.applies.ok);
    assert.match(p.checks.documented.text, /^SOP-OCP-014 §/);
    assert.match(p.checks.proven.text, /worked 4× here, 2× on cluster02/);
    const apply = p.steps.find((x) => x.prepared);
    assert.equal(apply.command, session.remediation.command, "the dry-run command replaces the SOP template");
    assert.equal(apply.quote.docId, "SOP-OCP-014");
    assert.ok(p.steps.every((x) => x.quote), "every step quotes the SOP");
    assert.deepEqual(p.confidence.parts, { documented: 20, proven: 20, applies: 20, dryRun: 14, reversible: 18 });
    assert.equal(p.confidence.total, 92);
    assert.equal(p.rollback.length, 1);
  });
  it("no SOP → says so and the confidence drops; conflict when the SOP's action keeps failing", async () => {
    const none = planFix(session, { hits: [], docs: [], workloadExists: true });
    assert.equal(none.checks.documented.ok, false); assert.equal(none.confidence.parts.documented, 0);
    assert.ok(none.steps[0].aiAdded && none.steps[0].prepared);
    const crash = { ...session, rule: "crashLoop", signal: "CrashLoopBackOff", signature: "crashLoop:shop:redis-cart", namespace: "shop", target: "redis-cart" };
    const r = await retrieve(crash, { docs });
    const p = planFix(crash, { hits: r.hits, docs, proven: { here: 0, elsewhere: 0, failed: 3 } });
    assert.match(p.conflict, /RB-07 says to rollout restart, which did not hold 3 times here/);
    assert.ok(p.confidence.penalties.some((x) => /disagree/.test(x.why)));
  });
  it("keeps an AI plan only where it cites retrieved sections", async () => {
    const r = await retrieve(session, { docs });
    const v = validateAiPlan({ summary: "Raise memory", steps: [{ title: "Size it", cite: `SOP-OCP-014 ${r.hits[0].section}` }, { title: "Pray", cite: "SOP-999 §9" }, { title: "Watch", cite: null }] }, r.hits);
    assert.deepEqual(v.steps.map((x) => x.aiAdded), [false, true, true]);
    const p = planFix(session, { hits: r.hits, docs, ai: v, workloadExists: true });
    assert.ok(p.confidence.penalties.some((x) => x.why === "2 steps not in any document"));
  });
  it("compares two models' plans by the SOP sections they rely on", () => {
    const q = (sec) => ({ docId: "SOP-OCP-014", section: sec, text: "x" });
    const a = { steps: [{ title: "Size", quote: q("§3") }, { title: "Git", quote: q("§5") }] };
    assert.equal(comparePlans(a, { steps: [{ title: "Size", quote: q("§3") }, { title: "Git", quote: q("§5") }, { title: "Watch", quote: null }] }).agrees, true);
    const d = comparePlans(a, { steps: [{ title: "Restart it", quote: { docId: "RB-07", section: "§3", text: "x" } }] });
    assert.equal(d.agrees, false); assert.equal(d.overlap, 0); assert.deepEqual(d.onlyOther, ["Restart it"]);
    assert.equal(comparePlans(a, null), null);
  });
  it("fills placeholders from the incident", () => {
    assert.equal(fill("oc set resources {kind}/{workload} -n {namespace} -c {container} --limits=memory={limit}Mi", session), "oc set resources deployment/mlflow-server -n mlflow -c server --limits=memory=576Mi");
  });
});

describe("SOP RAG: helpers, drift, drafts, sync", () => {
  it("scope and version rules", () => {
    assert.ok(allows(["*", "!openshift-*"], "shop")); assert.ok(!allows(["*", "!openshift-*"], "openshift-ingress")); assert.ok(allows([], "x"));
    assert.ok(versionOk(">=4.14", "4.16.8")); assert.ok(!versionOk(">=4.18", "4.16.8")); assert.ok(versionOk(null, "4.16")); assert.ok(versionOk("4.16", "4.16.8"));
    assert.equal(docApplies({ kind: "sop", appliesTo: ["oomkilled"], scope: { openshift: ">=4.18" } }, session, { version: "4.16.2" }).why, "written for OpenShift >=4.18");
  });
  it("counts fixes that worked here and on other clusters", () => {
    const all = [{ id: "a", cluster: "local", rule: "oomKilled", remediation: { action: "increase_memory" }, verification: { ok: true } },
      { id: "b", cluster: "cluster02", rule: "oomKilled", remediation: { action: "increase_memory" }, verification: { ok: true } },
      { id: "c", cluster: "local", rule: "oomKilled", remediation: { action: "increase_memory" }, history: [{ to: "rolled_back" }] }];
    assert.deepEqual(provenOf(session, all), { here: 1, elsewhere: 1, failed: 1, clusters: ["cluster02"] });
  });
  it("finds renamed workloads and removed flags against the live cluster", async () => {
    const doc = parseDocument({ name: "rb.md", text: REDIS });
    const get = async (p) => {
      if (p.endsWith("/deployments/redis")) throw Object.assign(new Error("404 not found"), { status: 404 });
      if (p.endsWith("/statefulsets")) return { items: [{ metadata: { name: "redis-cart" } }] };
      if (p.endsWith("/deployments")) return { items: [] };
      return {};
    };
    const d = await driftCheck(doc, { get, version: "4.16.8" });
    assert.equal(d.status, "out of date");
    const ren = d.findings.find((f) => f.kind === "renamed");
    assert.equal(ren.after, "oc rollout restart statefulset/redis-cart -n shop");
    assert.ok(d.findings.some((f) => f.kind === "removed" && f.after === "oc adm top pods"));
  });
  it("drafts an SOP from a verified fix, with names turned into placeholders", () => {
    const md = draftFromFix({ ...session, incidentNumber: "INC1", verification: { ok: true, summary: "2/2 ready" }, resolvedAt: "2026-12-09T10:00:00Z" });
    const d = parseDocument({ name: "x.md", text: md, source: "drafted" });
    assert.equal(d.status, "draft"); assert.deepEqual(d.appliesTo, ["oomkilled"]);
    assert.match(d.steps[0].command, /deployment\/\{workload\} -n \{namespace\}/);
  });
  it("syncs a Git source (only Markdown, not templates), approves a draft", async () => {
    _resetSopLibrary();
    const files = { "sops/a.md": SOP, "sops/templates/t.md": "x", "README.md": "x", "sops/img.png": "x" };
    const git = { parseRepoUrl: () => ({ provider: "github", configured: true, webUrl: "https://github.com/o/r" }), defaultBranch: async () => "main",
      listFiles: async () => Object.keys(files), getFile: async (r, ref, p) => ({ content: files[p] }) };
    const out = await syncSource({ id: "g1", kind: "git", repo: "https://github.com/o/r" }, { git });
    assert.equal(out.added, 1); assert.equal((await listDocuments())[0].sourceRef.url, "https://github.com/o/r/blob/main/sops/a.md");
    assert.equal((await syncSource({ id: "g1", kind: "git", repo: "x" }, { git })).unchanged, 1);
    await saveDocument(parseDocument({ name: "d.md", text: draftFromFix(session), source: "drafted" }));
    const id = (await listDocuments()).find((d) => d.status === "draft").id;
    assert.equal((await decideDraft(id, { approve: true, by: "admin" })).status, "current");
    assert.equal((await getDocument(id)).approvedBy, "admin");
  });
});
