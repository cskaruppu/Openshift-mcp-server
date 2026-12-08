---
cluster: cluster-name
environment: production          # production | staging | development
owner: team-name
last_reviewed: YYYY-MM-DD
---

# {cluster}

## Platform
- OpenShift version: 4.x.y · update channel: stable-4.x
- Location / site: ...
- Hub or spoke: ...

## Node pools
| Pool | Nodes | Size (CPU / memory) | GPUs | Purpose |
|---|---|---|---|---|
| workers | 3 | 16 / 64 Gi | — | general |

## Storage
| Storage class | Backed by | Expandable | Used for |
|---|---|---|---|
| ... | ... | yes / no | ... |

## Network and access
- Ingress / router: ...
- Egress rules or proxy: ...
- Identity provider: ...

## Operations
- Maintenance window: ...
- Change freeze periods: ...
- Backups: tool, schedule, where stored
- Monitoring: Prometheus / Alertmanager, where alerts go

## Known limits
- e.g. "Largest node 64 Gi: no single pod above 50 Gi memory"

<!-- No passwords, tokens, keys or IP addresses. -->
