---
id: SOP-POD-004
title: Pod running but not ready (readiness / liveness probes)
owner: team-platform
applies_to: [podNotReady]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-001, SOP-SVC-001, SOP-NET-001]
---

# Pod running but not ready (readiness / liveness probes)

## 1. Symptoms
- Alert / signal: pod `Running` but `READY 0/1`; `Readiness probe failed` or `Liveness probe failed` events; restarts with exit 143.
- What users notice: 503 errors or fewer pods serving traffic.

## 2. Confirm
1. **Check:** the probe failure in the events
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** `Readiness probe failed` / `Liveness probe failed` with the HTTP status or timeout.
   **Why:** shows whether the probe gets an error, or no answer in time.

2. **Check:** the probe definition
   **Command:** `oc get deployment {workload} -n {namespace} -o jsonpath='{.spec.template.spec.containers[*].readinessProbe}'`
   **Expect:** the path, port, `initialDelaySeconds`, `timeoutSeconds` and `failureThreshold`.
   **Why:** a probe on the wrong port or path, or with too little time to start, fails on a healthy app.

3. **Check:** whether the application answers on that path inside the pod
   **Command:** `oc exec {pod} -n {namespace} -c {container} -- curl -s -o /dev/null -w '%{http_code}' http://localhost:<port><path>`
   **Expect:** `200`. Anything else means the application itself is not healthy (often a dependency is down).
   **Why:** separates a wrong probe from a real application problem.

## 3. Fix
1. **Step:** give a slow-starting application more time
   **Command:** `oc set probe deployment/{workload} -n {namespace} --readiness --initial-delay-seconds=30 --timeout-seconds=5`
   **Expect:** a new rollout; pods become ready after start-up.
   **Verify:** `oc get pod -n {namespace} -l app={workload}` shows `1/1` ready.
   **Why:** the probe should test health, not start-up speed.

2. **Step:** fix a dependency the readiness check waits on (database, cache, API)
   **Command:** `oc logs {pod} -n {namespace} -c {container} --tail=100`
   **Expect:** the dependency error; follow the architecture document and the dependency's SOP.
   **Why:** a pod that cannot reach its database is correctly not ready.

## 4. Rollback
1. Undo step 1: `oc rollout undo deployment/{workload} -n {namespace}` (or revert the Git commit).

## 5. When not to do this
- **Do not remove probes** to make pods "ready": traffic would go to pods that cannot serve it.
- **Managed by Argo CD:** change probe settings in Git.
- **Liveness probe kills a busy app:** raise `timeoutSeconds` and `failureThreshold` rather than disabling it.

## 6. Escalate to
- Team / on-call: the application owner, then team-platform-oncall.
- When: the application does not answer its own health endpoint after dependencies are healthy.
