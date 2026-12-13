import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "../../src/services/sop-library.js";
import { retrieve } from "../../src/services/sop-rag.js";

const ROOT = fileURLToPath(new URL("../../docs/ops-knowledge-templates/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".md") && f !== "README.md" ? [join(d, f)] : []));
const files = walk(join(ROOT, "samples")); // SOP-OCP-014 lives in samples/ too (same file as examples/)
const docs = files.map((f) => parseDocument({ name: f.split("/").pop(), text: readFileSync(f, "utf8"), source: "git" }));
const byId = new Map(docs.map((d) => [d.id, d]));

describe("sample knowledge set", () => {
  it("parses every document with the right kind", () => {
    assert.ok(docs.length >= 20, `${docs.length} documents`);
    for (const d of docs) assert.ok(["sop", "architecture", "service", "cluster"].includes(d.kind), `${d.id}: ${d.kind}`);
    assert.equal(byId.get("checkout")?.kind, "service");
    assert.equal(byId.get("cluster01")?.kind, "cluster");
  });
  it("every SOP has fix steps with commands, a rollback and the six sections", () => {
    for (const d of docs.filter((x) => x.kind === "sop")) {
      assert.ok(d.steps.length >= 1 && d.steps.some((s) => s.command), `${d.id}: fix steps with a command`);
      assert.ok(d.rollback.length >= 1, `${d.id}: rollback`);
      assert.ok(["§1", "§2", "§3", "§4", "§5", "§6"].every((id) => d.sections.some((s) => s.id === id)), `${d.id}: sections`);
      for (const s of d.steps) if (s.command) assert.match(s.command, /^(oc|kubectl) /, `${d.id}: ${s.command}`);
      assert.ok(d.owner && d.lastReviewed, `${d.id}: owner and review date`);
    }
  });
  it("architecture documents list their workloads", () => {
    const arch = docs.filter((d) => d.kind === "architecture");
    assert.equal(arch.length, 4);
    for (const a of arch) assert.ok(a.services.length > 0, a.id);
  });
  it("a crash-looping checkout finds the crash SOP, the shop architecture and the checkout card", async () => {
    const r = await retrieve({ cluster: "cluster01", rule: "crashLoop", signal: "CrashLoopBackOff", signature: "crashLoop:shop:checkout", namespace: "shop", target: "checkout", title: "CrashLoopBackOff — shop/checkout" }, { docs, graph: { names: ["cart", "postgres"] } });
    assert.equal(r.hits.find((h) => h.kind === "sop").docId, "SOP-POD-001");
    assert.ok(r.hits.some((h) => h.docId === "ARCH-APP-001"), "architecture");
    assert.ok(r.hits.some((h) => h.docId === "checkout"), "service card");
  });
  it("a NotReady node finds the node SOP", async () => {
    const r = await retrieve({ cluster: "cluster01", rule: "nodeNotReady", signal: "NodeNotReady", signature: "nodeNotReady:-:worker-3", node: "worker-3", target: "worker-3", title: "Node worker-3 NotReady" }, { docs });
    assert.equal(r.hits.find((h) => h.kind === "sop").docId, "SOP-CLU-001");
  });
  it("the copy of SOP-OCP-014 in samples/ is the same as the example", () => {
    assert.equal(readFileSync(join(ROOT, "samples/sops/platform/SOP-OCP-014-memory-limits.md"), "utf8"), readFileSync(join(ROOT, "examples/SOP-OCP-014-memory-limits.md"), "utf8"));
  });
  const top = async (inc) => (await retrieve({ cluster: "cluster01", ...inc }, { docs })).hits.find((h) => h.kind === "sop")?.docId;
  const pod = (rule, signal, ns = "shop", target = "checkout") => ({ rule, signal, signature: `${rule}:${ns}:${target}`, namespace: ns, target, title: `${signal} — ${ns}/${target}` });
  for (const [rule, signal, want, ns, target] of [
    ["configError", "CreateContainerConfigError", "SOP-CFG-001"],
    ["containerStartError", "CreateContainerError", "SOP-SEC-001"],
    ["containerCreating", "ContainerCreating", "SOP-STO-002"],
    ["initFailure", "Init:CrashLoopBackOff", "SOP-POD-005"],
    ["jobFailed", "BackoffLimitExceeded", "SOP-JOB-001", "batch", "report-job"],
    ["podTerminating", "Terminating", "SOP-POD-006"],
    ["oomKilled", "OOMKilled", "SOP-OCP-014"],
  ]) {
    it(`${rule} finds ${want}`, async () => assert.equal(await top(pod(rule, signal, ns, target)), want));
  }
  it("Online Boutique demo: redis-cart ImagePullBackOff finds SOP-POD-002, the Boutique architecture and its own card, not the shop's", async () => {
    const r = await retrieve({ cluster: "cluster01", rule: "imagePull", signal: "ImagePullBackOff", signature: "imagePull:online-boutique:redis-cart", namespace: "online-boutique", target: "redis-cart", title: "ImagePullBackOff — online-boutique/redis-cart" }, { docs, graph: { names: ["cartservice"] } });
    assert.equal(r.hits.find((h) => h.kind === "sop").docId, "SOP-POD-002");
    assert.ok(r.hits.some((h) => h.docId === "ARCH-APP-003"), "Boutique architecture");
    assert.ok(r.hits.some((h) => h.docId === "ob-redis-cart"), "Boutique redis-cart card");
    assert.ok(!r.hits.some((h) => ["redis-cart", "ARCH-APP-001"].includes(h.docId)), "not the shop app's documents");
  });
  it("a filling volume finds the storage SOP", async () => {
    const r = await retrieve({ cluster: "cluster01", rule: "pvcFilling", signal: "PVCFillingUp", signature: "pvcFilling:shop:data-postgres-0", namespace: "shop", target: "data-postgres-0", title: "PVC shop/data-postgres-0 filling up" }, { docs });
    assert.equal(r.hits.find((h) => h.kind === "sop").docId, "SOP-STO-001");
  });
});
