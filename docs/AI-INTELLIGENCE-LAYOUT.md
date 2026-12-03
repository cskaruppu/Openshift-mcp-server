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
