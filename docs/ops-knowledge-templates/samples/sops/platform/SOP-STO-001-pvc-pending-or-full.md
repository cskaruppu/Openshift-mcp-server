---
id: SOP-STO-001
title: PersistentVolumeClaim Pending, or volume filling up
owner: team-platform
applies_to: [pvcPending, pvcFilling, KubePersistentVolumeFillingUp]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: false
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-003, SOP-NS-001]
---

# PersistentVolumeClaim Pending, or volume filling up

## 1. Symptoms
- Alert / signal: PVC `Pending`; `KubePersistentVolumeFillingUp`; pods `Pending` with `unbound immediate PersistentVolumeClaims`.
- What users notice: the database or application stops writing, or never starts.

## 2. Confirm
1. **Check:** the PVC status and its storage class
   **Command:** `oc get pvc {pvc} -n {namespace}`
   **Expect:** STATUS `Bound`, or `Pending` with the STORAGECLASS shown.
   **Why:** Pending means no volume could be provisioned; Bound means the problem is space.

2. **Check:** why provisioning failed (Pending)
   **Command:** `oc describe pvc {pvc} -n {namespace}`
   **Expect:** provisioner events: storage class not found, quota, or the provisioner unavailable.
   **Why:** each reason has a different fix.

3. **Check:** how full the volume is (Bound)
   **Command:** `oc exec {pod} -n {namespace} -- df -h <mount-path>`
   **Expect:** use above 85 % confirms the alert.
   **Why:** shows real use from inside the pod.

4. **Check:** whether the storage class can grow volumes
   **Command:** `oc get storageclass -o custom-columns=NAME:.metadata.name,EXPAND:.allowVolumeExpansion`
   **Expect:** `true` for the class the PVC uses.
   **Why:** a PVC can only be expanded when its storage class allows it.

## 3. Fix
1. **Step:** expand the volume (Bound, filling, expansion allowed)
   **Command:** `oc patch pvc {pvc} -n {namespace} --type=merge -p '{"spec":{"resources":{"requests":{"storage":"<new-size>"}}}}'`
   **Expect:** the PVC capacity grows; some drivers need the pod restarted to resize the filesystem.
   **Verify:** `oc get pvc {pvc} -n {namespace}` shows the new capacity; `df -h` inside the pod agrees.
   **Why:** more space stops writes failing; size to at least 30 days of growth.

2. **Step:** remove data the application no longer needs (logs, old exports) with the owner
   **Command:** `oc exec {pod} -n {namespace} -- du -sh <mount-path>/*`
   **Expect:** the largest directories; clean up with the application's own tools.
   **Why:** frees space without a permanent size increase.

3. **Step:** fix a Pending PVC that names a missing storage class
   **Command:** `oc get storageclass`
   **Expect:** the correct class name; change the PVC template in Git (a PVC's class cannot be changed in place).
   **Why:** the provisioner only acts on classes that exist.

## 4. Rollback
1. Step 1 cannot be undone: volumes cannot shrink. Restore from backup into a smaller volume if needed.

## 5. When not to do this
- **Storage class without expansion:** do not patch; migrate data to a larger PVC with the owner.
- **Database volumes:** take a backup or snapshot before any change.
- **Managed by Argo CD:** change the size in Git as well, or the next sync may conflict.

## 6. Escalate to
- Team / on-call: team-platform-oncall (storage, provisioners), the application / DBA owner (data cleanup).
- When: a database volume is above 95 % or the provisioner is down.
