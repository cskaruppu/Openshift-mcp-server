---
id: SOP-POD-002
title: Pod cannot pull its image (ImagePullBackOff / ErrImagePull)
owner: team-platform
applies_to: [imagePull]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-001, SOP-NET-001]
---

# Pod cannot pull its image (ImagePullBackOff / ErrImagePull)

## 1. Symptoms
- Alert / signal: pod status `ImagePullBackOff` or `ErrImagePull`; new pods never start.
- What users notice: usually nothing until old pods are replaced; then capacity drops.

## 2. Confirm
1. **Check:** the pull error in the pod events
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** `Failed to pull image` with the reason: `not found` / `manifest unknown` (wrong name or tag), `unauthorized` / `authentication required` (pull secret), or `i/o timeout` / `connection refused` (registry or network).
   **Why:** each reason has a different fix.

2. **Check:** the image the workload asks for
   **Command:** `oc get deployment {workload} -n {namespace} -o jsonpath='{.spec.template.spec.containers[*].image}'`
   **Expect:** the exact registry, repository and tag.
   **Why:** a typo or a tag that was never pushed is the most common cause.

3. **Check:** which pull secrets the service account uses
   **Command:** `oc get serviceaccount default -n {namespace} -o jsonpath='{.imagePullSecrets}'`
   **Expect:** the secret for the private registry is listed.
   **Why:** a private registry needs a pull secret linked to the pod's service account.

## 3. Fix
1. **Step:** point the workload at an image that exists (wrong name or tag)
   **Command:** `oc set image deployment/{workload} {container}=<registry>/<repository>:<tag> -n {namespace}`
   **Expect:** a new rollout starts and pulls successfully.
   **Verify:** `oc rollout status deployment/{workload} -n {namespace} --timeout=5m` succeeds.
   **Why:** the pod can only start with an image the registry actually has.

2. **Step:** link the pull secret to the service account (unauthorized)
   **Command:** `oc secrets link default <pull-secret> --for=pull -n {namespace}`
   **Expect:** new pods pull the image.
   **Verify:** `oc get pod -n {namespace} -l app={workload}` shows `Running`.
   **Why:** the kubelet uses the service account's pull secrets to log in to the registry.

3. **Step:** roll back when a new release points at a missing image
   **Command:** `oc rollout undo deployment/{workload} -n {namespace}`
   **Expect:** pods return to the previous, pullable image.
   **Why:** keeps the service running while the image is published.

## 4. Rollback
1. Undo step 1 or 3: `oc rollout undo deployment/{workload} -n {namespace}` (or revert the Git commit).
2. Undo step 2: `oc secrets unlink default <pull-secret> -n {namespace}`.

## 5. When not to do this
- **Managed by Argo CD:** change the image in Git; a cluster-only change is reverted at the next sync.
- **Registry or network outage (timeouts for many images):** fixing one workload will not help; follow SOP-NET-001 and escalate to the registry owner.
- Never put registry passwords into the Deployment or this document.

## 6. Escalate to
- Team / on-call: the application owner (image name/tag), team-platform-oncall (registry, pull secrets, network).
- When: the registry is unreachable from the cluster, or the image cannot be published within 30 minutes.
