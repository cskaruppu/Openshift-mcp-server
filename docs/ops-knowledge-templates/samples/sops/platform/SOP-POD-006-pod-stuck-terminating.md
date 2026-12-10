---
id: SOP-POD-006
title: Pod stuck in Terminating
owner: team-platform
applies_to: [podTerminating]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: high
reversible: false
gitops: not-used
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-CLU-001, SOP-STO-002, SOP-NS-001]
---

# Pod stuck in Terminating

## 1. Symptoms
- Pod shows `Terminating` long after its grace period (default 30 seconds).
- A replacement pod cannot start (for example a StatefulSet waits for the old ordinal, or an `RWO` volume is still attached).
- Causes: the node is unreachable so the kubelet cannot confirm the stop; a finalizer that its controller has not removed; a volume that will not unmount; a process ignoring SIGTERM until the grace period ends.

## 2. Confirm
1. **Check:** when deletion was requested and the grace period
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.metadata.deletionTimestamp} {.metadata.deletionGracePeriodSeconds}'`
   **Expect:** a deletion time well past the grace period.
   **Why:** a pod inside its grace period is shutting down normally.

2. **Check:** the node it runs on
   **Command:** `oc get node {node}`
   **Expect:** `Ready` (then the cause is on the pod) or `NotReady` / unknown (the kubelet cannot report back).
   **Why:** on an unreachable node nothing can confirm the container stopped — the API waits, by design.

3. **Check:** finalizers on the pod
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.metadata.finalizers}'`
   **Expect:** empty, or the finalizers and which controller owns them.
   **Why:** a finalizer is a controller's promise to clean something up first; it must finish (or be fixed) before deletion.

4. **Check:** what the pod is waiting for
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** events such as `FailedKillPod`, unmount errors, or none.
   **Why:** separates a stuck volume (SOP-STO-002) from a stuck node or finalizer.

## 3. Fix
1. **Step:** node NotReady — fix or recover the node first
   **Command:** `oc describe node {node}`
   **Expect:** the node's conditions; follow SOP-CLU-001. When the kubelet returns, the pod finishes terminating by itself.
   **Verify:** the pod disappears and its replacement starts.
   **Why:** this is the only fix that is always safe.

2. **Step:** finalizer — fix the controller that owns it
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.metadata.ownerReferences}'`
   **Expect:** the owning controller or operator; check its logs and health and let it complete its cleanup.
   **Why:** removing a finalizer by hand skips that cleanup (for example releasing an external resource).

3. **Step:** the node is confirmed powered off or fenced (not just unreachable) and the workload must move
   **Command:** `oc delete pod {pod} -n {namespace} --grace-period=0 --force`
   **Expect:** the pod object is removed from the API; the controller creates a replacement.
   **Verify:** exactly one replica of the workload is running afterwards.
   **Why:** the API cannot know the node is gone; a person who has confirmed it can release the pod.

## 4. Rollback
1. Not reversible: a force-deleted pod cannot be restored; its controller creates a replacement. If two copies run after a wrong force delete, scale the workload down to stop the extra copy immediately: `oc scale {kind}/{workload} -n {namespace} --replicas=<n>`.

## 5. When not to do this
- **Never force-delete a pod whose node may still be running** — the old container keeps running unseen; for a StatefulSet (database, queue, cache) that means two writers on the same data (split brain).
- **Never strip finalizers blindly** (`oc patch … finalizers: []`) — only after the owning controller is understood and the change is approved.
- **Many pods stuck on one node:** treat it as a node incident (SOP-CLU-001), not pod by pod.
- **Namespace stuck Terminating:** follow SOP-NS-001.

## 6. Escalate to
- Team / on-call: team-platform-oncall; the application owner before force-deleting any StatefulSet pod.
- When: the node cannot be confirmed down, or a finalizer's controller cannot complete its cleanup.
