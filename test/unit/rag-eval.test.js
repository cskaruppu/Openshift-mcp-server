import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "../../src/services/sop-library.js";
import { retrieve, planFix, expandQuery } from "../../src/services/sop-rag.js";
import { runEval, scoreCase, summarise, casesFromIncidents, assembleCases, reportMarkdown, validCase } from "../../src/services/rag-eval.js";

const ROOT = fileURLToPath(new URL("../../docs/ops-knowledge-templates/samples/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".md") && f !== "README.md" ? [join(d, f)] : []));
const docs = walk(ROOT).map((f) => parseDocument({ name: f.split("/").pop(), text: readFileSync(f, "utf8"), source: "git" }));
const SET = JSON.parse(readFileSync(join(ROOT, "golden/rag-cases.json"), "utf8"));
const inc = (x) => ({ cluster: "cluster01", ...x });

describe("SOP retrieval quality (the release gate)", () => {
  it("meets the bar on the sample set", async () => {
    const r = await runEval(SET.cases, { docs }, { cluster: SET.cluster });
    const o = r.overall;
    assert.ok(o.cases >= 40, `${o.cases} cases`);
    assert.ok(o.top1 >= 90, `right SOP first ${o.top1}% — misses: ${JSON.stringify(r.failures)}`);
    assert.equal(o.top5, 100, "right SOP always in the top 5");
    assert.ok(o.fixSection >= 95, `fix section ${o.fixSection}%`);
    assert.equal(o.noSop.correct, 100, "says 'no SOP' when nothing fits");
    assert.ok(o.confidentlyWrong <= 5, `confidently wrong ${o.confidentlyWrong}%`);
    assert.equal(r.byGroup.detector.top1, 100);
  });
  it("the copy shipped in the server image is the same as the template", () => {
    assert.equal(readFileSync(fileURLToPath(new URL("../../src/services/rag-sample-cases.json", import.meta.url)), "utf8"), readFileSync(join(ROOT, "golden/rag-cases.json"), "utf8"));
  });
});

describe("retrieval improvements", () => {
  it("an alert name no SOP declares still finds the right SOP by its content", async () => {
    const r = await retrieve(inc({ signal: "KubeContainerWaiting", namespace: "shop", target: "cart", title: "KubeContainerWaiting: container cart waiting ErrImagePull" }), { docs });
    assert.equal(r.match.sop, "SOP-POD-002"); assert.equal(r.weak, false);
  });
  it("a declared alert keeps the strict filter", async () => {
    const r = await retrieve(inc({ rule: "crashLoop", signal: "CrashLoopBackOff", namespace: "shop", target: "checkout", title: "CrashLoopBackOff — shop/checkout" }), { docs });
    assert.equal(r.match.strength, "declared");
    assert.ok(r.hits.filter((h) => h.kind === "sop").every((h) => ["SOP-POD-001", "SOP-OCP-014"].includes(h.docId)));
  });
  it("says no SOP covers it, and the plan does not use the weak match", async () => {
    const s = inc({ signal: "etcdHighFsyncDurations", target: "etcd", title: "etcd cluster members have high WAL fsync durations" });
    const r = await retrieve(s, { docs });
    assert.equal(r.weak, true);
    assert.ok(r.hits.filter((h) => h.kind === "sop").every((h) => h.why.includes("weak match")));
    const p = planFix(s, { hits: r.hits, docs });
    assert.equal(p.checks.documented.ok, false);
    assert.equal(p.confidence.parts.documented, 0);
  });
  it("always gives the AI the chosen SOP's fix section, as the whole section", async () => {
    const r = await retrieve(inc({ namespace: "shop", target: "checkout", title: "Customers get 503 Service Unavailable on the checkout page" }), { docs });
    const fix = r.hits.find((h) => h.docId === "SOP-SVC-001" && h.section === "§3");
    assert.ok(fix, "fix section included");
    assert.ok(fix.text.length > 200);
  });
  it("searches again with the incident's own evidence when the first match is weak", async () => {
    const s = inc({ namespace: "shop", target: "payments", title: "payments is down", affected: [{ pod: "payments-7f9c-x2x4z", evidence: 'container "app" cannot be created: secret "payments-db" not found' }] });
    const r = await retrieve(s, { docs });
    assert.equal(r.requeried, true); assert.match(r.method, /requery/);
    assert.equal(r.match.sop, "SOP-CFG-001");
  });
  it("hybrid search fuses keyword and meaning ranks (RRF)", async () => {
    const vectors = new Map(docs.flatMap((d) => d.chunks.map((c) => [c.id, { vec: d.id === "SOP-NET-001" ? [1, 0] : [0, 1] }])));
    const r = await retrieve(inc({ namespace: "shop", target: "cart", title: "cart can't connect to redis after the new network policy" }), { docs, vectors, embed: async () => [[1, 0]] });
    assert.equal(r.method, "hybrid"); assert.equal(r.match.sop, "SOP-NET-001");
  });
  it("expands operations words, never removes them", () => {
    assert.match(expandQuery("exit code 137"), /oomkilled/);
    assert.match(expandQuery("x509: certificate has expired"), /^x509: certificate has expired .*tls/);
    assert.equal(expandQuery("hello"), "hello");
  });
});

describe("quality test plumbing", () => {
  it("scores a case and totals", () => {
    const hit = (docId, why = []) => ({ docId, kind: "sop", section: "§3", why });
    const a = scoreCase({ id: "a", group: "ticket", expect: { doc: "X" } }, { hits: [hit("Y"), hit("X")], weak: false });
    assert.equal(a.top1, false); assert.equal(a.rank, 2); assert.equal(a.confidentlyWrong, true);
    const b = scoreCase({ id: "b", group: "none", expect: { none: true } }, { hits: [hit("Y")], weak: true });
    assert.equal(b.ok, true);
    const s = summarise([a, b]);
    assert.equal(s.top5, 100); assert.equal(s.mrr, 0.5); assert.equal(s.noSop.correct, 100); assert.equal(s.confidentlyWrong, 50);
  });
  it("learns cases from verified SOP fixes only", () => {
    const base = { rule: "oomKilled", namespace: "ml", target: "a", title: "OOM", sopPlan: { sources: [{ kind: "sop", docId: "SOP-OCP-014" }], checks: { documented: { ok: true } } }, verification: { ok: true } };
    const got = casesFromIncidents([
      { id: "1", ...base },
      { id: "2", ...base, namespace: "ml2", history: [{ to: "rolled_back" }] },
      { id: "3", ...base, namespace: "ml3", selfHealed: true },
      { id: "4", ...base, namespace: "ml4", verification: { ok: false } },
      { id: "5", ...base }, // same problem as 1
    ]);
    assert.deepEqual(got.map((x) => x.id), ["real-1"]);
    assert.equal(got[0].expect.doc, "SOP-OCP-014");
  });
  it("assembles only cases this library can answer", () => {
    const { cases, counts } = assembleCases({ docs: docs.filter((d) => d.id === "SOP-POD-001"), sample: SET.cases, admin: [{ incident: { title: "x" }, expect: { doc: "SOP-POD-001" } }, { incident: {}, expect: {} }] });
    assert.ok(cases.every((c) => c.expect.doc === "SOP-POD-001"));
    assert.equal(counts.admin, 1); assert.equal(counts.adminSkipped, 1);
    assert.equal(cases.filter((c) => c.expect.none).length, 0, "no 'none' cases until most samples are loaded");
    assert.equal(validCase({ incident: { title: "t" }, expect: { none: true } }), null);
  });
  it("writes a report a customer can read", async () => {
    const r = await runEval(SET.cases.slice(0, 5), { docs }, { cluster: "cluster01" });
    const md = reportMarkdown(r, { library: { docs: 26, sops: 20 } });
    assert.match(md, /Right SOP first \| 100%/);
    assert.match(md, /Confidently wrong/);
    assert.match(md, /26 documents \(20 SOPs\)/);
  });
});
