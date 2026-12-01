/**
 * AI Chat answers from the knowledge graph. Recognises graph questions and
 * answers them from this cluster's graph (no AI model needed), with the path
 * as evidence:
 *   "what breaks if worker-2 goes down?"        → blast radius
 *   "why does bob have cluster-admin?"          → access paths
 *   "can alice delete secrets in payments?"      → access paths for that permission
 *   "which CVEs are exploitable / attack paths?" → attack paths
 *   "AI-BOM for llama-31-8b" / "which apps use llama-31-8b?" → AI bill of materials
 * Names are matched against things that exist in the graph, so ordinary chat
 * is never taken over by mistake.
 */
import * as KG from "./index.js";

const esc = (s) => String(s ?? "").replace(/\|/g, "\\|");
const words = (m) => new Set(String(m).toLowerCase().match(/[a-z0-9][a-z0-9._:-]*[a-z0-9]/g) || []);
const findName = (msg, names) => { const w = words(msg); return names.filter((n) => w.has(String(n).toLowerCase())).sort((a, b) => b.length - a.length)[0] || null; };

// What-if wording only: "why did worker-2 fail?" stays a diagnosis question.
const BLAST = /\b(blast\s+radius|what\s+(breaks|would\s+break|happens|is\s+affected|depends\s+on)|what\s+if\b|if\s+\S+\s+(goes|went|is)\s+down|if\s+\S+\s+(fails|dies|is\s+drained)|impact\s+of\s+(losing|draining)|losing\s+\S+)/i;
const ACCESS = /\b(why|how)\b[\s\S]*\b(ha(s|ve)|got|get|gets)\b[\s\S]*\b(admin|cluster-admin|access|permission|rights|full\s+control)\b|\baccess\s+paths?\b|\bhidden\s+admin/i;
const CAN = /\bcan\s+([a-z0-9][a-z0-9._@-]*)\s+(get|list|watch|create|update|patch|delete|impersonate|exec)\s+([a-z0-9/._-]+?)(?:\s+in\s+([a-z0-9][a-z0-9-]*))?\s*\??$/i;
const ATTACK = /\b(attack\s+paths?|exploitable|reachable\s+from\s+(the\s+)?internet|which\s+cves?\b[\s\S]*\b(reach|expos|exploit|urgent|first)|what\s+can\s+an?\s+attacker)\b/i;
const BOM = /\b(ai[- ]?bom|bill\s+of\s+materials|which\s+apps?\s+(use|call|depend)|who\s+(uses|calls)\s+(the\s+)?model|model\s+lineage)\b/i;

function linkLine(where) { return `\n\nFrom the fleet knowledge graph. Full view: ${where}.`; }
/** Summary first, then the graph, then the details. */
const withGraph = (lines, head, token) => [...lines.slice(0, head)].join("\n") + (token || "") + "\n" + lines.slice(head).join("\n");

/** A graph card for the chat (@@KG_GRAPH|json@@), drawn by the console. */
export function graphToken(card) {
  return `\n\n@@KG_GRAPH|${JSON.stringify(card).replace(/@@/g, "@ @")}@@\n`;
}
const LV = { down: "r", brief: "r", degraded: "a", ok: "n" };

