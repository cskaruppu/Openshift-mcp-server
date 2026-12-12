#!/usr/bin/env node
// Retrieval quality test on the sample knowledge set: npm run eval:rag [-- --json] [-- --verbose]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "../src/services/sop-library.js";
import { runEval } from "../src/services/rag-eval.js";

const ROOT = fileURLToPath(new URL("../docs/ops-knowledge-templates/samples/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".md") && f !== "README.md" ? [join(d, f)] : []));
const docs = walk(ROOT).map((f) => parseDocument({ name: f.split("/").pop(), text: readFileSync(f, "utf8"), source: "git" }));
const set = JSON.parse(readFileSync(join(ROOT, "golden/rag-cases.json"), "utf8"));
const r = await runEval(set.cases, { docs }, { cluster: set.cluster });
if (process.argv.includes("--json")) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
const o = r.overall;
console.log(`SOP retrieval quality — ${docs.length} documents, ${o.cases} cases, search: ${r.method}`);
console.log(`  right SOP first (top-1) ${o.top1}%   in top 5 ${o.top5}%   MRR ${o.mrr}   fix section found ${o.fixSection}%`);
console.log(`  correct "no SOP" ${o.noSop?.correct ?? "-"}%   confidently wrong ${o.confidentlyWrong}%`);
for (const [g, s] of Object.entries(r.byGroup)) console.log(`  ${g.padEnd(9)} ${String(s.cases).padStart(3)} cases  top-1 ${s.top1 ?? "-"}%  top-5 ${s.top5 ?? "-"}%  no-SOP ${s.noSop?.correct ?? "-"}%`);
if (r.failures.length) { console.log("Misses:"); for (const f of r.failures) console.log(`  ${f.id.padEnd(16)} want ${f.expect.padEnd(12)} got ${String(f.chosen || "none").padEnd(12)}${f.weak ? " (weak)" : ""}${f.rank ? ` rank ${f.rank}` : ""}`); }
