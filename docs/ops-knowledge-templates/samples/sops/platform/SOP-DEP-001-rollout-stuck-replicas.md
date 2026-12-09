---
id: SOP-DEP-001
title: Deployment rollout stuck or replicas not available
owner: team-platform
applies_to: [zeroReady, replicaMismatch, KubeDeploymentReplicasMismatch]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-001, SOP-POD-003, SOP-NS-001]
---

# Deployment rollout stuck or replicas not available

## 1. Symptoms
- Alert / signal: `KubeDeploymentReplicasMismatch`, zero ready replicas, or a rollout that does not finish (`ProgressDeadlineExceeded`).
- What users notice: reduced capacity, or the service is down when no replica is ready.

## 2. Confirm
1. **Check:** desired vs ready replicas
   **Command:** `oc get deployment {workload} -n {namespace}`
   **Expect:** READY lower than the desired count (for example `0/3`).
   **Why:** shows how much capacity is missing.

2. **Check:** the rollout condition
   **Command:** `oc rollout status deployment/{workload} -n {namespace} --timeout=60s`
   **Expect:** `successfully rolled out`, or `exceeded its progress deadline`.
   **Why:** a stuck rollout needs a different fix from pods that crash.

3. **Check:** the old and new ReplicaSets
   **Command:** `oc get replicaset -n {namespace} -l app={workload}`
   **Expect:** the new ReplicaSet with fewer ready pods than desired.
   **Why:** tells whether new pods cannot start (go to their pod SOP) or cannot be created (quota).

4. **Check:** events that block new pods
   **Command:** `oc get events -n {namespace} --field-selector involvedObject.kind=ReplicaSet --sort-by=.lastTimestamp`
   **Expect:** `exceeded quota`, `forbidden`, or nothing (pods created but failing).
   **Why:** quota and admission errors stop pods from being created at all.

## 3. Fix
1. **Step:** roll back a rollout that does not finish
   **Command:** `oc rollout undo deployment/{workload} -n {namespace}`
   **Expect:** the previous ReplicaSet scales back up.
   **Verify:** `oc rollout status deployment/{workload} -n {namespace} --timeout=5m` succeeds.
   **Why:** restores the last working version while the new one is investigated.

2. **Step:** bring back replicas that were scaled to zero by mistake
   **Command:** `oc scale deployment/{workload} -n {namespace} --replicas=<desired>`
   **Expect:** pods are created and become ready.
   **Verify:** `oc get deployment {workload} -n {namespace}` shows READY equal to the desired count.
   **Why:** a Deployment at zero replicas serves no traffic.

3. **Step:** follow the pod SOP when new pods are created but fail
   **Command:** `oc get pod -n {namespace} -l app={workload}`
   **Expect:** the pod status; use SOP-POD-001 (CrashLoopBackOff), SOP-POD-002 (ImagePullBackOff) or SOP-POD-003 (Pending).
   **Why:** the rollout only finishes when its pods become ready.

## 4. Rollback
1. Undo step 1: `oc rollout undo deployment/{workload} -n {namespace} --to-revision=<revision>` (or revert the Git commit).
2. Undo step 2: `oc scale deployment/{workload} -n {namespace} --replicas=<previous>`.

## 5. When not to do this
- **HorizontalPodAutoscaler present:** change `minReplicas` on the HPA, not the Deployment's replicas.
- **Managed by Argo CD:** change replicas or roll back in Git.
- **Quota exceeded:** follow SOP-NS-001.

## 6. Escalate to
- Team / on-call: the application owner, then team-platform-oncall.
- When: zero replicas are ready for more than 10 minutes on a Tier 1 service (raise to SEV-1).
