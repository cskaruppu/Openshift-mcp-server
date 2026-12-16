# Cluster upgrade (AI Chat) — one flow, one record

There is **one** upgrade flow. `precheck upgrade to 4.19.30`, `upgrade cluster01 to 4.19.30` and
`automate upgrade to 4.19.30` all open the same numbered record (`UPG-<year>-<nnnn>`); "upgrade to X"
continues the current record for X instead of starting again (`UPGRADE_REUSE_HOURS`, default 6).
The earlier session flow (separate pre-assessment, its own change request) is retired; set
`UPGRADE_LEGACY_FLOW=true` only to bring it back. Old sessions stay readable.

| Stage | What happens |
|---|---|
| 1 Readiness | The 22 health checks and the VM / application / operator impact run **once**; certificates are traced one by one |
| 2 Fix blockers | One list. Every item has a recommendation and a fix: **Fix now** (dry run, then apply), **for the window** (temporary, undone after), **Procure / renew** (certificates), **guided steps**, or **Accept** (planned impact; a blocker only by an administrator with a reason) |
| 3 Change | **One** ServiceNow change: impact, fixes applied, any risk accepted, report attached |
| 4 Window | Re-checked 24 h before the window; decisions carry over; a fix that did not hold comes back open |
| 5 Upgrade | Needs an approved change. Channel switched for a minor upgrade; VM stops planned for the window run; the cluster's state is recorded; the cluster version is set |
| 6 Monitor | Operators, node pools, and **node drains stuck on a PodDisruptionBudget** — named, with a one-click scale for the window. Followed every 3 min server-side |
| 7 Validate | Operators, applications, VMs, nodes and Routes compared with before; temporary changes undone; results and report added to the change |

## Blockers and the fix offered

| Finding | Severity | Fix |
|---|---|---|
| Node certificate requests pending (node bootstrapper / nodes) | blocker | Approve (requester checked first); others are listed, never auto-approved |
| Cluster operator degraded / unavailable | blocker | Restart its operator deployments, or guided steps from its message |
| Node pool paused | drain | Unpause |
| Node pool degraded | blocker | Guided (find the failed node) |
| Operator not supported on the target | blocker | Guided (channel + InstallPlan) |
| Platform-aligned operator to update first | blocker | Approve its pending InstallPlan, else guided |
| PDB allows 0 disruptions | drain | Scale its Deployment +1 for the window, restored after |
| StatefulSet quorum on one node | drain | Guided (anti-affinity) |
| VM must live-migrate but cannot | drain | Stop it at the upgrade start, start it after the check — or fix the cause |
| Stuck VM migration | drain | Cancel it |
| Certificate expiring before the window, not renewed by anyone | blocker | Renew / procure (below) |
| Other failed / warning health checks | blocker / warning | Guided, with the check's own recommendation |

## Recommendations for running VMs and applications

| What the analysis finds | Recommendation |
|---|---|
| VM live-migrates (RWX disks, LiveMigrate) | Nothing to do — no downtime |
| VM can migrate but its eviction strategy is None / External | Set `evictionStrategy: LiveMigrate` (applies from its next start); for this window plan one restart |
| VM cannot migrate (RWO disk, GPU / host device, SR-IOV) and its strategy allows a restart | Plan a short restart in the window with the VM owner; long term move disks to RWX |
| VM cannot migrate but its strategy says LiveMigrate | It would **stall the drain**: stop it at the start of the window (planned downtime), or fix the cause first |
| Not enough free memory on the other workers for live migration | Free capacity (stop non-critical VMs, add a worker) before the window |
| Deployment with 1 replica | Scale to 2 for the window (no outage), restored to 1 afterwards |
| StatefulSet with 1 member (usually a database) | Never scaled automatically: plan the short outage with its owner |
| PodDisruptionBudget with no slack | One more replica for the window, or relax the budget and restore it |
| StatefulSet members crowded on one node | Spread them first (anti-affinity) or the quorum is lost when that node drains |
| Local / hostPath storage | It stops until its node is back: plan the gap |
| Callers (knowledge graph) | Shown on each app so the owners of the callers can be told |

## Certificates

See [CERTIFICATES.md](CERTIFICATES.md): every certificate is traced (where it is used, issuer, who
manages it). Certificates OpenShift rotates itself are not blockers. A hand-uploaded certificate gets a
**Procure / renew** action through one of several providers.

## Impact assessment details

