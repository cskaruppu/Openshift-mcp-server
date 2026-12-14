import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as LT from "../../src/services/log-templates.js";
import { analyseWorkload, commonTemplates } from "../../src/services/log-patterns.js";
import { parseDocument, _resetSopLibrary } from "../../src/services/sop-library.js";
import { retrieve } from "../../src/services/sop-rag.js";
import * as SIG from "../../src/services/sop-signatures.js";

const t0 = Date.parse("2026-12-13T19:30:00Z");
const at = (ms) => new Date(t0 + ms).toISOString();
const REDIS = (i) => `Can't access cart storage. StackExchange.Redis.RedisConnectionException: It was not possible to connect to the redis server(s) redis-cart:6379; UnableToConnect on redis-cart:6379/Interactive try=${i}`;

describe("masking and mining (Drain)", () => {
  it("masks variables but keeps keys and words", () => {
    assert.equal(LT.maskLine("GetCartAsync called with userId=8f1ce2a failed after 5003 ms"), "GetCartAsync called with userId=<*> failed after <*> ms");
    assert.equal(LT.maskLine("connect ECONNREFUSED 10.128.2.14:6379"), "connect ECONNREFUSED <*>");
    assert.equal(LT.maskLine("Error: connect ECONNREFUSED [ip]"), "Error: connect ECONNREFUSED <*>"); // SOP text already masked
    assert.match(LT.maskLine("req 5f2c9b1e-0000-4000-8000-123456789abc by bob@corp.com"), /^req <\*> by <\*>$/);
  });
  it("collapses many lines into few templates, ordered by first appearance, with counts and buckets", () => {
    const lines = [];
    for (let i = 0; i < 50; i++) lines.push(`${at(i * 15000)} info: request served path=/cart status=200 duration=${i}ms`);
    for (let i = 0; i < 30; i++) lines.push(`${at(600000 + i * 1000)} ${REDIS(i)}`);
    for (let i = 0; i < 20; i++) lines.push(`${at(602000 + i * 1000)} GetCartAsync called with userId=${i}ab failed after ${5000 + i} ms`);
    const t = LT.mine(lines);
    assert.equal(t.length, 3);
    assert.match(t[0].template, /^info: request served/);
    assert.equal(t[1].count, 30);
    assert.match(t[1].template, /redis-cart:<\*>/);
    assert.equal(t[1].buckets.reduce((a, b) => a + b, 0), 30);
    assert.ok(t[1].firstAt < t[2].firstAt);
  });
  it("template similarity treats <*> as a wildcard", () => {
    assert.equal(LT.templateSimilarity("connect ECONNREFUSED <*>:<*>", "connect ECONNREFUSED <*>:<*>"), 1);
    assert.ok(LT.templateSimilarity("a b <*> d", "a b c d") >= 0.9);
    assert.equal(LT.templateSimilarity("a b c", "x y z"), 0);
  });
});

describe("compare with the baseline", () => {
  it("new, surging and unchanged", () => {
    const cur = [{ id: "T1", template: "new thing <*>", count: 40 }, { id: "T2", template: "health <*> failed", count: 200 }, { id: "T3", template: "served <*>", count: 60 }];
    const before = [{ id: "T2", template: "health <*> failed", count: 6 }, { id: "T3", template: "served <*>", count: 60 }];
    const r = LT.compare(cur, { before, windowMin: 30, beforeMin: 30 });
    assert.deepEqual(r.changed.map((t) => [t.id, t.status]), [["T1", "new"], ["T2", "surging"]]);
    assert.match(r.changed[0].basis, /not seen before the incident/);
    assert.equal(r.unchanged, 1);
  });
  it("a template in the 7-day baseline is not new; basis names the days", () => {
    const now = Date.parse("2026-12-13T20:00:00Z");
    const base = LT.updateBaseline(null, [{ id: "T9", template: "served <*>", count: 100, firstAt: now - 3600_000, lastAt: now }], { now: now - 86400_000 });
    const r = LT.compare([{ id: "T9", template: "served <*>", count: 3 }, { id: "TX", template: "boom <*>", count: 5 }], { baseline: base, now });
    assert.equal(r.templates.find((t) => t.id === "T9").status, "unchanged");
    assert.match(r.templates.find((t) => t.id === "TX").basis, /not seen in the last 1 day/);
  });
});

