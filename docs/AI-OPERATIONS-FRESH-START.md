# AI Operations: one cluster at a time, Start fresh, automatic expiry

## Each cluster shows only its own data

AI Intelligence keeps incidents, approvals, fix history and figures on the hub. Every view now shows only the cluster you picked:

- **Alerts & AI insights, Predictions and the summary** come from that cluster's own agent. If its agent can't be reached, the page says so; it never shows the hub's list instead.
- **Approval inbox, incidents, register, statistics, change ledger, RCA accuracy, and auto-remediation decisions and figures** are filtered by cluster. The hub cluster ("local", or its agent `HUB_AGENT_CLUSTER`) no longer shows every cluster's records.
- **Fleet-wide by design, and labelled as such:** the Cross-cluster tab, automation rules, the knowledge base and playbooks, and the auto-remediation policy.
- **A fix to self-heal:** the hub's 60-second scan used to close incidents from *other* clusters as "self-healed" when the hub cluster didn't show them. It now only closes the scanned cluster's incidents.

## Start fresh (per cluster)

Open **AI Intelligence → Start fresh…**. Only admins can run it.

1. **Preview.** Shows what will be archived (incidents, fixes waiting for approval, open register records), the oldest records, and how many tickets came from a previous ServiceNow instance. A CSV of everything is available.
2. **Choose.**
   - The knowledge base, playbooks, auto-remediation policy, automation rules and Audit trail are always kept.
   - Optionally keep the fixes waiting for approval.
   - Either check each open incident on the cluster first (recommended), or archive without checking.
3. **Confirm.** The CSV downloads, then the cluster's incidents and register records are archived. This is recorded in Audit.

Afterwards:
- A banner shows when and by whom the reset was done, and the "Since … / Everything (archive)" switch.
- Figures count from the reset time.
- The next scan raises a new incident, with a ticket in the current ServiceNow, only for problems that still exist.
- **Undo** is available for 7 days.

