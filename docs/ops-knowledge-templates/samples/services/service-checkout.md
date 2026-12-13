---
service: checkout
type: service
scope:
  namespaces: ["shop"]
tier: 1
owner: team-shop
on_call: team-shop-oncall
business: Customers cannot pay; orders are lost while checkout is down.
last_reviewed: 2026-12-09
---

# checkout

## What it does
Takes the customer's cart, calculates the total, calls the payment provider and writes the order to postgres.
Part of the online store (ARCH-APP-001).

## Where it runs
| Cluster | Namespace | Kind / name | GitOps repository and path |
|---|---|---|---|
| cluster01 | shop | Deployment/checkout | shop-deploy · overlays/prod (Argo CD app `shop`) |

## Depends on (it calls)
| Dependency | Type | How it is configured | If it is down |
|---|---|---|---|
| cart | service | env `CART_URL` | checkout cannot read the cart |
| postgres | database | env `DATABASE_URL` (from the secret store) | orders cannot be saved |
| payment provider | external API | env `PAYMENT_API_URL`; EgressFirewall allows it | payments fail |

## Used by (calls it)
| Caller | Impact if this service is down |
|---|---|
| frontend | "Pay now" fails for every customer |

## Normal behaviour
- Memory: usual 350 Mi, peak 600 Mi at sale events; limit 768 Mi.
- CPU: usual 0.3 core per pod, peak 1.2 cores.
- Busy hours: weekday evenings; sale events announced a week ahead.
- Expected restarts: none.

## Service levels
- Availability 99.9 %; p95 latency < 400 ms.
- Change window: weekdays 10:00–16:00, not during sales.
- Recovery: RTO 15 min, RPO 0 (orders in postgres).

## Runbooks
- SOP-POD-001 CrashLoopBackOff · SOP-OCP-014 OOMKilled · SOP-NET-001 payment API unreachable · SOP-DEP-001 rollout stuck
