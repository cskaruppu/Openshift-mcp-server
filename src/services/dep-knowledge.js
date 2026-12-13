/**
 * What the SOP library says about an application's dependencies: for each
 * service, what it does and what users see if it fails; for each link, what
 * the caller uses it for and what breaks. Read from service cards ("What it
 * does", "Depends on", "Used by") and the architecture document's components
 * table. Nothing is guessed: a link with no document keeps only its config.
 */
import { allows } from "./sop-rag.js";

const clean = (s = "") => String(s).replace(/`/g, "").replace(/\*\*/g, "").trim();
const firstSentence = (t = "") => { const s = clean(String(t).split(/\n\n/)[0].replace(/\s+/g, " ")); const m = s.match(/^(.+?[.!?])(\s|$)/); return (m ? m[1] : s).slice(0, 200); };

/** Pipe tables in a section's text → [{ header: [..], rows: [[..]] }]. */
export function tablesOf(text = "") {
  const out = [];
  let cur = null;
  for (const line of String(text).split("\n")) {
    const l = line.trim();
    if (!l.startsWith("|")) { cur = null; continue; }
    const cells = l.replace(/^\||\|$/g, "").split("|").map((c) => clean(c));
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (!cur) { cur = { header: cells, rows: [] }; out.push(cur); } else cur.rows.push(cells);
  }
  return out;
}
const section = (doc, re) => (doc?.sections || []).find((s) => re.test(s.heading || ""));
const rowFor = (tables, name) => {
  for (const t of tables) for (const r of t.rows) {
    const first = (r[0] || "").toLowerCase();
    if (first === name.toLowerCase() || first.startsWith(`${name.toLowerCase()} `) || first.split(/[\s(]/)[0] === name.toLowerCase()) return { t, r };
  }
  return null;
};
const col = (t, re) => t.header.findIndex((h) => re.test(h));

export function impactKnowledge(impact, docs = [], ns = null) {
  if (!impact) return null;
  const live = docs.filter((d) => d.status !== "draft" && d.status !== "quarantined");
  const inNs = (d) => !ns || allows(d.scope?.namespaces || [], ns);
  const names = impact.services.map((s) => s.name);
  const card = new Map();
  for (const n of names) { const d = live.find((x) => x.kind === "service" && String(x.service || "").toLowerCase() === n.toLowerCase() && inNs(x)); if (d) card.set(n, d); }
  const arch = live.filter((d) => d.kind === "architecture" && inNs(d) && (d.services || []).some((s) => names.includes(s)))
    .sort((a, b) => (b.services || []).filter((s) => names.includes(s)).length - (a.services || []).filter((s) => names.includes(s)).length)[0] || null;
  const comp = arch ? tablesOf(section(arch, /components?/i)?.text || "") : [];

  const nodes = {};
  for (const n of names) {
    const c = card.get(n);
    const does = c ? firstSentence(section(c, /what it does/i)?.text || "") : null;
    const hit = rowFor(comp, n);
    const users = hit ? hit.r[col(hit.t, /users see|if it fails/i)] || null : null;
    if (does || users) nodes[n] = { does: does || null, usersSee: users || null, card: c ? { id: c.id, title: c.title } : null };
  }
  const links = {};
  for (const l of impact.path || []) {
    const a = card.get(l.from), b = card.get(l.to);
    const dep = a ? rowFor(tablesOf(section(a, /depends on/i)?.text || ""), l.to) : null;
    const used = b ? rowFor(tablesOf(section(b, /used by/i)?.text || ""), l.from) : null;
    const ifBreaks = (dep && dep.r[dep.r.length - 1]) || (used && used.r[used.r.length - 1]) || null;
    const usedFor = b ? firstSentence(section(b, /what it does/i)?.text || "") : null;
    const from = [a && a.id, b && b.id, arch && (dep || used || usedFor) ? arch.id : null].filter(Boolean);
    if (ifBreaks || usedFor) links[`${l.from}>${l.to}`] = { usedFor, ifBreaks, docs: [...new Set(from)] };
  }
  return { nodes, links, arch: arch ? { id: arch.id, title: arch.title } : null };
}