function blastCard(r, node) {
  const c = r.columns;
  const columns = [
    { title: "Node", items: [{ id: c.node.id, name: node, sub: "what-if: down", level: "r" }] },
    { title: "Workloads", items: c.pods.slice(0, 10).map((p) => ({ id: p.id, name: p.name, sub: p.sub, level: LV[p.state] })) },
    { title: "Services", items: c.services.slice(0, 10).map((x) => ({ id: x.id, name: x.name, sub: "Service", level: LV[x.state] })) },
    { title: "Applications", items: c.apps.slice(0, 10).map((a) => ({ id: a.id, name: a.name, sub: r.stateText[a.state], level: LV[a.state] })) },
    ...(c.business.length ? [{ title: "Business service", items: c.business.map((b) => ({ id: b.id, name: b.name, sub: `${b.tier ? `Tier ${b.tier} · ` : ""}${r.stateText[b.state]}`, level: LV[b.state] })) }] : []),
  ].filter((x) => x.items.length);
  return { view: "columns", title: `Blast radius · ${node}`, columns, links: r.links, legend: [["r", "Goes down"], ["a", "Degraded"]] };
}
function accessCard(r, title) {
  return { view: "paths", title, sharedEnd: true, paths: r.paths.slice(0, 6).map((p, i) => ({ kind: p.kind, steps: p.steps, label: `Path ${i + 1} · ${p.kind}` })), legend: [["r", "Admin-level grant"], ["a", "Indirect step"]] };
}
function attackCard(r) {
  const tier = { "fix-now": ["Fix now", "r"], "this-week": ["This week", "a"], planned: ["Planned", "n"] };
  const f = r.findings.slice(0, 5);
  return { view: "paths", title: "How an attacker would get in", sharedEnd: false, paths: f.map((x) => ({ kind: x.tier === "fix-now" ? "direct" : "hidden", level: tier[x.tier][1], steps: x.steps, label: `${tier[x.tier][0]} · ${x.cves[0]?.id || ""} · CVSS ${x.cves[0]?.cvss ?? "?"}` })), legend: [["r", "Exploitable path"], ["a", "Vulnerable, contained"]] };
}
function bomCard(r) {
  const sel = r.models.find((m) => m.isvc === r.selected) || r.models[0];
  const lv = (m) => (m.isvc === sel.isvc ? "v" : "n");
  const uniq = (items) => { const m = new Map(); for (const x of items) { const cur = m.get(x.id); if (!cur || (x.level !== "n" && cur.level === "n")) m.set(x.id, x); } return [...m.values()]; };
  const spof = new Set(r.spof.filter((s) => s.models.includes(sel.isvc)).map((s) => s.node));
  const columns = [
    { title: "Data", items: uniq(r.models.flatMap((m) => m.data.map((d) => ({ id: `d:${d.name}`, name: d.name, sub: d.owner ? `owner ${d.owner}` : "owner missing", level: m.isvc === sel.isvc ? (d.owner ? "v" : "a") : "n" })))) },
    { title: "Model", items: r.models.map((m) => ({ id: `m:${m.isvc}`, name: m.model || m.isvc, sub: m.version ? `version ${m.version}` : "", level: lv(m) })) },
    { title: "GPU node", items: r.gpuNodes.map((n) => ({ id: `g:${n.name}`, name: n.name, sub: `${n.gpus || "?"} × ${n.product || "GPU"}`, level: spof.has(n.name) ? "a" : n.models.includes(sel.isvc) ? "v" : "n" })) },
    { title: "Serving", items: r.models.map((m) => ({ id: `s:${m.isvc}`, name: m.isvc, sub: `${m.replicas} replica${m.replicas === 1 ? "" : "s"}`, level: lv(m) })) },
    { title: "Apps", items: uniq(r.models.flatMap((m) => m.apps.map((a) => ({ id: `a:${a.name}`, name: a.name, sub: a.owner || a.ns || "", level: lv(m) })))) },
  ].filter((x) => x.items.length);
  const links = r.models.flatMap((m) => [...m.data.map((d) => ({ from: `d:${d.name}`, to: `m:${m.isvc}` })), ...m.nodes.map((n) => ({ from: `m:${m.isvc}`, to: `g:${n}` })), ...m.nodes.map((n) => ({ from: `g:${n}`, to: `s:${m.isvc}` })), ...m.apps.map((a) => ({ from: `s:${m.isvc}`, to: `a:${a.name}` }))].map((l) => ({ ...l, level: m.isvc === sel.isvc ? "v" : "n" })));
  return { view: "columns", title: `AI bill of materials · ${sel.model || sel.isvc}`, columns, links, legend: [["v", "Selected model"], ["a", "Single point of failure"]] };
}