`precheck upgrade to 4.17.12` in AI Chat runs the 22-point platform preflight **and** an impact
assessment of what the upgrade does to the VMs and applications on the cluster while workers drain
and reboot. The result is a numbered, saved report (`UPG-<year>-<nnnn>`).

## What it checks (read-only, computed — no AI in the numbers)

| Area | Checks |
|---|---|
| VMs (OpenShift Virtualization) | Every running VMI: eviction strategy + KubeVirt `LiveMigratable` condition → **live-migrates**, **restarts** (with the reason: RWO disk, GPU / host device, SR-IOV, hot-plug, vTPM, eviction strategy None) or **blocks the drain** (LiveMigrate on a VM that cannot migrate). Room to move (N−1 free memory), stuck / failed migrations, migration limits, Virtualization operator version and `Upgradeable` condition |
| Applications | Single replica (short outage), PodDisruptionBudget with no slack (**stalls the upgrade**), local / hostPath storage (stops until the node is back), StatefulSet quorum on one node. Callers from the knowledge graph ("who is affected"). System namespaces skipped |
| Operators | Preflight OLM compatibility (max OpenShift version → **blocker**), platform-aligned operators to **update first** (Virtualization, ODF, Local Storage, MTV) and the order |
| Window | Estimate: control plane + workers × per-node time + contingency (`UPGRADE_EST_CONTROL_PLANE_MIN`, `UPGRADE_EST_PER_WORKER_MIN`, `UPGRADE_EST_CONTINGENCY_MIN`) |

Verdict: **blocked** (operator not supported / preflight fail) → **fix first** (drain blockers) →
**ready, with impact** → **ready**.

## In AI Chat
- **Card** in the conversation: verdict, score, tiles, do-first, window; Open full report · Raise change with impact · Re-run · Download PDF.
- **Side panel** with Summary · VMs · Apps · Operators · Change. While it is open, follow-ups such as
  "why will db-vm-01 restart?" are answered from the saved report.
- **Upgrade assessments** list in the chat sidebar.

## Persistent
Stored in Postgres table `upgrade_assessments` (memory fallback). The card, the sidebar entry and the
change status survive restarts and new logins for as long as CAB takes. The card refreshes the change
status every minute while it awaits approval; the server re-reads ServiceNow every 30 minutes.

## Change request
`Raise change with impact` creates a ServiceNow change with the impact written into the description,
implementation / backout / test plans, and attaches the HTML report and the VM and application CSVs.
Without ServiceNow it is saved locally (`LOCAL-UPG-…`).

### Raising a change although the pre-check failed (risk acceptance)
A **blocked** assessment can still go to the change board: **Raise change anyway…** lists the
blockers and asks for a reason (at least 15 characters) and an explicit acknowledgement. The change
is raised as **high risk**, its title starts with `[RISK ACCEPTED]`, and the description lists who
accepted, when, why and the blockers. The same is kept on the assessment (Change tab) and written to
the audit trail as a warning. Accepting the risk needs the role in `UPGRADE_RISK_ACCEPT_ROLE`
(default `manage` = administrators; set `write` to let operators accept it).

After the change is approved, `proceed with upgrade` runs as usual; the upgrade step only re-checks
that the version is a valid upgrade path. OpenShift itself still refuses a **minor** upgrade while an
operator reports `Upgradeable=False`; that needs the vendor fix or an explicit force, which is a
separate decision.

## Automatic re-runs (posted into the same chat)
- **Before the window**: when the change is approved or pending and its planned start is within
  `UPGRADE_RERUN_BEFORE_HOURS` (default 24). Compared with the assessment the change was raised from:
  new risks and fixed items are listed.
- **New patch**: when a newer z-stream of the same minor appears and no change is open.
The new run supersedes the old one and keeps the change. Poll interval: `UPGRADE_ASSESSMENT_POLL_MS` (30 min).

## API
`GET/POST /api/upgrade/assessments` · `GET /api/upgrade/assessments/:id` · `POST …/:id/rerun` ·
`POST …/:id/change` · `GET …/:id/report.html | vms.csv | apps.csv` (all take `?cluster=`).

## Star, lock and remove
- **Star** (per user): your starred assessments are listed first in your own sidebar.
- **Lock**: protects an assessment from removal (optional reason). Raising a change locks it
  automatically (it is the change board's evidence). The person who locked it or an administrator
  can unlock; while its change is open, only an administrator can.
- **Remove** (operators): removes an unlocked assessment; locked ones must be unlocked first.
  Lock, unlock and remove are written to the audit trail.
