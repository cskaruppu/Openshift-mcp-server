---
id: SOP-JOB-001
title: Job or CronJob failed — BackoffLimitExceeded or DeadlineExceeded
owner: team-platform
applies_to: [jobFailed, KubeJobFailed, BackoffLimitExceeded, DeadlineExceeded]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-POD-001, SOP-OCP-014, SOP-CFG-001]
---

# Job or CronJob failed — BackoffLimitExceeded or DeadlineExceeded

## 1. Symptoms
- Alert `KubeJobFailed`; Job condition `Failed` with reason `BackoffLimitExceeded` (its pods failed too many times) or `DeadlineExceeded` (it ran longer than `activeDeadlineSeconds`).
- For a CronJob: the scheduled run (report, backup, cleanup, sync) did not complete; downstream data may be missing or stale.

## 2. Confirm
1. **Check:** which runs failed and why
   **Command:** `oc get jobs -n {namespace} --sort-by=.metadata.creationTimestamp`
   **Expect:** the latest run of {workload} with COMPLETIONS `0/1` and its age.
   **Why:** for a CronJob only the latest run matters; an older failure followed by a success is history.

2. **Check:** the failure reason and limits
   **Command:** `oc describe job <job-name> -n {namespace}`
   **Expect:** `BackoffLimitExceeded` or `DeadlineExceeded`, the `backoffLimit` and `activeDeadlineSeconds`.
   **Why:** the reason decides the fix: failing pods vs. a run that takes too long.

3. **Check:** the job pods' error
   **Command:** `oc logs -n {namespace} -l job-name=<job-name> --tail=100`
   **Expect:** the application error, or nothing if the pod was killed (check for `OOMKilled` → SOP-OCP-014).
   **Why:** the job failed because its pods failed; their logs hold the cause.

4. **Check:** the CronJob's schedule settings
   **Command:** `oc get cronjob {workload} -n {namespace} -o jsonpath='{.spec.schedule} {.spec.concurrencyPolicy} {.spec.startingDeadlineSeconds} {.spec.suspend}'`
   **Expect:** the schedule, `Forbid` / `Replace` / `Allow`, the start deadline and whether it is suspended.
   **Why:** overlapping runs (`Allow`) or a too-short start deadline cause missed or competing runs.

## 3. Fix
1. **Step:** fix the cause in Git (code, config, memory, deadline) — see the log in step 3
   **Command:** `oc get cronjob {workload} -n {namespace} -o jsonpath='{.spec.jobTemplate.spec.template.spec.containers[*].resources}'`
   **Expect:** the resources and settings to correct (for example more memory after an OOM, a longer `activeDeadlineSeconds` for a run that has grown).
   **Why:** rerunning without fixing the cause fails the same way.

2. **Step:** run it once now, after confirming a rerun is safe (the job must be idempotent)
   **Command:** `oc create job {workload}-manual-$(date +%s) -n {namespace} --from=cronjob/{workload}`
   **Expect:** a new Job starts from the CronJob's template.
   **Verify:** `oc get jobs -n {namespace}` shows it `1/1` complete.
   **Why:** restores today's output without waiting for the next schedule.

3. **Step:** stop a CronJob that keeps failing and causing harm (for example partial writes)
   **Command:** `oc patch cronjob {workload} -n {namespace} -p '{"spec":{"suspend":true}}'`
   **Expect:** no new runs are scheduled; running ones are not stopped.
   **Verify:** `oc get cronjob {workload} -n {namespace}` shows `SUSPEND True`.
   **Why:** prevents repeated failing runs while the cause is fixed.

## 4. Rollback
1. Undo step 3: `oc patch cronjob {workload} -n {namespace} -p '{"spec":{"suspend":false}}'` (and revert the Git commit for step 1 if needed).

## 5. When not to do this
- **Not idempotent (payments, emails, imports that append):** do not rerun until the owner confirms what the failed run already did — a rerun can duplicate work.
- **Do not raise `backoffLimit` to hide failures** — it only retries the same error more times.
- **Managed by Argo CD:** suspend and settings changes made on the cluster are reverted at the next sync; change Git (Argo CD's own `suspend` is acceptable for an emergency stop).
- Failed Jobs are kept for their logs until `ttlSecondsAfterFinished` or the CronJob's history limits remove them; read the logs before cleaning up.

## 6. Escalate to
- Team / on-call: the job's owner from its service card.
- When: the job writes business data (rerun decision), or it fails again after the fix.
