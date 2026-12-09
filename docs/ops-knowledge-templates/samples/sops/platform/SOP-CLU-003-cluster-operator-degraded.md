---
id: SOP-CLU-003
title: Cluster operator Degraded or not Available
owner: team-platform
applies_to: [operatorDegraded, ClusterOperatorDegraded, ClusterOperatorDown]
scope:
  clusters: ["*"]
  namespaces: ["*"]
  openshift: ">=4.14"
risk: high
reversible: true
gitops: not-used
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-CLU-001, SOP-CLU-004, ARCH-PLAT-001]
---

# Cluster operator Degraded or not Available

## 1. Symptoms
- Alert / signal: `ClusterOperatorDegraded` or `ClusterOperatorDown`; `oc get co` shows `DEGRADED=True` or `AVAILABLE=False`.
- What users notice: depends on the operator — ingress (routes fail), dns (name lookups fail), image-registry (builds fail), monitoring (no alerts), authentication (logins fail).

## 2. Confirm
1. **Check:** which operators are affected
   **Command:** `oc get clusteroperators`
   **Expect:** the operator with `AVAILABLE=False`, `PROGRESSING=True` for a long time, or `DEGRADED=True`.
   **Why:** several degraded operators at once usually share one cause (nodes, network, certificates).

2. **Check:** the operator's own message
   **Command:** `oc describe co {operator}`
   **Expect:** the condition message naming the failing component or resource.
   **Why:** the operator states what it cannot reconcile.

3. **Check:** whether an upgrade is in progress
   **Command:** `oc get clusterversion`
   **Expect:** `Progressing=False`, or the target version if an upgrade is running.
   **Why:** operators are briefly degraded during upgrades by design.

4. **Check:** the operator's pods
   **Command:** `oc get pods -n openshift-{operator}`
   **Expect:** pods `Running`; crashing pods point to the cause (check their logs).
   **Why:** most operators run their components in a namespace named after them.

## 3. Fix
1. **Step:** fix the dependency the operator reports (nodes, certificates, storage)
   **Command:** `oc get nodes`
   **Expect:** all nodes `Ready`; otherwise follow SOP-CLU-001 first.
   **Why:** operators degrade when their pods cannot be scheduled.

2. **Step:** restart the operator's failing component
   **Command:** `oc delete pod <pod> -n openshift-{operator}`
   **Expect:** the pod is recreated by its Deployment or DaemonSet.
   **Verify:** `oc get co {operator}` shows `AVAILABLE=True`, `DEGRADED=False` within 10 minutes.
   **Why:** clears a stuck component; the operator re-creates it in the correct state.

3. **Step:** collect diagnostics for Red Hat support (if not recovered)
   **Command:** `oc adm must-gather`
   **Expect:** a local directory with cluster diagnostics to attach to the support case.
   **Why:** support needs the operator's full state to find the cause.

## 4. Rollback
1. Step 2 is self-healing: the operator recreates the pod. Nothing to undo.

## 5. When not to do this
- **During an upgrade:** wait for it to finish unless the operator is stuck for more than 1 hour.
- **Never edit or delete operator-managed resources by hand** (they are reverted, or the operator breaks further).
- **etcd, kube-apiserver, machine-config:** do not restart anything — escalate at once.

## 6. Escalate to
- Team / on-call: team-platform-oncall; open a Red Hat support case with the must-gather.
- When: authentication, ingress, dns, etcd or kube-apiserver is not Available (SEV-1).
