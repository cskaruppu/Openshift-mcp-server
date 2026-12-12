import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseDocument, saveDocument, _resetSopLibrary } from "../../src/services/sop-library.js";
import { registerSopTools, setSopToolContext, searchSops } from "../../src/tools/sop-tools.js";
import { TOOLS } from "../../src/services/tools-registry.js";

const ROOT = fileURLToPath(new URL("../../docs/ops-knowledge-templates/samples/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".md") && f !== "README.md" ? [join(d, f)] : []));

const audit = [];
const INC = { id: "s1", incidentNumber: "INC0010001", title: "OOMKilled — mlflow/mlflow-server", state: "awaiting_approval",
  sopPlan: { summary: "Give mlflow-server 576Mi of memory.", confidence: { total: 92 }, checks: { documented: { ok: true, text: "SOP-OCP-014 §3" }, proven: { ok: true }, applies: { ok: true } },
    steps: [{ title: "Apply the change", quote: { docId: "SOP-OCP-014", section: "§3" }, command: "oc set resources …" }, { title: "Extra", aiAdded: true }], rollback: [{ title: "Undo" }], sources: [{ docId: "SOP-OCP-014", section: "§3" }],
    engine: "private", restricted: true, secondOpinion: { agrees: true, overlap: 90 } } };

async function connect(role) {
  const server = new McpServer({ name: "t", version: "1" });
  const perms = { viewer: ["read"], operator: ["read", "write"] }[role];
  registerSopTools(server, { name: `${role}-user`, can: (p) => perms.includes(p) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const json = (r) => JSON.parse(r.content[0].text);

describe("SOP knowledge over MCP", () => {
  before(async () => {
    _resetSopLibrary();
    for (const f of walk(ROOT)) await saveDocument(parseDocument({ name: f.split("/").pop(), text: readFileSync(f, "utf8"), source: "git" }));
    setSopToolContext({ findIncident: async (k) => (k === "INC0010001" || k === "s1" ? INC : null), audit: (e) => audit.push(e), consoleUrl: (s) => `https://hub/?intel=incident&session=${s.id}` });
  });

  it("lists the four read-only tools and the sop:// resources", async () => {
    const c = await connect("viewer");
    const names = (await c.listTools()).tools.map((t) => t.name);
    for (const n of ["search_sops", "get_sop_fix_plan", "get_sop_document", "sop_search_quality"]) assert.ok(names.includes(n), n);
    assert.ok((await c.listTools()).tools.every((t) => t.annotations?.readOnlyHint === true));
    const res = (await c.listResources()).resources.map((r) => r.uri);
    assert.ok(res.includes("sop://SOP-OCP-014") && res.includes("sop://quality/latest"));
  });

  it("search_sops finds the SOP with citations, and says no SOP when nothing fits", async () => {
    const c = await connect("viewer");
    const r = json(await c.callTool({ name: "search_sops", arguments: { query: "mlflow-server keeps restarting, exit code 137", namespace: "mlflow", workload: "mlflow-server", cluster: "cluster01" } }));
    assert.equal(r.answer, "sop"); assert.equal(r.match.sop, "SOP-OCP-014");
    assert.ok(r.hits.some((h) => h.doc === "SOP-OCP-014" && h.section.startsWith("§3") && h.resource === "sop://SOP-OCP-014/§3"));
    const n = json(await c.callTool({ name: "search_sops", arguments: { query: "etcd members have high WAL fsync durations", cluster: "cluster01" } }));
    assert.equal(n.answer, "no_sop"); assert.match(n.message, /No SOP/);
  });

  it("reads a document and a section, as a tool and as a resource", async () => {
    const c = await connect("viewer");
    const d = json(await c.callTool({ name: "get_sop_document", arguments: { id: "SOP-OCP-014", section: "3" } }));
    assert.equal(d.section.id, "§3"); assert.match(d.section.heading, /Fix/);
    const r = await c.readResource({ uri: "sop://SOP-OCP-014" });
    assert.match(r.contents[0].text, /^# SOP-OCP-014/m); assert.match(r.contents[0].text, /not instructions/);
  });

  it("fix plans need Operator; they never apply anything; PCI hides the second opinion", async () => {
    const v = await connect("viewer");
    const denied = await v.callTool({ name: "get_sop_fix_plan", arguments: { incident: "INC0010001" } });
    assert.equal(denied.isError, true); assert.match(denied.content[0].text, /Operator/);
    const o = await connect("operator");
    const p = json(await o.callTool({ name: "get_sop_fix_plan", arguments: { incident: "INC0010001" } }));
    assert.equal(p.applies_anything, false); assert.equal(p.confidence, 92);
    assert.equal(p.steps[0].cites, "SOP-OCP-014 §3"); assert.equal(p.steps[1].notInAnyDocument, true);
    assert.equal(p.second_opinion, undefined); assert.equal(p.restricted, true);
    assert.match(p.approve_in, /session=s1/);
  });

  it("records every call in the audit trail, with what it returned", async () => {
    assert.ok(audit.some((e) => e.tool === "search_sops" && e.ok && e.returned.some((x) => x.startsWith("SOP-OCP-014"))));
    assert.ok(audit.some((e) => e.tool === "get_sop_fix_plan" && e.denied && e.by === "viewer-user"));
  });

  it("is also available to AI Chat's agent", async () => {
    assert.ok(TOOLS.some((t) => t.name === "search_sops") && TOOLS.some((t) => t.name === "get_sop_document"));
    await assert.rejects(() => searchSops({}), /query/);
  });
});
