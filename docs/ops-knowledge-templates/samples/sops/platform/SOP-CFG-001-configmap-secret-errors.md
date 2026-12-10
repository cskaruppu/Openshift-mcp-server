---
id: SOP-CFG-001
title: Container cannot start because of ConfigMap or Secret errors
owner: team-platform
applies_to: [configError, CreateContainerConfigError]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: required
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-POD-001]
---

# Container cannot start because of ConfigMap or Secret errors

## 1. Symptoms
- Pod status `CreateContainerConfigError`, or `CrashLoopBackOff` with logs about a missing setting.
- Events: `configmap "<name>" not found`, `secret "<name>" not found`, `couldn't find key <key>`.

## 2. Confirm
1. **Check:** the exact missing object or key
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** the event naming the ConfigMap / Secret and key.
   **Why:** the container cannot start until every referenced key exists.

2. **Check:** which ConfigMaps and Secrets exist in the namespace
   **Command:** `oc get configmap,secret -n {namespace}`
   **Expect:** the referenced object, or its absence.
   **Why:** separates a missing object from a missing key or a typo.

3. **Check:** what the workload references
   **Command:** `oc set env deployment/{workload} -n {namespace} --list`
   **Expect:** the environment variables and the ConfigMaps / Secrets they come from.
   **Why:** shows the exact names the container expects.

## 3. Fix
1. **Step:** restore the missing ConfigMap or key from Git
   **Command:** `oc apply -f <configmap.yaml> -n {namespace}`
   **Expect:** the object exists with the expected keys.
   **Verify:** new pods start; `oc get pod -n {namespace} -l app={workload}` shows `Running`.
   **Why:** the configuration is part of the release and belongs in Git.

2. **Step:** recreate a missing Secret from the secret store (Vault / External Secrets), never by hand
   **Command:** `oc get externalsecret -n {namespace}`
   **Expect:** the ExternalSecret that should produce the Secret, and its sync status.
   **Why:** secrets must come from the secret store so they stay correct and rotated.

3. **Step:** roll back a release that introduced a new reference before its configuration
   **Command:** `oc rollout undo deployment/{workload} -n {namespace}`
   **Expect:** the previous revision starts.
   **Why:** keeps the service up while the configuration is added.

## 4. Rollback
1. Undo step 1: re-apply the previous ConfigMap from Git.
2. Undo step 3: `oc rollout undo deployment/{workload} -n {namespace} --to-revision=<revision>`.

## 5. When not to do this
- **Never paste secret values into this document, a ticket or a chat.**
- **Managed by Argo CD:** add the ConfigMap / Secret reference in Git; manual objects are pruned at the next sync.

## 6. Escalate to
- Team / on-call: the application owner (configuration), the security team (secret store).
- When: the Secret cannot be produced by the secret store.
