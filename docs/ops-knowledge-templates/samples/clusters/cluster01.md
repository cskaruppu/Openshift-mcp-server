---
cluster: cluster01
type: cluster
environment: production
owner: team-platform
last_reviewed: 2026-12-09
---

# cluster01

## Platform
- OpenShift version: 4.16 · update channel: stable-4.16
- Role: spoke, managed from the hub (ARCH-PLAT-001)
- Hosts: online store (ARCH-APP-001) and other Tier 1–2 applications

## Node pools
| Pool | Nodes | Size (CPU / memory) | GPUs | Purpose |
|---|---|---|---|---|
| master | 3 | 8 / 32 Gi | — | control plane |
| infra | 3 | 8 / 32 Gi | — | router, monitoring, registry |
| worker | 6 | 16 / 64 Gi | — | applications |

## Storage
| Storage class | Backed by | Expandable | Used for |
|---|---|---|---|
| standard-csi (default) | block storage | yes | databases, application volumes |
| shared-nfs | NFS | no | shared files |

## Network and access
- Ingress: router-default on infra nodes, `*.apps` wildcard certificate from the corporate CA.
- Egress: through the egress proxy; EgressFirewall per application namespace.
- Identity: corporate LDAP through OAuth.

## Operations
- Maintenance window: Saturday 22:00–02:00.
- Change freeze: announced sale events.
- Backups: OADP nightly to object storage, 30 days.
- Monitoring: Prometheus / Alertmanager → TCS Agentic AI → ServiceNow and Teams.

## Known limits
- Largest worker 64 Gi: no single pod above 50 Gi memory.
- If one worker fails, the other five must hold all requests: keep memory requests below 80 % of the cluster.
