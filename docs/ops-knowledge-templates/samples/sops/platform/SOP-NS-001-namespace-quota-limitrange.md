---
id: SOP-NS-001
title: Namespace quota exceeded, LimitRange rejections, namespace stuck Terminating
owner: team-platform
applies_to: []
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-003, SOP-DEP-001]
---

# Namespace quota exceeded, LimitRange rejections, namespace stuck Terminating

## 1. Symptoms
- Events: `exceeded quota`, `forbidden: maximum memory usage per Container is ...`, `must specify limits.memory`.
- A Deployment cannot create pods; or a namespace stays `Terminating` after deletion.

## 2. Confirm
1. **Check:** quota use in the namespace
   **Command:** `oc describe quota -n {namespace}`
   **Expect:** `Used` equal to `Hard` for some resource (requests.memory, pods, persistentvolumeclaims …).
   **Why:** new pods are refused once a quota is full.

2. **Check:** the LimitRange
   **Command:** `oc describe limitrange -n {namespace}`
   **Expect:** the min / max / default per container; compare with the workload's requests and limits.
   **Why:** a container outside the LimitRange is rejected at admission.

3. **Check:** what keeps a namespace in Terminating
   **Command:** `oc get namespace {namespace} -o jsonpath='{.status.conditions}'`
   **Expect:** a condition naming the resources or finalizers that remain.
   **Why:** a namespace is removed only after everything in it is deleted.

## 3. Fix
1. **Step:** free quota by removing what is no longer needed (failed jobs, old ReplicaSets, unused PVCs)
   **Command:** `oc get pod -n {namespace} --field-selector=status.phase=Failed`
   **Expect:** finished or failed pods that still hold quota; delete them after checking with the owner.
   **Why:** frees quota without raising it.

2. **Step:** right-size the workload to fit the LimitRange
   **Command:** `oc set resources deployment/{workload} -n {namespace} -c {container} --requests=memory=<memory> --limits=memory=<memory>`
   **Expect:** the rollout is admitted.
   **Verify:** `oc get pod -n {namespace} -l app={workload}` shows new pods.
   **Why:** admission accepts containers within the namespace limits.

3. **Step:** raise the quota through the platform change process (when the need is real)
   **Command:** `oc get resourcequota -n {namespace} -o yaml`
   **Expect:** the current quota; request the increase in Git / ServiceNow with the evidence from Confirm 1.
   **Why:** quotas protect the cluster; raising them is a change, not an incident fix.

4. **Step:** finish a stuck Terminating namespace by deleting what remains
   **Command:** `oc api-resources --verbs=list --namespaced -o name`
   **Expect:** resource types to list in the namespace; delete the remaining objects, and fix the operator whose finalizer is stuck.
   **Why:** removing the blocking objects lets deletion complete safely.

## 4. Rollback
1. Undo step 2: `oc rollout undo deployment/{workload} -n {namespace}`.
2. Undo step 3: revert the quota change in Git.

## 5. When not to do this
- **Never remove finalizers from a namespace or object to "unstick" it** unless the owning operator is gone for good and the platform team agrees: it can orphan cloud disks, load balancers and storage.
- **Managed by Argo CD:** quotas, LimitRanges and requests change in Git.

## 6. Escalate to
- Team / on-call: team-platform-oncall (quota, stuck namespaces), the application owner (sizing).
- When: a Tier 1 workload cannot scale because of quota, or a namespace stays Terminating for more than 1 hour.
