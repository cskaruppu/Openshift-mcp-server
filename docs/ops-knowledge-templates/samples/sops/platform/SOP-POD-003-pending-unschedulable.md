---
id: SOP-POD-003
title: Pod stuck in Pending (cannot be scheduled)
owner: team-platform
applies_to: [podPending]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-NS-001, SOP-STO-001, SOP-CLU-002]
---

# Pod stuck in Pending (cannot be scheduled)

## 1. Symptoms
- Alert / signal: pod `Pending` for more than a few minutes; `FailedScheduling` events.
- What users notice: lower capacity, slower responses; new deployments do not complete.

## 2. Confirm
1. **Check:** the scheduler's reason
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** a `FailedScheduling` event such as `Insufficient memory`, `Insufficient cpu`, `node(s) had untolerated taint`, `didn't match Pod's node affinity/selector`, or `unbound immediate PersistentVolumeClaims`.
   **Why:** the message names the constraint that no node satisfies.

2. **Check:** how much room the nodes have
   **Command:** `oc adm top nodes`
   **Expect:** CPU and memory use per node.
   **Why:** shows whether the cluster is full or the pod asks for more than any one node can give.

3. **Check:** the pod's requests, node selector and tolerations
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.spec.containers[*].resources.requests} {.spec.nodeSelector} {.spec.tolerations}'`
   **Expect:** requests that fit a node, and a selector that matches existing node labels.
   **Why:** a request larger than any node, or a selector for a label no node has, can never be scheduled.

## 3. Fix
1. **Step:** lower requests that are larger than the workload uses
   **Command:** `oc set resources deployment/{workload} -n {namespace} -c {container} --requests=cpu=<cpu>,memory=<memory>`
   **Expect:** a new rollout with smaller requests; pods schedule.
   **Verify:** `oc get pod -n {namespace} -l app={workload}` shows `Running`.
   **Why:** requests reserve capacity; asking for more than needed blocks scheduling.

2. **Step:** add capacity when the cluster is genuinely full
   **Command:** `oc scale machineset <machineset> -n openshift-machine-api --replicas=<n>`
   **Expect:** a new worker node joins within 10–20 minutes.
   **Verify:** `oc get nodes` shows the new node `Ready`; the pod is scheduled.
   **Why:** when every node is full, only more nodes (or fewer requests) help.

3. **Step:** fix a wrong node selector or missing toleration
   **Command:** `oc get nodes --show-labels`
   **Expect:** the label the pod selects; correct the selector or toleration in Git (or the Deployment).
   **Why:** the pod waits forever for a node label that does not exist.

## 4. Rollback
1. Undo step 1: `oc rollout undo deployment/{workload} -n {namespace}` (or revert the Git commit).
2. Undo step 2: `oc scale machineset <machineset> -n openshift-machine-api --replicas=<previous>`.

## 5. When not to do this
- **PVC unbound:** follow SOP-STO-001.
- **Quota exceeded:** follow SOP-NS-001.
- **Nodes NotReady or under pressure:** follow SOP-CLU-001 / SOP-CLU-002 first.
- **Managed by Argo CD:** change requests and selectors in Git.

## 6. Escalate to
- Team / on-call: team-platform-oncall (capacity, machine sets), the application owner (requests, selectors).
- When: no capacity can be added, or the pod is still Pending 30 minutes after the fix.
