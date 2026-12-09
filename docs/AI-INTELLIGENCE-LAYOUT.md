# AI Intelligence — layout, Prevent and Performance

AI Intelligence shows one cluster (the one picked on the cluster screen). It has
four tabs, organised by time, and every page lives in exactly one place.

| Tab | Question | Pages (left list) · inner tabs |
|---|---|---|
| **Needs you** · now | What must I decide right now? | One page: live incidents waiting for approval, fixes running now ("verifying 2 of 12"), repeat problems with no incident yet. One line links to *resolved today → Incidents* and *predicted → Prevent*. |
| **Incidents** · past | What happened, why, how was it fixed? | **All incidents** (Incidents · Fixes applied · ServiceNow register) · **Recurring problems** · **Signals** (Alerts & AI insights · Detected now · Cluster changes · Seen on other clusters) |
| **Prevent** · future | What is about to go wrong? | **Coming up** · **Change risk** · **Service levels** |
| **Automation** · rules | What may the AI do alone, and how well? | **Auto-remediation** (Policy · Detection & tickets · Learning loop) · **Root cause engine** · **Playbooks & rules** (Automation rules · Playbooks · Knowledge base) · **Performance** (Overview · AI accuracy · Agent network) |

The earlier layouts (classic, focused) are retired. All incidents has status
filters Open · Fixing · Resolved · Auto-fixed · Escalated · Archived (replacing
the separate Active, Fix history and Auto-fixed pages).

**Incident page** — the same page wherever an incident is opened (Needs you, All
incidents, Teams/Slack links): status timeline on top, then tabs **Root cause ·
Investigation · Fix · Dependencies · History · War room**, RCA before / after,
and **Ask AI about this**.

Colours mean the same in every tab: red live · blue fixing · green resolved ·
purple predicted · amber escalated.

## Prevent → Coming up

Measured on the cluster (Prometheus and the API), correlated on the hub:

| Prediction | Measured from |
|---|---|
| Out of memory | container working set vs limit, 6 h trend (steady growth only, r² ≥ 0.5) |
| Volume full | kubelet volume stats, 24 h trend |
| Crash loop | restarts in the last hour vs the hour before |
| Users see errors | OpenShift router 5xx rate vs the same time last week |
| Alert fires | Prometheus alerts in `pending` |
| No room if a node fails | memory requests vs worker capacity without the largest node |
| Certificate expires | TLS secrets expiring within 30 days (only names and dates are read out) |

Signals that raise confidence: the same problem on the same workload in the last
90 days (incident history), a rollout in the last 2 h, an earlier fix reset by
Git / Argo CD, and callers from the knowledge graph (impact).

**Act on now** shows predictions within 24 h, confidence ≥ 70 and at least 2
signals; the rest are under Next hour · 1–6 h · 6–24 h · Later. Details shows the
measured trend with its projection, why (each signal), the suggested prevention
(memory sized like the post-incident fix) and what happens if nothing is done.

**Prevent now** sends the prediction through the incident pipeline — root cause,
ServiceNow ticket, sized fix, dry run — then applies it with the person's
approval and verifies it (undo available). **Snooze** hides it for 4 h; **Not a
problem** hides it and counts against accuracy. Accuracy = predictions that came
true ÷ (came true + missed + not a problem); prevented ones are not rated.

Teams / Slack: a message for predictions within the next hour with confidence ≥ 80
(at most every 6 h per prediction).

Settings: `FORECAST_SOON_HOURS` (24), `FORECAST_MIN_CONFIDENCE` (70),
`FORECAST_NOTIFY_CONFIDENCE` (80), `FORECAST_INCLUDE_PLATFORM` (false — skips
openshift-* / kube-*), `FORECAST_TICK_MS` (10 min), `FORECAST_CACHE_MS` (3 min).

## Automation → Performance

Root causes rated right · fixed automatically (and undone) · incidents prevented
and prediction accuracy · median time to fix vs the previous period · incidents
per week by how they ended · trust earned per fix type · how the agents worked on
the last incident.

