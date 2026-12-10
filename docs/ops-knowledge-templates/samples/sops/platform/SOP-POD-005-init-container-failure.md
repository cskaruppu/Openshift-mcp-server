---
id: SOP-POD-005
title: Init container failing — Init:CrashLoopBackOff or Init:Error
owner: team-platform
applies_to: [initFailure]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-POD-001, SOP-CFG-001, SOP-SVC-001, SOP-NET-001]
---

# Init container failing — Init:CrashLoopBackOff or Init:Error

## 1. Symptoms
- Pod status `Init:CrashLoopBackOff`, `Init:Error` or `Init:0/1` for a long time; the application container never starts.
- Common init containers: database migrations, "wait for database / service" loops, config or certificate download, file permission setup.
- Init containers run one after another and must all succeed before the application starts, so one failing init container blocks the whole pod.

## 2. Confirm
1. **Check:** which init container fails and how
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{range .status.initContainerStatuses[*]}{.name} {.state} {.restartCount}{"\n"}{end}'`
   **Expect:** the first init container that is not `terminated` with exit code 0.
   **Why:** later init containers have not run yet; only the first failing one matters.

2. **Check:** the init container's own error
   **Command:** `oc logs {pod} -n {namespace} -c {container} --previous`
   **Expect:** the reason: a dependency not reachable, a failed migration, a missing setting.
   **Why:** the init container's logs, not the application's, hold the cause.

3. **Check:** a dependency it waits for is up
   **Command:** `oc get endpoints -n {namespace}`
   **Expect:** the service it waits for (database, config service) has ready endpoints.
   **Why:** "wait for X" init containers loop until X answers; if X is down, fix X (SOP-SVC-001 / SOP-NET-001).

4. **Check:** whether a new revision brought the change
   **Command:** `oc rollout history deployment/{workload} -n {namespace}`
   **Expect:** the latest revision and when it was created.
   **Why:** a failing migration or a changed init command usually arrives with a release.

## 3. Fix
1. **Step:** roll back a release whose init step fails
   **Command:** `oc rollout undo deployment/{workload} -n {namespace}`
   **Expect:** a rollout to the previous revision.
   **Verify:** `oc rollout status deployment/{workload} -n {namespace} --timeout=5m` succeeds.
   **Why:** the previous revision's init steps worked; this restores service while the release is fixed.

2. **Step:** fix the dependency the init container waits for
   **Command:** `oc get pods -n {namespace} -o wide`
   **Expect:** the dependency's pods back to `Running` and ready (fix them with their own SOP).
   **Verify:** the init container completes on its next retry and the application starts.
   **Why:** the init container is behaving correctly — it is waiting for something that is down.

3. **Step:** fix a wrong init command or missing setting in Git
   **Command:** `oc get deployment/{workload} -n {namespace} -o jsonpath='{.spec.template.spec.initContainers[*].command}'`
   **Expect:** the command or setting to correct; change it in Git and let Argo CD roll it out.
   **Why:** the init container fails the same way on every retry until its definition is fixed.

## 4. Rollback
1. Undo step 1: `oc rollout undo deployment/{workload} -n {namespace} --to-revision=<revision before the undo>` (or revert the Git commit).

## 5. When not to do this
- **Database migrations:** do not rerun or skip a half-applied migration by hand; the application owner decides (the schema may need a repair first).
- **Do not remove the init container to make the pod start** — the application would start without what it needs (schema, certificates, permissions).
- **Managed by Argo CD:** roll back by reverting the Git commit.

## 6. Escalate to
- Team / on-call: the application owner (migrations, commands), the owner of the dependency it waits for.
- When: a migration failed part-way, or the dependency is healthy and the init container still fails.
