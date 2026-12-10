---
id: SOP-SEC-001
title: Container cannot start — permission denied, SCC or CreateContainerError
owner: team-platform
applies_to: [containerStartError, CreateContainerError, RunContainerError]
scope:
  clusters: ["*"]
  namespaces: ["*", "!openshift-*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: required
last_reviewed: 2026-12-10
review_every: 6 months
related: [SOP-POD-001, SOP-CFG-001, SOP-STO-002]
---

# Container cannot start — permission denied, SCC or CreateContainerError

## 1. Symptoms
- Pod status `CreateContainerError` or `RunContainerError`, or `CrashLoopBackOff` with `permission denied` in the logs.
- Typical messages: `permission denied` writing to a path, `bind: permission denied` on a port below 1024, `executable file not found in $PATH`, `no such file or directory` for a mount path.
- Often appears when an image built for plain Kubernetes or Docker (running as root) is moved to OpenShift.

## 2. Confirm
1. **Check:** which Security Context Constraint (SCC) admitted the pod
   **Command:** `oc get pod {pod} -n {namespace} -o jsonpath='{.metadata.annotations.openshift\.io/scc}'`
   **Expect:** `restricted-v2` for most application pods.
   **Why:** under restricted-v2 the container runs as a random high user ID in group 0, never as root.

2. **Check:** the exact runtime error
   **Command:** `oc describe pod {pod} -n {namespace}`
   **Expect:** in the container state or events: `permission denied`, a missing executable, or a missing mount path.
   **Why:** CreateContainerError has several causes; the message decides which fix applies.

3. **Check:** the application's own error (when it started and then exited)
   **Command:** `oc logs {pod} -n {namespace} -c {container} --previous`
   **Expect:** the path or port the process could not use.
   **Why:** shows whether the image writes outside writable directories or binds a privileged port.

4. **Check:** which SCC the workload could run under, without changing anything
   **Command:** `oc adm policy scc-subject-review -f <(oc get deployment/{workload} -n {namespace} -o yaml)`
   **Expect:** the SCC that would allow it (for example `restricted-v2` or `nonroot-v2`).
   **Why:** proves whether a different SCC is really needed before anyone asks for one.

## 3. Fix
Use the first fix that applies; each later one grants more and needs more approval.

1. **Step:** make the image OpenShift-compatible (preferred)
   **Command:** `oc get deployment/{workload} -n {namespace} -o jsonpath='{.spec.template.spec.containers[*].image}'`
   **Expect:** the image to fix in its build: directories it writes are group 0 and group-writable (`chgrp -R 0 <dir> && chmod -R g=u <dir>`), and it listens on a port of 1024 or above.
   **Verify:** the rebuilt image, rolled out through Git, starts under `restricted-v2`.
   **Why:** an image that runs as any user in group 0 needs no extra privileges at all.

2. **Step:** give the process a writable place without changing the image
   **Command:** `oc set volume deployment/{workload} -n {namespace} --add --name=writable --type=emptyDir --mount-path=<path>`
   **Expect:** a new rollout; the path is now writable by the random user.
   **Verify:** `oc rollout status deployment/{workload} -n {namespace} --timeout=5m` succeeds and the error is gone. Make the same change in Git.
   **Why:** an emptyDir is writable by the pod's user and grants no extra privilege.

3. **Step:** fix a wrong command or a missing mount path (CreateContainerError not caused by permissions)
   **Command:** `oc get deployment/{workload} -n {namespace} -o jsonpath='{.spec.template.spec.containers[*].command}'`
   **Expect:** the entrypoint or mount path that does not exist in the image; correct it in Git.
   **Why:** the runtime cannot create a container whose command or mount target is missing.

4. **Step:** only when the image must run as a fixed non-root user and cannot be changed — a dedicated ServiceAccount with `nonroot-v2`, granted by the platform team
   **Command:** `oc adm policy add-scc-to-user nonroot-v2 -z {serviceaccount} -n {namespace}`
   **Expect:** pods using that ServiceAccount are admitted with `nonroot-v2`.
   **Verify:** the pod's `openshift.io/scc` annotation shows `nonroot-v2` and it starts.
   **Why:** `nonroot-v2` allows a fixed non-root user ID and nothing more; the grant is scoped to one ServiceAccount, never `default`.

## 4. Rollback
1. Undo step 4: `oc adm policy remove-scc-from-user nonroot-v2 -z {serviceaccount} -n {namespace}`, and revert the Git commits for steps 1–3.

## 5. When not to do this
- **Never grant `anyuid` or `privileged` to make an error go away.** They let the container run as root (privileged also reaches the host); a compromise of that pod becomes a compromise of the node. They need a security review and an exception, not an incident fix.
- **Never grant an SCC to the `default` ServiceAccount** — every pod in the namespace would get it.
- **Managed by Argo CD:** make every change in Git, or the next sync removes it.
- **Platform namespaces (`openshift-*`):** do not change their SCCs; follow Red Hat documentation.

## 6. Escalate to
- Team / on-call: the application owner (image changes), team-platform for any SCC grant, security for `anyuid` / `privileged` requests.
- When: the image cannot be changed and needs more than `nonroot-v2`, or the pod still fails after steps 1–3.