function blastReply(r, node) {
  const c = r.columns;
  const lines = [`**What breaks if ${node} goes down** — ${r.cluster === "local" ? "this cluster" : r.cluster}`, ""];
  lines.push(`Risk **${r.kpis.risk}/100** · ${r.kpis.tier1Affected} Tier 1 service${r.kpis.tier1Affected === 1 ? "" : "s"} · ${r.kpis.appsAffected} app${r.kpis.appsAffected === 1 ? "" : "s"} · ${r.kpis.podsToMove} pods move · ${r.kpis.cannotMove} cannot move`);
  if (c.business.length) {
    lines.push("", "| Business service | Tier | Effect | Path |", "|---|---|---|---|");
    for (const b of c.business) lines.push(`| ${esc(b.name)} | ${b.tier ?? "—"} | ${esc(r.stateText[b.state])} | ${esc((b.path || []).join(" → "))} |`);
  }
  if (c.pods.length) {
    lines.push("", "| Workload | Namespace | Replicas on the node | Effect |", "|---|---|---|---|");
    for (const p of c.pods.slice(0, 12)) lines.push(`| ${esc(p.name)} | ${esc(p.ns)} | ${p.lost} of ${p.total}${p.cantMove ? " · storage on node" : ""} | ${esc(r.stateText[p.state])} |`);
  } else lines.push("", `No application workloads run on ${node}.`);
  if (r.suggestions.length) {
    lines.push("", "**Fix before maintenance**");
    for (const s of [...r.suggestions].sort((a, b) => (a.level === "crit" ? 0 : 1) - (b.level === "crit" ? 0 : 1)).slice(0, 5)) lines.push(`- ${s.title}: ${s.text}`);
  }
  if (r.note) lines.push("", r.note);
  return withGraph(lines, 3, c.pods.length ? graphToken(blastCard(r, node)) : "") + linkLine("Automation Hub → Ops Twin → A node fails, or Knowledge graph → Explore");
}

function accessReply(r, q) {
  const full = q.verb === "*" && q.resource === "*";
  const title = full ? `Why ${r.user} has full control` : `Can ${r.user} ${q.verb} ${q.resource}${q.namespace ? ` in ${q.namespace}` : ""}?`;
  const lines = [`**${title}** — ${r.paths.length} path${r.paths.length === 1 ? "" : "s"} (${r.direct} direct, ${r.hidden} hidden)`, ""];
  if (!r.paths.length) lines.push(full ? `${r.user} has no route to full control on this cluster.` : `No: ${r.user} cannot ${q.verb} ${q.resource}${q.namespace ? ` in ${q.namespace}` : ""} on this cluster.`);
  r.paths.slice(0, 8).forEach((p, i) => lines.push(`${i + 1}. ${p.kind === "hidden" ? "**Hidden** · " : ""}${p.steps.map((s) => `${s.name}${s.sub ? ` (${s.sub})` : ""}`).join(" → ")}`));
  const sa = r.paths.flatMap((p) => p.steps).find((s) => s.kind === "ServiceAccount");
  const grp = r.paths.flatMap((p) => p.steps).find((s) => s.kind === "Group");
  if (grp || sa) lines.push("", "**Suggestions**");
  if (grp) lines.push(`- Held through the group **${grp.name}** all the time: give it on request for a few hours instead.`);
  if (sa) lines.push(`- **${sa.name}** is too powerful: anyone who can create pods in **${sa.ns}** can act as it. Narrow its role.`);
  return withGraph(lines, 1, r.paths.length ? graphToken(accessCard(r, title)) : "") + linkLine("Automation Hub → User & Access → Access paths (every cluster)");
}

function attackReply(r) {
  const lines = [`**Attack paths** — ${r.kpis.exploitable} exploitable now, ${r.kpis.thisWeek} reachable without sensitive data, ${r.kpis.vulnerableWorkloads} vulnerable workloads in all`, ""];
  if (!r.scans) lines.push("No image scan results on this cluster yet: run an image scan first.");
  const order = { "fix-now": "Fix now", "this-week": "This week", planned: "Planned" };
  if (r.findings.length) {
    lines.push("| Priority | Workload | Top CVE | From outside | Reaches |", "|---|---|---|---|---|");
    for (const f of r.findings.slice(0, 10)) lines.push(`| ${order[f.tier]} | ${esc(`${f.ns}/${f.workload}`)} | ${esc(f.cves[0]?.id)} (${f.cves[0]?.cvss ?? "?"})${f.kev ? " · KEV" : ""} | ${f.exposed ? esc(f.entries.map((e) => e.name).join(", ")) : "no"} | ${esc(f.dataTargets.join(", ") || "—")} |`);
    const top = r.findings.find((f) => f.tier === "fix-now");
    if (top) lines.push("", `**Path:** ${top.steps.map((s) => s.name).join(" → ")}`, "", top.fix);
  } else if (r.scans) lines.push("No critical or high CVE in running workloads.");
  if (r.note) lines.push("", r.note);
  return withGraph(lines, 1, r.findings.length ? graphToken(attackCard(r)) : "") + linkLine("Vulnerability Center → Attack paths");
}

