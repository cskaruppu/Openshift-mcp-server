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
