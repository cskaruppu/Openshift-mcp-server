---
id: ob-checkoutservice
service: checkoutservice
type: service
tier: 1
owner: team-boutique
on_call: team-boutique-oncall
business: No orders can be placed while checkoutservice is down; this is the revenue path.
scope:
  namespaces: ["online-boutique"]
last_reviewed: 2026-12-13
---

# checkoutservice (Online Boutique)

## What it does
Places the order: reads the cart, prices it, charges the card, arranges shipping and sends the confirmation.
Part of Online Boutique (ARCH-APP-003).

## Where it runs
| Namespace | Kind / name | Port |
|---|---|---|
| online-boutique | Deployment/checkoutservice | gRPC 5050 |

## Depends on (it calls)
| Dependency | How it is configured | If it is down |
|---|---|---|
| cartservice | `CART_SERVICE_ADDR=cartservice:7070` | cart cannot be read; order fails |
| productcatalogservice | `PRODUCT_CATALOG_SERVICE_ADDR=productcatalogservice:3550` | products cannot be priced; order fails |
| currencyservice | `CURRENCY_SERVICE_ADDR=currencyservice:7000` | prices cannot be converted; order fails |
| shippingservice | `SHIPPING_SERVICE_ADDR=shippingservice:50051` | shipping cannot be arranged; order fails |
| paymentservice | `PAYMENT_SERVICE_ADDR=paymentservice:50051` | card cannot be charged; order fails |
| emailservice | `EMAIL_SERVICE_ADDR=emailservice:5000` | no confirmation email; order still succeeds |

## Used by (calls it)
| Caller | Impact if checkoutservice is down |
|---|---|
| frontend | "Place order" fails; browsing still works |

## Runbooks
- SOP-POD-001 CrashLoopBackOff · SOP-NET-001 cannot reach a service · SOP-OCP-014 OOMKilled
