---
id: ob-productcatalogservice
service: productcatalogservice
type: service
tier: 1
owner: team-boutique
on_call: team-boutique-oncall
business: No products can be shown, recommended or ordered while productcatalogservice is down.
scope:
  namespaces: ["online-boutique"]
last_reviewed: 2026-12-13
---

# productcatalogservice (Online Boutique)

## What it does
Serves the product list and product details. It has the most callers in Online Boutique, so its failure has the
widest blast radius. Part of Online Boutique (ARCH-APP-003).

## Where it runs
| Namespace | Kind / name | Port |
|---|---|---|
| online-boutique | Deployment/productcatalogservice | gRPC 3550 |

## Depends on (it calls)
| Dependency | If it is down |
|---|---|
| — (product data is built into the service) | — |

## Used by (calls it)
| Caller | How it is configured | Impact if productcatalogservice is down |
|---|---|---|
| frontend | `PRODUCT_CATALOG_SERVICE_ADDR=productcatalogservice:3550` | home and product pages empty |
| checkoutservice | `PRODUCT_CATALOG_SERVICE_ADDR=productcatalogservice:3550` | orders cannot be priced |
| recommendationservice | `PRODUCT_CATALOG_SERVICE_ADDR=productcatalogservice:3550` | no recommendations |

## Runbooks
- SOP-POD-001 CrashLoopBackOff · SOP-POD-004 not ready · SOP-DEP-001 0 ready replicas