API (`?cluster=<id>`, defaulting to the hub's own cluster):

| Method | Path | What |
|---|---|---|
| GET | `/api/intelligence/fresh-start` | preview |
| POST | `/api/intelligence/fresh-start` | run; body `{recheck, keepWaiting}` |
| POST | `/api/intelligence/fresh-start/undo` | undo the latest reset |
| GET | `/api/intelligence/fresh-start/archive.csv[?which=archived]` | CSV of the preview, or of what was archived |
| GET | `/api/intelligence/incident-sessions?archived=1` | archived incidents |

## Changing the ServiceNow instance

Each new ticket records the instance it was raised in. When you save a different instance in **Administration → Integrations → ServiceNow**, or the hub starts with a different one, every ticket from the previous instance is marked **previous instance** and is never updated, resolved or annotated again.

Tickets raised before this release don't record an instance. They are checked once: if the current instance doesn't have the ticket, it is marked as previous instance.

## Automatic expiry

This runs every 30 minutes on each process that holds incidents.

| What | Setting (default) |
|---|---|
| An incident waiting with no activity for this long is checked on its cluster. If the workload or namespace is gone, or its pods are healthy again, it is closed as cleared (no fix applied). If the problem is still there, it stays open. | `INCIDENT_STALE_HOURS` (24) |
| Closed incidents move to the archive after this long. | `INCIDENT_KEEP_CLOSED_DAYS` (7) |
| The archive is purged after this long. The Audit trail is never purged. | `INCIDENT_ARCHIVE_DAYS` (90) |
| Turn the whole job off. | `INCIDENT_EXPIRY=off` |

## Needs you (live problems only)

**AI Intelligence → Needs you** lists only incidents that are waiting for a decision **and** that the detector still sees in its current scan, i.e. happening now. Each card has three columns:

- **What's happening:** impact, pods not ready, restarts, tier and business.
- **Root cause:** one sentence, a confidence ring, evidence ids, causes ruled out, which model found it, and whether a second model agrees.
- **Fix:** the command, risk, whether it's reversible, and whether the dry run passed.

Actions: **Approve fix / Dry run / Reject / Evidence**, plus the reason it isn't automatic. Waiting incidents the detector no longer sees are counted and closed by the automatic expiry. A summary line shows how many cleared on their own or were fixed automatically in the last 24 h.

## Root cause engine (per cluster)

**AI Intelligence → Automation → Root cause engine.** The default is **Auto**.

| Engine | What it does |
|---|---|
| Auto | Private AI Factory first. Azure OpenAI when the private model is unavailable, fails, or its RCA scores below 80. The better-scoring answer is used. |
| Azure OpenAI | The deep deployment (`CHAT_DEEP_*`) when it is Azure, otherwise the Azure OpenAI configured in Settings. Before anything is sent, the evidence has secrets, tokens and IP addresses masked. |
| Private AI Factory | The models on your GPUs; nothing leaves the network. |

Options:
- PCI / restricted namespaces (`tcs.com/data-class`) always use Private AI Factory.
- **Second opinion:** when both engines answered and disagree, the card says so and the confidence drops by 10.
- SEV-1 can ask Azure OpenAI first.

Every engine gets the same numbered evidence and the same claim check. Each RCA records which engine was used. "Was this RCA right?" feeds an accuracy figure per engine (`GET /api/intelligence/rca-engine`).

## Incidents raised automatically, on every cluster

`INCIDENT_AUTO_ACT` is now **on by default**. A qualifying detection becomes an incident and a ServiceNow ticket without anyone clicking. Fixes still need approval unless the auto-remediation policy allows them.

The hub's incident loop now covers **every connected cluster**, not only the hub's own. It detects on each cluster, then raises and self-heals incidents on the hub, where the incidents and tickets are kept. Agents no longer raise incidents into their own store. The detector remembers episodes per cluster.

Set `INCIDENT_AUTO_ACT=false` to go back to raising incidents by hand.

## RCA before and after the fix

Every card has two RCA buttons:

| Button | What it shows | When |
|---|---|---|
| **RCA · before fix** | The root cause, evidence and proposed fix, as they stood before anything changed | Always |
| **Final RCA · after fix** | Adds the fix applied, verification, stability and the before/after pod state | Enabled once the fix is verified |

Endpoint: `GET /api/intelligence/incident-sessions/:id/rca?stage=before|after`.

## Incident insights

Open **Insights** on any card in Needs you, the approval inbox, Auto-fixed or Recurring problems. It shows:

- **What happened when:** changes, memory against the limit, kills, signals and AI Operations steps on one time axis, plus an AI sentence linking them (evidence ids cited).
- **Has this happened before?** Each occurrence on this cluster in the last 90 days, the fix used, how long it held, and a verdict (e.g. "restarts never held more than 7 days — a permanent fix is needed"), plus why it comes back (AI).
- **Permanent fix:** what to change so it stops coming back (AI, through the cluster's root cause engine).
- **What depends on it:** routes, services, app, business service and storage, from the knowledge graph.
- **What's next:** when memory reaches the limit again, or the usual gap between occurrences.
- **Ask about this incident:** answered from this incident's evidence only; facts not in the evidence are removed.

API: `GET /api/intelligence/incident-sessions/:id/insights`, `POST …/insights/refresh` (AI part), `POST …/ask {question}`.

## Recurring problems and Problem records

**Incidents → Recurring problems** lists problems that came back on this cluster, ranked by time lost: times, weekly trend, fixes tried, why it comes back, and the Problem record.

| Setting (default) | Effect |
|---|---|
| `PROBLEM_AUTO_AFTER` (3) | A ServiceNow **Problem** record is raised automatically after this many occurrences, once per problem. It says what was tried and suggests the permanent fix. |
| `PROBLEM_AUTO=off` | Problem records are raised by hand only. |
| `WEEKLY_REPORT_DAY` (1 = Monday), `WEEKLY_REPORT_HOUR` (8) | When the weekly report is sent through the notification channels (Teams / Slack / webhook). Channels filtered by event type need `report`. |
| `WEEKLY_REPORT=off` | Turns the weekly report off. It can still be downloaded from the page. |

## Investigation (step by step, before any fix)

Every waiting incident is investigated the way an experienced SRE would do it. The hub runs it automatically: two incidents per scan, again after 30 minutes. **Run again** in Insights reruns it on demand.

1. **Confirm the symptom.** For example, is it really an OOM kill, or a node eviction or probe kill?
2. **Check every layer** with real queries: container (limit vs measured use), workload (replicas ready), namespace (quota and LimitRange), node (requests vs allocatable, pressure), cluster (total headroom, largest free block).
3. **Check context:** what changed (including a limit that Git keeps setting back), the dependencies' health (from the knowledge graph), the same image on other clusters, history and APM.
4. **Give each step a status:** confirmed / problem / degraded / ruled out / has room / couldn't check, citing the evidence.
5. **Compare the options.** Each is checked against quota, LimitRange, node and cluster. A fix that would not fit is never recommended; "Make room first" says which layer blocks it.
6. **Conclude.** The root cause engine writes the conclusion from the steps only, with an automatic plain conclusion if no model answers. "What would change this conclusion" is listed.

Checklists exist for: OOM kill, CrashLoop, pod pending / PVC pending, image pull, node not ready / pressure, volume filling, pod not ready (probes), replicas missing. Anything else gets a general checklist.

Actions: **Approve <recommended option>**, **Use <value> and approve** (a value proven on another cluster), or **Copy command** for manual steps. **Download investigation** gives Markdown.

API: `GET|POST /api/intelligence/incident-sessions/:id/investigation`, `GET …/investigation.md`.

## End to end: after the fix

What a person sees once an incident is fixed, and where it goes afterwards.

| Where | What it shows |
|---|---|
| **Needs you** | Waiting cards (Approve fix). Below them, a blue card for each incident being fixed, with the verification check count, for example "fixing · verifying 2 of 12". Below that, **✓ Resolved in the last 24 h**: who fixed it (a person, the auto-remediation policy, or "cleared on its own"), the time to fix, the ServiceNow ticket, and **Final RCA**, **Undo** and **Insights** buttons. |
| **Incidents → All incidents** | Every incident on this cluster, filtered by status (Open, Fixing, Resolved, Escalated, Archived), severity, date range and search, with ServiceNow state, time to fix and fixed by. Export CSV. |
| **Insights (top)** | The status timeline: Detected → Ticket raised → Root cause → Investigated → Approved → Fixing · verifying → Verified → Closed, with the time and the person for each step, how long the fix waited for approval and the time to fix. A fix that did not hold ends at **Escalated**. |
| **Teams / Slack** | A **✓ Resolved** message for every incident that is resolved (by approval, automatically, or on its own): cluster, ticket, the fix and who approved it, the verification, the time to fix and the Git PR, with Final RCA / Undo / Open incident buttons. It follows the incident's severity for the channel's minimum severity and is never rate-limited away. `NOTIFY_RESOLVED=off` turns it off (automatic fixes then send the older "Fixed automatically" message). |

How long things stay:

- **Needs you → Resolved**: 24 hours after the fix.
- **All incidents**: closed incidents stay 7 days (`INCIDENT_KEEP_CLOSED_DAYS`), then move to **Archived**, kept 90 days (`INCIDENT_ARCHIVE_DAYS`).
- **Audit trail and ServiceNow**: permanently.

API: `GET /api/intelligence/incidents?status=&severity=&days=&q=[&format=csv]`, `GET /api/intelligence/incidents/resolved?hours=24`, `GET /api/intelligence/incident-sessions/:id/lifecycle`.
