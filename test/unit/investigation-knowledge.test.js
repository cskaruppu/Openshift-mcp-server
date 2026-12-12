import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { knowledgeOf, reasoningOf, explainProm, conclusionPrompt, gatherFacts } from "../../src/services/investigation.js";
import { configureGraph, clusterGraph, _resetGraph } from "../../src/services/knowledge-graph/index.js";

const plan = {
  summary: "Give mlflow-server 576Mi of memory", retrieval: { method: "hybrid" },
  sources: [
    { docId: "SOP-OCP-014", title: "OOMKilled", kind: "sop", section: "§3", heading: "Fix", quote: "set the limit to peak usage plus headroom; never double blindly.", why: ["covers this alert"], url: "https://git/x" },
    { docId: "SOP-OCP-014", title: "OOMKilled", kind: "sop", section: "§5", heading: "When not", quote: "scale out on a traffic spike", why: ["covers this alert"] },
    { docId: "ARCH-APP-002", title: "ML platform", kind: "architecture", section: "§2", quote: "mlflow-server …", why: ["architecture of this application"] },
  ],
  steps: [{ title: "Work out the new limit", quote: { docId: "SOP-OCP-014", section: "§3", text: "never double blindly" } }],
  checks: { documented: { ok: true, text: "SOP-OCP-014 §3 (updated 2026-12-10)" }, proven: { ok: true, text: "worked 4× here" }, applies: { ok: true, text: "fits" } },
  confidence: { total: 91 },
};
const inv = { steps: [
  { n: 1, title: "Is it really an OOM kill?", status: "confirmed", detail: "Exit code 137, reason OOMKilled.", evidence: ["X1"] },
  { n: 2, title: "Container: limit vs real use", status: "unknown", detail: "No 7-day history" },
  { n: 3, title: "Namespace mlflow", status: "ruled_out", detail: "No quota" },
  { n: 4, title: "Workload", status: "problem", detail: "1 of 3 pods ready", evidence: ["P1"] },
], options: [{ id: "A", title: "Raise to 576 Mi", sub: "peak + headroom", recommended: true }], history: { count: 16 } };

describe("investigation: knowledge and reasoning", () => {
  it("groups the documents used, with sections and the SOP quote", () => {
    const k = knowledgeOf(plan);
    assert.deepEqual(k.docs.map((d) => [d.docId, d.kind, d.sections.join(",")]), [["SOP-OCP-014", "sop", "§3,§5"], ["ARCH-APP-002", "architecture", "§2"]]);
    assert.equal(k.confidence, 91); assert.equal(k.steps[0].ref, "SOP-OCP-014 §3");
    assert.equal(knowledgeOf(null), null);
  });
  it("explains the conclusion step by step, pointing at evidence and documents", () => {
    const r = reasoningOf({ title: "OOMKilled — mlflow/mlflow-server" }, inv, knowledgeOf(plan));
    assert.deepEqual(r.map((x) => x.stage), ["Symptom", "What the checks found", "Ruled out", "What your documents say", "What happened before", "Therefore"]);
    assert.deepEqual(r[0].refs, ["X1"]);
    assert.match(r[2].text, /namespace; could not check: container: limit vs real use/);
    assert.deepEqual(r[3].refs, ["SOP-OCP-014 §3"]);
    assert.match(r[4].text, /worked 4× here · 16 occurrences/);
    assert.match(r[5].text, /^Raise to 576 Mi/);
    const none = reasoningOf({}, inv, null);
    assert.match(none.find((x) => x.stage === "What your documents say").text, /No SOP covers this problem/);
  });
  it("puts the SOP passages in the AI prompt to be cited", () => {
    const p = conclusionPrompt({ title: "t", namespace: "n", target: "w" }, inv, knowledgeOf(plan));
    assert.match(p, /<<DOC SOP-OCP-014 §3>>\nnever double blindly[\s\S]*<<END DOC>>/);
  });
  it("says why Prometheus could not be used", () => {
    assert.match(explainProm("Prometheus 403 Forbidden"), /cluster-monitoring-view/);
    assert.match(explainProm("getaddrinfo ENOTFOUND thanos-querier"), /does not resolve/);
    assert.match(explainProm(""), /not reachable/);
  });
  it("uses fresh Prometheus use, else the reason and live metrics", async () => {
    const s = { namespace: "mlflow", target: "mlflow-server", rca: { evidenceItems: [] }, remediation: { container: "server" } };
    const get = async (p) => {
      if (p.includes("/deployments/")) return { metadata: { name: "mlflow-server" }, spec: { replicas: 1, selector: { matchLabels: { app: "mlflow" } }, template: { spec: { containers: [{ name: "server", resources: { limits: { memory: "389Mi" } } }] } } } };
      if (p.includes("/pods?labelSelector")) return { items: [{ metadata: { name: "mlflow-server-abc" }, status: { phase: "Running", containerStatuses: [{ ready: false, restartCount: 9 }] } }] };
      if (p.includes("metrics.k8s.io")) return { items: [{ metadata: { name: "mlflow-server-abc" }, containers: [{ name: "server", usage: { memory: "350Mi" } }] }] };
      return { items: [] };
    };
    const a = await gatherFacts(s, { get, usage: async () => ({ measured: { peakMi: 540, p95Mi: 400, samples: 2000 } }) });
    assert.equal(a.usage.peakMi, 540);
    const b = await gatherFacts(s, { get, usage: async () => ({ prometheus: { reachable: false, error: "Prometheus 403" }, measured: { error: "Prometheus not reachable from here" } }) });
    assert.equal(b.usage, null); assert.match(b.usageWhy, /not reachable/); assert.equal(b.usageNowMi, 350);
  });
});

describe("knowledge graph cache", () => {
  it("serves the last graph while a fresh one builds, and builds once at a time", async () => {
    _resetGraph();
    let now = 0, builds = 0, release;
    const gate = () => new Promise((r) => { release = r; });
    let wait = null;
    configureGraph({ now: () => now, ocp: { fetch: async (p) => { if (p === "/api/v1/nodes") { builds++; if (wait) await wait; } return { items: p.includes("nodes") || p.includes("pods") ? [] : [] }; } }, scans: async () => [] });
    const g1 = await clusterGraph("local"); assert.equal(builds, 1);
    now = 10 * 60_000; wait = gate();
    const g2 = await clusterGraph("local");           // stale: answered at once from the last graph
    assert.equal(g2, g1);
    const [a, b] = [clusterGraph("local"), clusterGraph("local")];
    assert.equal(await a, g1); assert.equal(await b, g1);
    assert.equal(builds, 2, "one background rebuild, not three");
    release(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
    _resetGraph();
  });
});