API: `GET /api/intelligence/forecast[?summary=1|fresh=1]`,
`POST /api/intelligence/forecast/act {id, action: prevent|snooze|dismiss|restore}`,
`GET /api/intelligence/performance?days=30`.

## SOP library and fixes grounded in your documents (RAG)

Every waiting incident gets a **fix plan from your own SOPs and architecture
documents**, prepared in the background (two per minute) and again whenever the
library changes.

**Where it shows**

| Where | What |
|---|---|
| Needs you card → Fix | The fix in plain words, the SOP it came from (📄 SOP-OCP-014 §3), "worked N× here", "dry run passed", confidence. The command is folded under **Show command**. |
| Incident page → Fix | Checked three ways (Documented · Proven · Applies now), the plan with each step quoting its SOP section, steps not in any document marked (−3 each), confidence from 5 parts, rollback, sources, **Re-check**. |
| Automation → Playbooks & rules → **SOP library** | Documents, coverage, out-of-date SOPs, drafts; upload; open a document to check it against the cluster or approve a draft. |
| Settings → Integrations → **Knowledge sources** | Git repository (URL, branch, folder) and ServiceNow knowledge (encoded query). Synced every 30 min (`SOP_SYNC_MS`). |

**How the RAG works (all inside your network)**

1. **Read** — Markdown with front matter (see `docs/ops-knowledge-templates`), text,
   Word, PDF (upload), ServiceNow articles (HTML). Sections are numbered (§3, §3.2),
   fix and rollback steps are read, secrets and IP addresses are masked before storing.
2. **Index** — passages of ~1,400 characters. With `PRIVATE_AI_EMBED_URL` set, each
   passage is embedded by **bge-m3 on Private AI Factory**; stored in Postgres
   (`sop_documents`, `sop_vectors`).
3. **Retrieve** — keyword (BM25) + meaning (cosine), filtered by each SOP's header
   (`applies_to`, `scope.clusters`, `scope.namespaces`, `scope.openshift`), boosted by
   the knowledge graph (the workload, its service card, what calls it and what it
   calls). Optional re-ranker: `PRIVATE_AI_RERANK_URL` (`/v1/rerank`, e.g.
   bge-reranker-v2-m3).
4. **Plan** — the root cause engine writes the plan from the retrieved passages only;
   a step citing a section that was not retrieved is marked "not in any document".
   Without AI the SOP's own steps are used. The prepared, dry-run command always
   replaces the SOP's template command.
5. **Which model writes the plan** follows Automation → Root cause engine: Auto =
   Private AI Factory first, Azure OpenAI if it does not answer. With **second
   opinion** on, both write a plan from the same passages and are compared by the SOP
   sections they rely on; when they differ the plan says so and loses 5 points.
   Azure OpenAI only receives the matched passages, masked. **PCI / restricted
   namespaces use Private AI Factory only** — if it is unavailable, the plan comes from
   the SOP itself, never an outside model. The fix areas show the model, the second
   opinion and 🔒 for restricted incidents.
6. **Confidence** (0–100) = documented + proven (verified fixes here and on other
   clusters, minus rollbacks) + applies now (workload exists, fits node and quota,
   OpenShift version in the SOP's scope) + dry run / Ops Twin + reversible, 20 each,
   minus penalties. When the SOP's action keeps failing here, the conflict is shown.

**Keeping SOPs right**

- **Check against this cluster** finds renamed workloads (with what serves them
  now), flags removed in the cluster's OpenShift version, and overdue reviews.
- A verified fix that no SOP covered becomes a **draft SOP** (names turned into
  `{placeholders}`) for its owner to approve, reject or download.

No outside RAG service is used. Git tokens stay in the cluster secret
(`GITHUB_TOKEN` / `GITLAB_TOKEN`); nothing in Knowledge sources stores a credential.

API: `GET /api/sop-library`, `POST /api/sop-library/upload {name, contentBase64}`,
`GET|POST /api/sop-library/sources`, `POST /api/sop-library/sources/:id/sync`,
`GET /api/sop-library/doc/:id`, `POST …/doc/:id/check`, `POST …/doc/:id/decide {approve}`,
`GET|POST /api/intelligence/incident-sessions/:id/sop-plan`.
