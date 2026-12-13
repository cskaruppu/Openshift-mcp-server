---
id: ob-cartservice
service: cartservice
type: service
tier: 1
owner: team-boutique
on_call: team-boutique-oncall
business: Shoppers cannot add to cart, and checkout fails, while cartservice is down.
scope:
  namespaces: ["online-boutique"]
last_reviewed: 2026-12-13
---

# cartservice (Online Boutique)

## What it does
Stores and retrieves each shopper's cart, kept in redis-cart. Part of Online Boutique (ARCH-APP-003).

## Where it runs
| Namespace | Kind / name | Port |
|---|---|---|
| online-boutique | Deployment/cartservice | gRPC 7070 |

## Depends on (it calls)
| Dependency | How it is configured | If it is down |
|---|---|---|
| redis-cart | `REDIS_ADDR=redis-cart:6379` | carts cannot be read or saved; calls fail |

## Used by (calls it)
| Caller | How it is configured | Impact if cartservice is down |
|---|---|---|
| frontend | `CART_SERVICE_ADDR=cartservice:7070` | add to cart and cart page fail |
| checkoutservice | `CART_SERVICE_ADDR=cartservice:7070` | orders fail |

## Normal behaviour
- Replicas: 1. Expected restarts: none.
- If cartservice fails right after redis-cart changed, look at redis-cart first.

## Runbooks
- SOP-POD-001 CrashLoopBackOff · SOP-OCP-014 OOMKilled · SOP-DEP-001 0 ready replicas
