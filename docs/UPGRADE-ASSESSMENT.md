# Upgrade impact assessment (AI Chat)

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
