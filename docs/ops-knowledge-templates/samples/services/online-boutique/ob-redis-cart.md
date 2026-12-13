---
id: ob-redis-cart
service: redis-cart
type: service
tier: 1
owner: team-boutique
on_call: team-boutique-oncall
business: Shoppers cannot add to cart or check out while redis-cart is down.
scope:
  namespaces: ["online-boutique"]
last_reviewed: 2026-12-13
---

# redis-cart (Online Boutique)

## What it does
Redis store that holds shoppers' carts for cartservice. Part of Online Boutique (ARCH-APP-003).

## Where it runs
| Namespace | Kind / name | Port | Image |
|---|---|---|---|
| online-boutique | Deployment/redis-cart | 6379 | Redis (alpine) |

## Depends on (it calls)
| Dependency | Type | If it is down |
|---|---|---|
| — | none: in-memory store, no persistent volume | — |

## Used by (calls it)
| Caller | How it is configured | Impact if redis-cart is down |
|---|---|---|
| cartservice | `REDIS_ADDR=redis-cart:6379` | cannot read or save carts |
| checkoutservice (through cartservice) | — | orders fail: the cart cannot be read |
| frontend (through cartservice) | — | add to cart and the cart page fail |

## Normal behaviour
- Replicas: 1. Expected restarts: none.
- A restart empties all carts (acceptable in this environment).

## Runbooks
- SOP-POD-002 image cannot be pulled · SOP-POD-001 CrashLoopBackOff · SOP-DEP-001 0 ready replicas · SOP-OCP-014 OOMKilled