function bomReply(r) {
  const m = r.models.find((x) => x.isvc === r.selected) || r.models[0];
  if (!m) return "No KServe models are served on this cluster." + linkLine("Private AI Factory → AI-BOM");
  const lines = [`**AI bill of materials · ${m.model || m.isvc}**`, "",
    `- Serving: ${m.isvc} (${m.replicas} replica${m.replicas === 1 ? "" : "s"}${m.ready ? "" : ", not ready"})`,
    `- GPU nodes: ${m.nodes.join(", ") || "—"}`,
    `- Apps calling it: ${m.apps.map((a) => a.name + (a.owner ? ` (${a.owner})` : "")).join(", ") || "none labelled (tcs.com/uses-model)"}`,
    `- Data: ${m.data.map((d) => d.name + (d.owner ? "" : " (owner missing)")).join(", ") || "none declared"}`];
  const spof = r.spof.find((s) => s.models.includes(m.isvc));
  if (spof) lines.push(`- **Single point of failure:** ${spof.node} (${spof.models.join(" + ")} stop together)`);
  lines.push("", "| Evidence (ISO 42001 · EU AI Act) | Status |", "|---|---|");
  for (const c of r.checklist) lines.push(`| ${esc(c.label)} — ${esc(c.detail)} | ${c.ok === "ok" ? "✓" : c.ok === "gap" ? "gap" : "missing"} |`);
  return withGraph(lines, 1, graphToken(bomCard(r))) + linkLine("Private AI Factory → AI-BOM");
}

/**
 * The graph answer for a chat message, or null when it is not a graph
 * question. isAdmin gates access-path answers (they show who holds what).
 */
export async function graphChatReply(message, { isAdmin = false } = {}) {
  if (!KG.enabled()) return null;
  const msg = String(message || "").trim();
  if (!msg || msg.length > 400) return null;
  const wantAttack = ATTACK.test(msg), wantBom = BOM.test(msg), wantAccess = ACCESS.test(msg) || CAN.test(msg), wantBlast = BLAST.test(msg);
  if (!wantAttack && !wantBom && !wantAccess && !wantBlast) return null;
  let g;
  try { g = await KG.clusterGraph("local"); } catch { return null; }
  if (wantAttack) return { reply: attackReply(await KG.ask("local", "attack-paths", {})), kind: "attack-paths" };
  const models = g.ofKind("InferenceService").map((n) => n.name);
  const model = findName(msg, [...models, ...g.ofKind("Model").map((n) => n.name)]);
  if (wantBom && (model || models.length)) {
    const isvc = models.includes(model) ? model : g.ofKind("InferenceService").find((s) => g.out(s.id, "SERVES").some((e) => g.get(e.to).name === model))?.name || null;
    return { reply: bomReply(await KG.ask("local", "ai-bom", { model: isvc || model || null })), kind: "ai-bom" };
  }
  if (wantAccess) {
    const users = g.ofKind("User").map((n) => n.name);
    const can = msg.match(CAN);
    const user = can && users.includes(can[1]) ? can[1] : findName(msg, users);
    if (user) {
      if (!isAdmin) return { reply: "Access paths show who holds what on the cluster, so they are shown to admins.", kind: "access" };
      const q = can ? { verb: can[2].toLowerCase(), resource: can[3].toLowerCase(), namespace: can[4] || null } : { verb: "*", resource: "*", namespace: null };
      return { reply: accessReply(await KG.ask("local", "access", { user, ...q }), q), kind: "access" };
    }
  }
  if (wantBlast) {
    const node = findName(msg, g.ofKind("Node").map((n) => n.name));
    if (node) return { reply: blastReply(await KG.ask("local", "blast", { node }), node), kind: "blast" };
  }
  return null;
}
