---
id: SOP-CLU-002
title: Node under memory, disk or PID pressure
owner: team-platform
applies_to: [nodePressure, NodeMemoryPressure, NodeDiskPressure]
scope:
  clusters: ["*"]
  namespaces: ["*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: not-used
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-CLU-001, SOP-POD-003, SOP-OCP-014]
---

# Node under memory, disk or PID pressure

## 1. Symptoms
- Alert / signal: node condition `MemoryPressure`, `DiskPressure` or `PIDPressure`; pods `Evicted`.
- What users notice: pods restarted on other nodes; new pods not scheduled on the node.

## 2. Confirm
1. **Check:** which pressure condition is true
   **Command:** `oc describe node {node}`
   **Expect:** the condition set to `True`, and the node taint `node.kubernetes.io/<memory|disk|pid>-pressure`.
   **Why:** each pressure type has a different cause and fix.

2. **Check:** node resource use
   **Command:** `oc adm top node {node}`
   **Expect:** memory or CPU close to the node's allocatable.
   **Why:** shows whether workloads use more than the node can give.

3. **Check:** the largest pods on the node
   **Command:** `oc adm top pod -A --sort-by=memory`
   **Expect:** the pods using the most memory; check which run on the node.
   **Why:** one oversized or leaking pod is a common cause of memory pressure.

4. **Check:** disk use on the node (DiskPressure)
   **Command:** `oc debug node/{node} -- chroot /host df -h /var/lib/containers /var/log`
   **Expect:** which filesystem is full: container images, container logs, or ephemeral storage.
   **Why:** the kubelet evicts pods when these filesystems pass their thresholds.

## 3. Fix
1. **Step:** remove unused container images (DiskPressure)
   **Command:** `oc debug node/{node} -- chroot /host crictl rmi --prune`
   **Expect:** free space on `/var/lib/containers`.
   **Verify:** `oc describe node {node}` shows `DiskPressure=False` within a few minutes.
   **Why:** old images are the usual cause of full container storage.

2. **Step:** limit or fix the workload using too much memory (MemoryPressure)
   **Command:** `oc set resources deployment/{workload} -n {namespace} -c {container} --limits=memory=<memory> --requests=memory=<memory>`
   **Expect:** the workload is sized to what it really needs (see SOP-OCP-014 for sizing).
   **Why:** requests that match real use stop the scheduler overpacking the node.

3. **Step:** move workloads off the node while it recovers
   **Command:** `oc adm cordon {node}`
   **Expect:** no new pods are scheduled on the node.
   **Why:** gives the node time to recover without new load.

## 4. Rollback
1. Undo step 3: `oc adm uncordon {node}`.
2. Undo step 2: `oc rollout undo deployment/{workload} -n {namespace}`.

## 5. When not to do this
- **Do not delete files under /var/lib/containers by hand**; use `crictl` so the runtime stays consistent.
- **Pressure on many nodes:** the cluster is short of capacity — add nodes (SOP-POD-003 step 2) instead of cordoning.
- **Managed by Argo CD:** change workload sizes in Git.

## 6. Escalate to
- Team / on-call: team-platform-oncall; the owner of the largest workload.
- When: pressure returns within 24 hours, or pods are evicted on several nodes.
