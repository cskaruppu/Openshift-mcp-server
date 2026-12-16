# Node rollout watch

Any change that makes the Machine Config Operator roll a node pool cordons, drains and reboots each
node of the pool, one at a time:

- an OpenShift upgrade;
- a KubeletConfig (e.g. maxPods);
- a MachineConfig;
- a CA bundle or pull-secret change.

If one pod cannot leave, that node never reboots and the whole pool waits. The watcher follows every
such rollout and says, node by node, where it is and why a node waits — with the fix.

Built on top of what exists:

- **Upgrades:** the upgrade record (`UPG-…`) uses this watcher in its Progress tab.
- **Other rollouts:** each gets a `ROL-…` record of its own.
- **Unchanged:** fixes go through the same fix runner (dry run → approval → temporary change undone
  afterwards), and the audit trail and ServiceNow notes work as before.

## Where

**AI Chat:**

- **Node rollouts** list in the sidebar (next to Upgrade assessments).
- Card in the conversation (ask "node rollout status", "why is worker-3 stuck", "mcp status").
- Side panel with Nodes · Stuck · Changes · History.

A record opens by itself when a pool starts updating (poll every minute, `ROLLOUT_POLL_MS`).

## Node by node

For every node: **cordoned → drained → rebooting → Ready → pods back**, with times. The usual time per
node is the median of nodes that finished in this rollout (default 10 min, `ROLLOUT_USUAL_NODE_MIN`).
A node is **stuck** when its drain takes over 1.5 × the usual time (at least `ROLLOUT_STUCK_MIN`,
10 min), when it is not Ready `ROLLOUT_NOT_READY_MIN` (15) minutes after its reboot, or when its
Machine Config Daemon reports Degraded.

## Why a node waits — and the fix

| Reason | What it means | Fix offered |
|---|---|---|
| PodDisruptionBudget allows 0 disruptions | evicting a pod would break the budget | scale its Deployment +1 for the rollout, or relax the PDB (maxUnavailable 1); restored after |
| ResourceQuota full | the evicted pod's replacement is refused, so the budget never recovers | raise the quota for the rollout (+2 pods / +10 % compute); restored after |
| Pod stuck Terminating | finalizer not removed or long grace period | wait; show the finalizer; force delete — administrators only |
| VM cannot be evicted | virt-launcher protected by KubeVirt | stop the VM for the rollout, start it after |
| Pods Pending | no room on the other nodes | guided: free capacity |
| Volume still attached | RWO volume not detached | guided: VolumeAttachment |
| Node not Ready after reboot | kubelet / node problem | guided: node conditions, kubelet logs |
| Machine Config Daemon Degraded | e.g. an invalid KubeletConfig | its exact message; how to roll the config back |

**Temporary changes** are recorded on the record and undone automatically when the pool is done.

**Hold** pauses the pool: the node in progress finishes, and no further node reboots. **Resume**
unpauses it.

**Linked incident:** a rollout stuck for more than `ROLLOUT_INCIDENT_MIN` (20) minutes raises
**one** incident through the normal incident pipeline (Needs you, ServiceNow), linked to the record.
The watcher keeps it current, and closes it when the rollout moves on or finishes.

## In an upgrade

Additions to the existing upgrade flow:

- **Pre-check — Quota headroom:** a ResourceQuota at ≥ 95 % in an application namespace is a
  blocker, with a "raise for the window" fix.
- **Pre-check — etcd backup:** a successful etcd backup CronJob or an OADP backup in the last 24 h is
  found automatically; otherwise a person confirms the backup path. **Start requires it** unless the
  risk was accepted on the change (`UPGRADE_REQUIRE_ETCD_BACKUP=false` turns the check off).
- **Paused worker pools:** on Start the worker pools are paused, so the control plane and operators
  update before any worker reboots.
- **Canary:** one worker (fewest pods, no single-replica app) is moved to a `worker-canary` pool,
  which takes the worker configs (Red Hat's canary rollout pattern). It updates first.
  `UPGRADE_CANARY=false` skips it; clusters with fewer than 3 workers skip it automatically.
- **Go / no-go:** the canary node must be Ready on the new config, with its pods back, no restarts
  since the reboot and its VMs running. If a check fails, the upgrade is held automatically; a person
  decides **Go**, which unpauses the worker pools.
- **Hold / resume:** pauses or unpauses the worker pools, with a work note on the change.
- **Cleanup:** after the workers finish, the canary pool is removed (its node returns to the worker
  pool on the same config, so it does not reboot again).

## Limits, stated plainly

- **"Who changed it":** for a KubeletConfig or MachineConfig the record shows the tool that last
  changed it (from managed fields), not the person. The API audit log has the person.
- **Quota refusals** are inferred from quotas that are full in the namespaces of the pods on the
  stuck node; events are not read.
- **Requirements:** creating the canary pool needs permission to create MachineConfigPools and label
  nodes; pausing pools needs patch on MachineConfigPools.
- **Not run against a live cluster yet:** verified with unit tests and simulated cluster data.
