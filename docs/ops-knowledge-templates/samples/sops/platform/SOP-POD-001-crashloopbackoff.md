---
id: SOP-POD-001
title: Pod in CrashLoopBackOff
owner: team-platform
applies_to: [crashLoop, KubePodCrashLooping]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-OCP-014, SOP-CFG-001, SOP-POD-004, SOP-DEP-001]
---

# Pod in CrashLoopBackOff

## 1. Symptoms
- Alert / signal: `KubePodCrashLooping`, pod status `CrashLoopBackOff`, restart count climbing.
- What users notice: requests to the application fail or time out while the container restarts.

## 2. Confirm
1. **Check:** pod status and restarts
   **Command:** `oc get pod -n {namespace} -l app={workload} -o wide`
   **Expect:** STATUS `CrashLoopBackOff`, RESTARTS increasing.
   **Why:** confirms the container starts and then exits, rather than never starting.

2. **Check:** why the last container exited
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.status.containerStatuses[*].lastState.terminated}'`
   **Expect:** `exitCode` and `reason`. Exit 137 with `OOMKilled` → follow SOP-OCP-014. Exit 143 → killed by a liveness probe (SOP-POD-004). Exit 1 or other → application error.
   **Why:** the exit code decides which fix applies.

3. **Check:** the logs of the crashed container
   **Command:** `oc logs {pod} -n {namespace} -c {container} --previous`
   **Expect:** the error the application printed before it exited (missing config, connection refused, stack trace).
   **Why:** the previous container's logs show the cause; the current one has just restarted.

4. **Check:** whether a rollout happened just before
   **Command:** `oc rollout history deployment/{workload} -n {namespace}`
   **Expect:** the latest revision and when it was created.
   **Why:** a crash that started right after a new revision is a bad release, not a stuck pod.

## 3. Fix
1. **Step:** roll back a bad release
   **Command:** `oc rollout undo deployment/{workload} -n {namespace}`
   **Expect:** a new rollout to the previous revision starts.
   **Verify:** `oc rollout status deployment/{workload} -n {namespace} --timeout=5m` succeeds.
   **Why:** returning to the last working version is the fastest reversible fix for a bad release.

2. **Step:** fix missing configuration (when the logs show a missing setting, ConfigMap or Secret)
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** the missing ConfigMap / Secret / key named in the events; correct it as in SOP-CFG-001.
   **Why:** restarting does not help while the configuration is wrong.

3. **Step:** restart a workload stuck on a transient dependency failure
   **Command:** `oc rollout restart deployment/{workload} -n {namespace}`
   **Expect:** pods are replaced one at a time.
   **Verify:** pods `Running`, ready, and restarts no longer increasing for 10 minutes.
   **Why:** a restart clears state only when the cause (a dependency that is now back) has gone.

## 4. Rollback
1. Undo step 1: `oc rollout undo deployment/{workload} -n {namespace} --to-revision=<previous>` (or revert the Git commit).

## 5. When not to do this
- **Exit 137 / OOMKilled:** follow SOP-OCP-014 (memory limits) instead of restarting.
- **Managed by Argo CD:** roll back by reverting the Git commit, or the next sync re-applies the bad version.
- **More than 20 restarts and no change since:** restarting again will not help; find the cause in the logs.

## 6. Escalate to
- Team / on-call: the application owner from the service card, then team-platform-oncall.
- When: the cause is in the application code, or the pod still restarts 15 minutes after the fix.
