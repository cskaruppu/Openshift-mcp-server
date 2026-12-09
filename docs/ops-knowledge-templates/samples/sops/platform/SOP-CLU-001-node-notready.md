---
id: SOP-CLU-001
title: Node NotReady
owner: team-platform
applies_to: [nodeNotReady, KubeNodeNotReady]
scope:
  clusters: ["*"]
  namespaces: ["*"]
  openshift: ">=4.14"
risk: high
reversible: true
gitops: not-used
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-CLU-002, SOP-CLU-003, ARCH-PLAT-001]
---

# Node NotReady

## 1. Symptoms
- Alert / signal: `KubeNodeNotReady`; node status `NotReady` or `Unknown`.
- What users notice: pods on the node become unavailable; after about 5 minutes they are rescheduled elsewhere if there is room.

## 2. Confirm
1. **Check:** node status and roles
   **Command:** `oc get nodes -o wide`
   **Expect:** the node `NotReady`, with its role (worker, infra, master).
   **Why:** a control-plane node is far more serious than a single worker.

2. **Check:** the node conditions
   **Command:** `oc describe node {node}`
   **Expect:** `Ready=False/Unknown` with a reason (kubelet stopped posting status, pressure, network unavailable).
   **Why:** the reason points to kubelet, network or resources.

3. **Check:** the kubelet log
   **Command:** `oc adm node-logs {node} -u kubelet --tail=200`
   **Expect:** errors such as certificate expiry, container runtime down, or out of disk.
   **Why:** the kubelet reports why it stopped posting status.

4. **Check:** pending certificate signing requests (node that rejoined or rebooted)
   **Command:** `oc get csr`
   **Expect:** no `Pending` CSRs for the node.
   **Why:** a node whose kubelet certificate is not approved cannot become Ready.

## 3. Fix
1. **Step:** approve the node's pending kubelet CSRs (only for known nodes)
   **Command:** `oc adm certificate approve <csr-name>`
   **Expect:** the node returns to `Ready` within minutes.
   **Verify:** `oc get node {node}` shows `Ready`.
   **Why:** the kubelet needs a signed certificate to talk to the API server.

2. **Step:** restart the kubelet and container runtime from a debug pod (if the node is reachable)
   **Command:** `oc debug node/{node} -- chroot /host systemctl restart kubelet`
   **Expect:** the node posts status again.
   **Verify:** `oc get node {node}` shows `Ready`.
   **Why:** a hung kubelet is the most common recoverable cause.

3. **Step:** move workloads off a node that stays NotReady
   **Command:** `oc adm drain {node} --ignore-daemonsets --delete-emptydir-data --timeout=10m`
   **Expect:** pods are evicted and rescheduled on other nodes.
   **Verify:** `oc get pod -A -o wide --field-selector spec.nodeName={node}` shows only DaemonSet pods.
   **Why:** restores service while the node is repaired or replaced.

4. **Step:** replace a broken worker (machine API)
   **Command:** `oc delete machine <machine-name> -n openshift-machine-api`
   **Expect:** the MachineSet creates a new machine, which joins as a new node.
   **Why:** replacing is faster and safer than repairing a failed cloud or VM worker.

## 4. Rollback
1. Undo step 3: `oc adm uncordon {node}` once the node is healthy.

## 5. When not to do this
- **Control-plane (master) nodes:** do not drain or delete; escalate — etcd quorum is at risk.
- **More than one node NotReady at once:** suspect network, storage or the platform; do not drain several nodes, escalate.
- **During a cluster upgrade:** nodes reboot by design; check `oc get mcp` before acting.
- **No room left:** check SOP-CLU-002 / capacity before draining, or pods will stay Pending.

## 6. Escalate to
- Team / on-call: team-platform-oncall; infrastructure (VMware / bare metal) for hardware or hypervisor.
- When: a control-plane node is NotReady, or a worker stays NotReady for more than 15 minutes.
