# SOP retrieval (RAG): design and quality test

The fix plan for every incident is grounded in the organisation's own SOPs,
architecture documents and service cards. This page describes how the right
document is found, and how we prove it is the right one.

## Pipeline

| Stage | What it does | Where |
|---|---|---|
| Chunking | By SOP section (§3, §3.2); each chunk keeps its section number | `sop-library.js` `chunksOf` |
| Query | Incident title, signal, rule, root cause, prepared fix, plus an operations vocabulary (`OPS_TERMS`: "exit 137" → OOMKilled, "x509" → certificate…) | `sop-rag.js` `queryOf`, `expandQuery` |
| Filter | Scope (cluster, namespace, OpenShift version). `applies_to` is strict only when some SOP declares the alert; otherwise every SOP competes on content (Prometheus alert names and ticket text) | `docApplies` |
| Keyword search | BM25 | `search` |
| Meaning search | bge-m3 embeddings on the Private AI Factory (`PRIVATE_AI_EMBED_URL`) | `search` |
| Fusion | Reciprocal Rank Fusion (k = 60) when both are available | `search` |
| Graph boost | Service card of the workload, architecture of the application, documents naming its neighbours | `search` |
| Re-rank | Optional cross-encoder (`PRIVATE_AI_RERANK_URL`) | `search` |
| Match strength | `declared` (applies_to), `strong` (≥ 35% of the problem's distinctive words, or close meaning match), `weak` | `search` → `match` |
| Corrective search | When weak, search again with the incident's own evidence (events, log lines, exit codes) | `retrieve` |
| Abstain | A weak SOP is shown for reference, marked "weak match", and never used for the plan | `planFix` |
| Parent section | Passages are given to the AI as their whole section; the chosen SOP's fix section is always included | `search` |
| Grounding | The AI must cite sections it was given, or its plan is discarded | `validateAiPlan` |

No LangChain / LangGraph / LlamaIndex: the pipeline is small, auditable, and
runs air-gapped. The incident orchestrator already provides the agent graph
(states, approvals, rollback).

## Quality test

Each case is an incident and the SOP that should answer it, or "none".

- **Sample set:** `docs/ops-knowledge-templates/samples/golden/rag-cases.json` (41 cases: detector rules, Prometheus alerts, ticket text, nothing-covers-it). A copy ships in the image (`src/services/rag-sample-cases.json`).
- **Your cases:** added in SOP library → Search quality → Details.
- **Learned cases:** incidents whose SOP-based fix was verified and held.

Measures: right SOP first, right SOP in the top 5, MRR, fix section found,
correct "no SOP", and confidently wrong (a wrong SOP used without a warning).

Runs daily on the hub, after the library changes, and on demand (Run test).
Download report gives a Markdown report for customers or auditors.

```bash
npm run eval:rag          # sample set, keyword search
npm run eval:rag -- --json
```

`test/unit/rag-eval.test.js` is the release gate: right SOP first ≥ 90%, top 5
= 100%, correct "no SOP" = 100%, confidently wrong ≤ 5%.

### Results on the sample set (keyword search, no embeddings)

| | Before | After |
|---|---|---|
| Right SOP first | 70.3% | 94.6% |
| Right SOP in top 5 | 70.3% | 100% |
| Fix section found | 21.6% | 100% |
| Correct "no SOP" | 0% | 100% |
| Confidently wrong | 36.6% | 2.4% |

The sample set was also used to tune the vocabulary and the match threshold, so
the numbers that matter for a customer are those on their own cases and
learned cases.

## API

- `GET /api/sop-library/quality` — last run, history, case count
- `POST /api/sop-library/quality/run`
- `GET /api/sop-library/quality/report.md`
- `GET|POST /api/sop-library/quality/cases`, `DELETE /api/sop-library/quality/cases/:id` (Admin)

## SOP knowledge over MCP

The same search is available to any MCP client on the endpoint (`/sse`):
Claude, Copilot, ServiceNow agents, or a customer's own LangGraph / LangChain
agent (for example through `langchain-mcp-adapters`).

| Tool | Returns | Role |
|---|---|---|
| `search_sops` | Ranked sections with match strength and citations; `answer: "no_sop"` when nothing fits | Viewer+ |
| `get_sop_fix_plan` | The checked plan for an incident: steps citing sections, three checks, confidence, rollback, link to approve in the console | Operator+ |
| `get_sop_document` | One document, or one section (`section: "3"`) | Viewer+ |
| `sop_search_quality` | The latest quality test | Viewer+ |

Resources: `sop://{id}`, `sop://{id}/{section}`, `sop://quality/latest`.

All read-only (`readOnlyHint`): nothing is applied through MCP. Roles come from
the session's sign-in. PCI / restricted incidents return only the private-model
plan. Every call is written to Audit (source `mcp-sop`) with the documents it
returned. AI Chat's own agent uses `search_sops` and `get_sop_document` too.

## Document access control

Front matter in any SOP, architecture document or card:

```yaml
access:
  level: restricted        # public | internal (default) | restricted | confidential
  namespaces: [payments, "payments-*"]
  groups: [payments-sre]   # optional; also roles: [operator], users: [alice]
```

- **Restricted / confidential** documents are shown (SOP library, downloads,
  MCP search, documents and `sop://` resources) only to admins, the named
  users, groups or roles, and people who may see one of the namespaces.
- They are used only for incidents in those namespaces.
- **Confidential** passages never go to an outside model: a plan that uses one
  is written on Private AI Factory only.
- AI Chat's own agent sees public and internal documents only.
- A fix plan returned over MCP names sections from documents the caller cannot
  read as "a restricted document" instead of quoting them.

## Prompt injection protection

Layered, following OWASP LLM01:

1. **Clean at intake:** invisible characters, bidi overrides and HTML comments
   are removed, so text people cannot see never reaches a model.
2. **Scan at intake:** instructions aimed at an AI, fake system prompts,
   requests for secrets or to skip approval, links that leak data, long encoded
   blocks, and dangerous commands (pipe to shell, outside downloads, deleting
   namespaces / CRDs / nodes, granting cluster-admin, printing secrets) put the
   document in **Needs review**. It is not used for any search or plan until an
   admin approves it; the approval holds until the text changes, and is audited.
3. **Fence at prompt time:** passages go between `<<DOC …>>` markers with a rule
   that they are data, not instructions; marker look-alikes inside are escaped.
   MCP results carry the same note for outside agents.
4. **Check the output:** an AI plan that adds links, commands, shell, secrets or
   approval shortcuts is discarded (and audited); the plan uses the SOP's own
   steps. Commands never come from the model: only from SOP steps or the
   prepared, dry-run fix.

Tests: `test/unit/sop-guard.test.js`.

## Word, PDF and diagrams

- Git sync reads `.md`, `.txt`, `.docx` and `.pdf`. Word and PDF files whose Git
  blob has not changed are not parsed again.
- Diagrams (PNG, JPEG, GIF, WebP, SVG, draw.io, up to 12 per document, 2 MB each)
  are attached when referenced from the Markdown, named after the document, or in
  a folder named after it; images inside Word files are extracted.
- SVG and draw.io labels, alt text and names form a searchable "Diagrams" (§D)
  section, scanned for prompt injection like any text.
- SVG is sanitised; images are served with `Content-Security-Policy: sandbox`,
  `nosniff`, and the document's access rules.
- Diagrams show on the document page (attach / remove for admins) and as
  thumbnails under architecture and service documents in an incident's
  Investigation → Knowledge used. `get_sop_document` lists them over MCP.
- Sources (Git, ServiceNow) are managed in the SOP library → Sources; Settings →
  Integrations links there.

## SOPs that learn from incidents

- **No SOP:** the root cause still comes from evidence and the AI (claims checked);
  the plan says no SOP covers it. After a verified fix, a **draft SOP** is written
  for the owner to approve (SOP library → Drafts).
- **SOP was incomplete or wrong:** after each incident that used an SOP, the
  product proposes an update for the owner:
  - a verified fix the SOP does not contain → a new fix step (with placeholders);
  - the SOP's fix was rolled back or failed → a warning in "When not to do this";
  - the fix kept being set back by Git / Argo CD / Helm → a permanent-fix note.
- Nothing changes until an admin approves. SOPs kept in the product are updated
  in place; SOPs from Git or ServiceNow get the updated file to commit there.
  Every proposal and decision is audited.
