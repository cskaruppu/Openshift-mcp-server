---
service: app-name
tier: 2                          # 1 = customer-facing / revenue, 2 = internal critical, 3 = everything else
owner: team-name
on_call: team-name-oncall        # rota or group name, not a person's phone number
business: One line on what breaks for users if this is down
last_reviewed: YYYY-MM-DD
---

# {service}

## What it does
Two or three sentences.

## Where it runs
| Cluster | Namespace | Kind / name | GitOps repository and path |
|---|---|---|---|
| cluster01 | ... | Deployment/... | git@...:org/repo.git · apps/.../overlays/prod |

## Depends on (it calls)
| Dependency | Type | How it is configured | If it is down |
|---|---|---|---|
| ... | database / cache / API / external | env var / ConfigMap key | ... |

## Used by (calls it)
| Caller | Impact if this service is down |
|---|---|
| ... | ... |

## Normal behaviour
- Memory: usual ... Mi, peak ... Mi (when: ...)
- CPU: usual ..., peak ...
- Busy hours / batch windows: ...
- Expected restarts: none / nightly at ...

## Service levels
- Availability target: 99.9 %
- Latency target: p95 < ... ms
- Change window: ...
- Recovery: RTO ..., RPO ..., DR approach ...

## Runbooks
- SOP-...: ...

<!-- No passwords, tokens, keys or IP addresses. -->