describe("workload analysis around an incident", () => {
  const mem = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, m }; };
  it("finds the templates that started with the incident and teaches the baseline from the healthy part", async () => {
    const store = mem();
    const incidentAt = t0 + 20 * 60_000;
    const log = [];
    for (let i = 0; i < 60; i++) log.push(`${at(i * 30_000)} info: request served path=/cart status=200 duration=${i}ms`);
    for (let i = 0; i < 40; i++) log.push(`${at(20 * 60_000 + 5_000 + i * 1000)} ${REDIS(i)}`);
    const out = await analyseWorkload({ cluster: "c1", namespace: "shop", workload: "cartservice", incidentAt, now: t0 + 30 * 60_000, store,
      listPods: async () => [{ metadata: { name: "cartservice-7d9f8-abcde" }, spec: { containers: [{ name: "server" }] }, status: { containerStatuses: [{ ready: false }] } }, { metadata: { name: "other-1" }, spec: { containers: [{ name: "x" }] } }],
      fetchLog: async () => log.join("\n") });
    assert.equal(out.pods, 1);
    assert.equal(out.changed.length, 1);
    assert.equal(out.changed[0].status, "new");
    assert.match(out.changed[0].template, /RedisConnectionException/);
    assert.ok(!/6379\b(?!.*<\*>)/.test(out.changed[0].template));
    const base = await store.get("logtpl:c1|shop/cartservice");
    assert.ok(base.templates.some((t) => /request served/.test(t.template)));
    assert.equal((await commonTemplates("c1", store)).size, 0); // one workload: not common
  });
  it("returns null without logs", async () => {
    assert.equal(await analyseWorkload({ namespace: "a", workload: "b", listPods: async () => [], fetchLog: async () => "" , store: mem() }), null);
  });
});

describe("SOP signatures and the third retrieval signal", () => {
  beforeEach(() => _resetSopLibrary());
  const sopText = (id, title, symptoms, fix) => `---\nid: ${id}\ntitle: ${title}\ntype: sop\n---\n# ${title}\n## 1. Symptoms\n${symptoms}\n## 2. Confirm\ncheck it\n## 3. Fix\n1. **Step:** ${fix}\n`;
  const redisSop = () => parseDocument({ name: "svc-011.md", text: sopText("SVC-011", "Cart store unavailable", "The shop shows an error.\n\n```\nCan't access cart storage. StackExchange.Redis.RedisConnectionException: It was not possible to connect to the redis server(s) redis-cart:6379; UnableToConnect on redis-cart:6379/Interactive\n```", "Restore the cart store") });
  const other = () => parseDocument({ name: "pod-1.md", text: sopText("POD-001", "Service not ready after deploy", "Pods not ready, readiness probe failing, service not ready", "Roll back the deployment") });

  it("signatures are mined from the Symptoms section", () => {
    const d = redisSop();
    assert.equal(d.signatures.length, 1);
    assert.match(d.signatures[0].template, /redis-cart:<\*>/);
    assert.equal(other().signatures.length, 0);
  });

  it("an exact log signature finds the SOP even when the alert words point elsewhere", async () => {
    const docs = [redisSop(), other()];
    const s = { rule: "podNotReady", signal: "cartservice not ready", namespace: "shop", target: "cartservice", title: "service not ready readiness probe failing" };
    const plain = await retrieve(s, { docs });
    assert.equal(plain.match.sop, "POD-001");
    const tpl = LT.mine([REDIS(1), REDIS(2)])[0];
    const r = await retrieve(s, { docs, templates: [{ ...tpl, status: "new" }] });
    assert.equal(r.match.sop, "SVC-011");
    assert.equal(r.match.template.exact, true);
    assert.match(r.method, /template/);
    const sig = r.signals.find((x) => x.signal === "template");
    assert.equal(sig.sop, "SVC-011");
    assert.ok(sig.score >= 0.9);
    assert.ok(r.hits[0].why.includes("log signature matched"));
  });

  it("common templates are never used as signatures", async () => {
    const d = redisSop();
    const tpl = LT.mine([REDIS(1), REDIS(2)])[0];
    const r = await retrieve({ rule: "x", signal: "service not ready", namespace: "shop", target: "cartservice", title: "service not ready" }, { docs: [d, other()], templates: [{ ...tpl, status: "new" }], common: new Set([d.signatures[0].id]) });
    assert.notEqual(r.match.template?.exact, true);
  });

  it("learned signatures: proposed, approved, removed; only active ones match", async () => {
    const d = redisSop();
    const t = { id: LT.templateId("READONLY You can't write against a read only replica. <*>"), template: "READONLY You can't write against a read only replica. <*>", status: "new" };
    const added = await SIG.propose(d, [t, { ...t, id: "Tcommon0000", template: "common <*> thing x", status: "new" }], { incident: "INC1", common: new Set(["Tcommon0000"]) });
    assert.deepEqual(added.map((a) => a.id), [t.id]);
    assert.equal((await SIG.propose(d, [t], { incident: "INC2" })).length, 0); // already there
    let [withSig] = await SIG.withSignatures([d]);
    assert.equal(withSig.signatures.length, 1); // proposed is not active
    await SIG.decide(d, t.id, { action: "approve", by: "karuppu" });
    [withSig] = await SIG.withSignatures([d]);
    assert.equal(withSig.signatures.length, 2);
    await SIG.decide(d, d.signatures[0].id, { action: "remove", by: "karuppu" });
    const all = await SIG.signaturesOf(d);
    assert.equal(all.find((x) => x.id === d.signatures[0].id).state, "removed");
    assert.equal(all.find((x) => x.id === t.id).decidedBy, "karuppu");
    await assert.rejects(SIG.decide(d, t.id, { action: "approve" }), /Only a proposed/);
    await SIG.recordMatch("SVC-011", t.id, "INC3");
    await SIG.recordMatch("SVC-011", t.id, "INC3");
    assert.equal((await SIG.signaturesOf(d)).find((x) => x.id === t.id).matched, 1);
  });
});
