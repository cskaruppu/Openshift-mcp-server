---
id: SOP-STO-002
title: Pod stuck in ContainerCreating — volume cannot mount or attach
owner: team-platform
applies_to: [containerCreating, FailedMount, FailedAttachVolume]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: check
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-STO-001, SOP-CLU-001, SOP-CFG-001, SOP-POD-006]
---

# Pod stuck in ContainerCreating — volume cannot mount or attach

## 1. Symptoms
- Pod scheduled to a node but stays `ContainerCreating` for minutes.
- Events: `FailedMount`, `FailedAttachVolume`, `Multi-Attach error for volume … Volume is already exclusively attached to one node`, `MountVolume.SetUp failed`, `timed out waiting for the condition`.
- Often right after a pod moved to another node (a rollout, a drain or a node failure).

## 2. Confirm
1. **Check:** the mount error in the pod's events
   **Command:** `oc get events -n {namespace} --field-selector involvedObject.name={pod}`
   **Expect:** the `FailedMount` / `FailedAttachVolume` message naming the volume.
   **Why:** the message says which of the causes below applies.

2. **Check:** the claim is bound and its access mode
   **Command:** `oc get pvc {pvc} -n {namespace} -o wide`
   **Expect:** `Bound`, the volume name, and the access mode (`RWO` = one node at a time).
   **Why:** an `RWO` volume still attached to the old node cannot attach to the new one (Multi-Attach).

3. **Check:** where the volume is attached now
   **Command:** `oc get volumeattachment -o custom-columns=NAME:.metadata.name,PV:.spec.source.persistentVolumeName,NODE:.spec.nodeName,ATTACHED:.status.attached`
   **Expect:** the volume's attachment and the node holding it.
   **Why:** shows whether the old node still holds the volume.

4. **Check:** the storage driver is healthy
   **Command:** `oc get pods -n openshift-cluster-csi-drivers -o wide`
   **Expect:** all CSI controller and node pods `Running`, including on the pod's node.
   **Why:** a failed CSI node pod cannot mount anything on that node.

5. **Check:** non-PVC volumes (Secret / ConfigMap) exist
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** no `secret "…" not found` / `configmap "…" not found` in the mount errors.
   **Why:** a missing Secret or ConfigMap volume also blocks ContainerCreating — then follow SOP-CFG-001.

## 3. Fix
1. **Step:** let the old attachment release (Multi-Attach after a normal rollout or drain)
   **Command:** `oc get pods -n {namespace} -o wide --field-selector status.phase=Running`
   **Expect:** the old pod using the volume has terminated; the attachment releases within a few minutes.
   **Verify:** the new pod leaves ContainerCreating.
   **Why:** the volume detaches only after the old pod is gone from the old node.

2. **Step:** stop rollouts from overlapping on an `RWO` volume
   **Command:** `oc patch deployment/{workload} -n {namespace} -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'`
   **Expect:** future rollouts stop the old pod before starting the new one. Make the same change in Git.
   **Verify:** the next rollout does not hit Multi-Attach.
   **Why:** a RollingUpdate starts the new pod while the old one still holds an `RWO` volume.

3. **Step:** the old node is down and still holds the volume — confirm the node first (SOP-CLU-001), then remove its pod
   **Command:** `oc get node {node}`
   **Expect:** the node is `NotReady` and confirmed powered off or fenced; then delete the stuck pod as in SOP-POD-006 so the attachment can be released.
   **Why:** releasing a volume from a node that is still running can corrupt its data.

4. **Step:** a CSI driver pod is failing on the node
   **Command:** `oc get clustercsidriver`
   **Expect:** the driver's operator condition; fix through the operator (it recreates its pods), not by editing the pods.
   **Verify:** the CSI node pod on {node} is `Running` and the mount succeeds.
   **Why:** the storage operator owns the driver pods and reverts manual changes.

5. **Step:** volume and node in different zones
   **Command:** `oc get pv -o custom-columns=NAME:.metadata.name,ZONE:.spec.nodeAffinity.required.nodeSelectorTerms[*].matchExpressions[*].values`
   **Expect:** the volume's zone; the pod must run in that zone (fix the node selector in Git), or use a storage class with `volumeBindingMode: WaitForFirstConsumer` for new claims.
   **Why:** a zonal disk can only attach to nodes in its zone.

## 4. Rollback
1. Undo step 2: `oc patch deployment/{workload} -n {namespace} -p '{"spec":{"strategy":{"type":"RollingUpdate"}}}'` (or revert the Git commit).

## 5. When not to do this
- **Never delete a VolumeAttachment or force-detach a disk from a node that may still be running** — data can be corrupted.
- **StatefulSets / databases:** confirm the old replica is really stopped before anything is released; two writers on one volume means data loss.
- **Managed by Argo CD:** change the strategy and selectors in Git.

## 6. Escalate to
- Team / on-call: team-platform (storage), the storage vendor for CSI driver faults.
- When: the volume will not detach after the old node is confirmed down, or the CSI driver stays degraded.
