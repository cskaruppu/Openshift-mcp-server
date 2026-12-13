import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDocument } from "../../src/services/sop-library.js";
import { sopUpdateFor, sopMarkdownWith } from "../../src/services/sop-rag.js";

const text = readFileSync(new URL("../../docs/ops-knowledge-templates/samples/sops/platform/SOP-POD-002-imagepullbackoff.md", import.meta.url), "utf8");
const sop = parseDocument({ name: "SOP-POD-002.md", text, source: "upload" });
const base = { id: "s1", incidentNumber: "INC0010106", namespace: "online-boutique", target: "redis-cart", resolvedAt: "2026-12-13T18:00:00Z", state: "closed",
  remediation: { action: "rollout_undo", description: "Roll redis-cart back to revision 1", command: "oc rollout undo deployment/redis-cart -n online-boutique --to-revision=1", rationale: "the new image tag does not exist" },
  verification: { ok: true, summary: "1/1 pods ready" }, history: [] };

describe("SOP updates learned from incidents", () => {
  it("a verified fix the SOP lacks becomes a proposed step, with placeholders", () => {
    const p = sopUpdateFor(base, { ...sop, steps: sop.steps.filter((x) => !/rollout undo/.test(x.command || "")) });
    assert.ok(p, "proposal"); assert.deepEqual(p.kinds, ["add-step"]);
    assert.match(p.additions[0].text, /oc rollout undo deployment\/\{workload\} -n \{namespace\}/);
    assert.match(p.reasons[0], /INC0010106/);
  });
  it("no proposal when the SOP already has that fix", () => {
    const withUndo = { ...sop, steps: [...sop.steps, { section: "§3", command: "oc rollout undo deployment/{workload} -n {namespace}" }] };
    assert.equal(sopUpdateFor(base, withUndo), null);
  });
  it("a rolled-back SOP fix becomes a warning; a set-back fix becomes a permanent-fix note", () => {
    const withUndo = { ...sop, steps: [...sop.steps, { section: "§3", command: "oc rollout undo deployment/{workload} -n {namespace}" }] };
    const p = sopUpdateFor({ ...base, state: "rolled_back", verification: { ok: false }, history: [{ to: "rolled_back" }], rca: { hypotheses: [{ id: "setback", status: "confirmed" }] } }, withUndo);
    assert.deepEqual(p.kinds.sort(), ["permanent-fix", "warning"]);
    assert.match(p.additions.find((a) => a.kind === "permanent-fix").text, /make this change in Git/);
  });
  it("the updated SOP keeps its header, scope and sections, and still parses", () => {
    const p = sopUpdateFor(base, { ...sop, steps: [] });
    const md = sopMarkdownWith(sop, p.additions);
    const again = parseDocument({ name: "x.md", text: md, source: "upload" });
    assert.equal(again.id, "SOP-POD-002"); assert.deepEqual(again.appliesTo, sop.appliesTo);
    assert.deepEqual(again.scope.namespaces, sop.scope.namespaces);
    assert.match(again.sections.find((x) => x.id === "§3").text, /rollout undo/);
    assert.equal(again.status, "current");
  });
});
