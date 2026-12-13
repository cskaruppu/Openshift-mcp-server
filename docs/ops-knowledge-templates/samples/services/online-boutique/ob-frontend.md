---
id: ob-frontend
service: frontend
type: service
tier: 1
owner: team-boutique
on_call: team-boutique-oncall
business: The whole store is unavailable while frontend is down.
scope:
  namespaces: ["online-boutique"]
last_reviewed: 2026-12-13
---

# frontend (Online Boutique)

## What it does
The web store that shoppers use. It calls every backend service to build each page.
Part of Online Boutique (ARCH-APP-003).

## Where it runs
| Namespace | Kind / name | Port |
|---|---|---|
| online-boutique | Deployment/frontend | HTTP 8080 |

## Depends on (it calls)
| Dependency | How it is configured | If it is down |
|---|---|---|
| productcatalogservice | `PRODUCT_CATALOG_SERVICE_ADDR` | no products shown |
| currencyservice | `CURRENCY_SERVICE_ADDR` | prices fail |
| cartservice | `CART_SERVICE_ADDR` | cart and add to cart fail |
| recommendationservice | `RECOMMENDATION_SERVICE_ADDR` | no recommendations |
| shippingservice | `SHIPPING_SERVICE_ADDR` | shipping quote fails |
| checkoutservice | `CHECKOUT_SERVICE_ADDR` | "Place order" fails |
| adservice | `AD_SERVICE_ADDR` | no ads |

## Used by (calls it)
| Caller | Impact if frontend is down |
|---|---|
| shoppers (through the route) | store unavailable |
| loadgenerator | synthetic traffic fails (no user impact) |

## Runbooks
- SOP-SVC-001 route unavailable · SOP-POD-004 not ready · SOP-POD-001 CrashLoopBackOff
