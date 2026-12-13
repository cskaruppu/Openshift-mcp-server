---
service: redis-cart
type: service
scope:
  namespaces: ["shop"]
tier: 1
owner: team-shop
on_call: team-shop-oncall
business: Customers' carts are lost and checkout fails while redis-cart is down.
last_reviewed: 2026-12-09
---

# redis-cart

## What it does
In-memory store for customer carts, used by the cart service. Part of the online store (ARCH-APP-001).

## Where it runs
| Cluster | Namespace | Kind / name | GitOps repository and path |
|---|---|---|---|
| cluster01 | shop | StatefulSet/redis-cart | shop-deploy · overlays/prod (Argo CD app `shop`) |

## Depends on (it calls)
| Dependency | Type | How it is configured | If it is down |
|---|---|---|---|
| PVC data-redis-cart-0 | volume 5Gi | StatefulSet volumeClaimTemplate | carts not persisted across restarts |

## Used by (calls it)
| Caller | Impact if this service is down |
|---|---|
| cart | cannot read or save carts |
| checkout (through cart) | payment fails: cart unavailable |

## Normal behaviour
- Memory: usual 120 Mi, peak 250 Mi; limit 512 Mi.
- Replicas: always 1 — scaled to 0 only for maintenance (then checkout fails).
- Expected restarts: none.

## Service levels
- Availability follows checkout (99.9 %).
- Recovery: carts may be lost on a full restart (acceptable; orders are in postgres).

## Runbooks
- SOP-DEP-001 replicas at 0 · SOP-POD-001 CrashLoopBackOff · SOP-STO-001 volume full
