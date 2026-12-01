/**
 * Fleet knowledge graph as tools for AI Chat and MCP clients (Claude, Copilot…):
 * blast radius, access paths, attack paths and the AI bill of materials, each
 * with the path it was found on. Read-only.
 */
import { z } from "zod";

async function askCluster(cluster, question, params = {}) {
  const KG = await import("../services/knowledge-graph/index.js");
  if (!KG.enabled()) throw new Error("The knowledge graph is turned off (KNOWLEDGE_GRAPH=off)");
  const SP = await import("../services/spoke-proxy.js");
  const c = cluster || "local";
  if (c !== "local" && SP.hasSpoke(c)) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
    const headers = { Accept: "application/json" };
    const tok = process.env.HUB_API_TOKEN || process.env.MCP_API_TOKEN;
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const r = await SP.fedFetch(new URL(`/api/graph/${question}?${qs}`, SP.getSpokeUrl(c)).toString(), { headers, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${c} answered ${r.status}`);
    return r.json();
  }
  return KG.ask("local", question, params);
}

const pathText = (steps) => steps.map((s) => `${s.name}${s.sub ? ` (${s.sub})` : ""}`).join(" → ");

export async function graphBlast({ node, cluster = null }) {
  const r = await askCluster(cluster, "blast", { node });
  return {
    node, cluster: r.cluster, kpis: r.kpis,
    business: r.columns.business.map((b) => ({ name: b.name, tier: b.tier, state: r.stateText[b.state], path: (b.path || []).join(" → ") })),
    apps: r.columns.apps.map((a) => ({ name: a.name, ns: a.ns, state: r.stateText[a.state] })),
    suggestions: r.suggestions.map((s) => s.title + ": " + s.text), note: r.note,
  };
}
export async function graphAccess({ user, verb = "*", resource = "*", namespace = null, cluster = null }) {
  const r = await askCluster(cluster, "access", { user, verb, resource, namespace });
  return { user, question: r.question, direct: r.direct, hidden: r.hidden, paths: r.paths.map((p) => ({ kind: p.kind, path: pathText(p.steps) })) };
}
export async function graphAttackPaths({ cluster = null }) {
  const r = await askCluster(cluster, "attack-paths", {});
  return { kpis: r.kpis, note: r.note, scansAvailable: r.scans, findings: r.findings.slice(0, 15).map((f) => ({ workload: `${f.ns}/${f.workload}`, priority: f.tier, topCve: f.cves[0], exposed: f.exposed, reachesData: f.dataTargets, path: pathText(f.steps), fix: f.fix })) };
}
export async function graphAiBom({ model = null, cluster = null }) {
  const r = await askCluster(cluster, "ai-bom", { model });
  return { models: r.models, singlePointsOfFailure: r.spof, selected: r.selected, evidence: r.checklist };
}

export const AGENT_TOOLS = [
  { name: "graph_blast_radius", description: "Knowledge graph: what breaks if a node goes down, followed pod → service → app → business service (with tier), plus fixes before maintenance.",
    input_schema: { type: "object", properties: { node: { type: "string" }, cluster: { type: "string" } }, required: ["node"] }, handler: (a) => graphBlast(a || {}) },
  { name: "graph_access_paths", description: "Knowledge graph: every route by which a user can do something (default: full control), including hidden routes through groups, pods running as powerful service accounts, impersonation or role binding.",
    input_schema: { type: "object", properties: { user: { type: "string" }, verb: { type: "string" }, resource: { type: "string" }, namespace: { type: "string" }, cluster: { type: "string" } }, required: ["user"] }, handler: (a) => graphAccess(a || {}) },
  { name: "graph_attack_paths", description: "Knowledge graph: which vulnerable workloads an attacker can reach from the internet and which sensitive data they could get to; ranks CVEs by real exposure, not score.",
    input_schema: { type: "object", properties: { cluster: { type: "string" } }, required: [] }, handler: (a) => graphAttackPaths(a || {}) },
  { name: "graph_ai_bom", description: "Knowledge graph: AI bill of materials — each served model, its data sources, GPU nodes, the apps that call it, single points of failure and ISO 42001 / EU AI Act evidence.",
    input_schema: { type: "object", properties: { model: { type: "string" }, cluster: { type: "string" } }, required: [] }, handler: (a) => graphAiBom(a || {}) },
];

export function registerGraphTools(server) {
  const wrap = (fn) => async (a) => {
    try { return { content: [{ type: "text", text: JSON.stringify(await fn(a || {}), null, 2) }] }; }
    catch (e) { return { content: [{ type: "text", text: `Knowledge graph: ${e.message}` }], isError: true }; }
  };
  server.tool("graph_blast_radius", AGENT_TOOLS[0].description, { node: z.string(), cluster: z.string().optional() }, wrap(graphBlast));
  server.tool("graph_access_paths", AGENT_TOOLS[1].description, { user: z.string(), verb: z.string().optional(), resource: z.string().optional(), namespace: z.string().optional(), cluster: z.string().optional() }, wrap(graphAccess));
  server.tool("graph_attack_paths", AGENT_TOOLS[2].description, { cluster: z.string().optional() }, wrap(graphAttackPaths));
  server.tool("graph_ai_bom", AGENT_TOOLS[3].description, { model: z.string().optional(), cluster: z.string().optional() }, wrap(graphAiBom));
}
