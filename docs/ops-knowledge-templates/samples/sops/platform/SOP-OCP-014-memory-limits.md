---
id: SOP-OCP-014
title: Pod killed for running out of memory (OOMKilled)
owner: team-platform
applies_to: [oomKilled, KubePodCrashLooping]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: check
last_reviewed: 2026-12-10
review_every: 6 months
related: [KB0012881]
---

# Pod killed for running out of memory (OOMKilled)

## 1. Symptoms
- Alert / signal: container terminated with reason `OOMKilled` (exit code 137), often followed by `CrashLoopBackOff`.
- What users notice: the application restarts, requests fail for a minute or two each time.

## 2. Confirm
1. **Check:** `oc get pod -n {namespace} -l app={workload} -o jsonpath='{range .items[*]}{.metadata.name} {.status.containerStatuses[*].lastState.terminated.reason} {.status.containerStatuses[*].lastState.terminated.exitCode}{"\n"}{end}'`
   **Expect:** `OOMKilled 137` on the restarted pods.
   **Why:** exit 137 without `OOMKilled` can be a liveness-probe kill; raising memory would not help.

2. **Check:** the container's memory over the last 7 days in Prometheus:
   `max_over_time(max(container_memory_working_set_bytes{namespace="{namespace}",pod=~"{workload}-.*",container="{container}"})[7d:5m])`
   **Expect:** peak at or near the current limit.
   **Why:** sizing must come from measured use, not a guess.

3. **Check:** is the workload managed by Argo CD? `oc get {kind} {workload} -n {namespace} -o jsonpath='{.metadata.labels.argocd\.argoproj\.io/instance}'`
   **Expect:** empty (not managed) or an application name (managed — see section 5).
   **Why:** a change made only on the cluster is undone at the next sync.

4. **Check:** did the kills line up with a traffic spike?
   **Command:** `oc get hpa -n {namespace}`
   **Expect:** whether an autoscaler exists for {workload}; then compare in Prometheus the request rate (for example `sum(rate(haproxy_backend_http_responses_total{exported_namespace="{namespace}"}[5m]))`) and `kube_deployment_status_replicas{namespace="{namespace}",deployment="{workload}"}` over the kill window with the memory per pod.
   **Why:** when memory per pod rises with traffic and falls after, more replicas — not a bigger limit — is the right fix (see section 5).

## 3. Fix
1. **Step:** work out the new limit
   **Command:** none — calculate from step 2 of Confirm.
   **Expect:** new limit = the larger of (7-day peak + 25 %) and (current limit + 20 %, at least +100 Mi). If memory grows steadily, add 7 days of that growth.
   **Verify:** the new limit fits the largest node (≤ 80 % of its allocatable memory), the namespace LimitRange and the ResourceQuota.
   **Why:** set the limit to peak usage plus headroom; never double blindly.

2. **Step:** set the request from normal use
   **Command:** none — p95 of the same 7 days + 10 %.
   **Expect:** request ≤ new limit.
   **Why:** the scheduler must place the pod on a node that really has the memory.

3. **Step:** apply the change
   **Command (not managed by Argo CD):** `oc set resources {kind}/{workload} -n {namespace} -c {container} --limits=memory={limit}Mi --requests=memory={request}Mi`
   **Command (managed by Argo CD):** change `resources.limits.memory` and `resources.requests.memory` in the Git repository and let Argo CD sync.
   **Expect:** a new rollout starts.
   **Verify:** `oc rollout status {kind}/{workload} -n {namespace} --timeout=5m` succeeds.
   **Why:** workloads managed by Argo CD must be changed in Git (KB0012881).

4. **Step:** watch it
   **Command:** `oc get pod -n {namespace} -l app={workload} -w`
   **Expect:** all pods ready, no new restarts for 10 minutes.
   **Verify:** memory stays below 85 % of the new limit.
   **Why:** confirms the limit holds under real load.

## 4. Rollback
1. Undo step 3: `oc set resources {kind}/{workload} -n {namespace} -c {container} --limits=memory={old_limit}Mi --requests=memory={old_request}Mi`, or revert the Git commit.

## 5. When not to do this
- **Kills follow a traffic spike and memory per pod scales with load:** scale out instead of (or as well as) raising the limit. Immediate: `oc scale deployment/{workload} -n {namespace} --replicas=<n>`. Lasting: add a HorizontalPodAutoscaler in Git (`autoscaling/v2`, target CPU or memory utilisation, `minReplicas` at least 2) together with a PodDisruptionBudget, and make sure the namespace quota allows the maximum replicas.
- **Managed by Argo CD:** change Git, not the cluster, or the next sync resets the limit.
- **Memory keeps growing without levelling off** (a leak): raise the limit only as a stop-gap and open a problem record for the application team.
- **The new limit does not fit the largest node or the quota:** do not apply; escalate for capacity.
- **Platform namespaces** (`openshift-*`, `kube-*`): follow the Red Hat documentation, not this SOP.

## 6. Escalate to
- Team / on-call: team-platform-oncall, then the application owner from the service card.
- When: the fix does not verify within 15 minutes, or the pod is killed again within 24 hours.
