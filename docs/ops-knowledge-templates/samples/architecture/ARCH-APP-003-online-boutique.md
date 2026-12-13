---
id: ARCH-APP-003
type: architecture
title: Online Boutique — e-commerce microservices architecture
owner: team-boutique
services: [frontend, cartservice, redis-cart, checkoutservice, productcatalogservice, currencyservice, paymentservice, shippingservice, emailservice, recommendationservice, adservice, loadgenerator]
scope:
  clusters: ["*"]
  namespaces: ["online-boutique"]
tier: 1
last_reviewed: 2026-12-13
review_every: 6 months
related: [SOP-POD-001, SOP-POD-002, SOP-POD-004, SOP-DEP-001, SOP-SVC-001, SOP-NET-001, SOP-OCP-014]
---

# Online Boutique — e-commerce microservices architecture

## 1. Purpose
Online Boutique is the demo e-commerce store: customers browse products, add them to a cart and check out.
It runs as 12 microservices in namespace `online-boutique`. Checkout is the revenue path: anything on it
(frontend, cartservice, redis-cart, checkoutservice, paymentservice) is tier 1.

## 2. Diagram
```mermaid
flowchart LR
  U[Customers] --> FE[frontend<br/>HTTP 8080]
  LG[loadgenerator<br/>synthetic traffic] --> FE
  FE --> PC[productcatalogservice<br/>gRPC 3550]
  FE --> CUR[currencyservice<br/>gRPC 7000]
  FE --> CART[cartservice<br/>gRPC 7070]
  FE --> REC[recommendationservice<br/>gRPC 8080]
  FE --> SHIP[shippingservice<br/>gRPC 50051]
  FE --> CO[checkoutservice<br/>gRPC 5050]
  FE --> AD[adservice<br/>gRPC 9555]
  CART --> RC[(redis-cart<br/>Redis 6379)]
  REC --> PC
  CO --> PC
  CO --> CUR
  CO --> CART
  CO --> SHIP
  CO --> PAY[paymentservice<br/>gRPC 50051]
  CO --> EM[emailservice<br/>gRPC 5000]
```

## 3. Components
| Component | Kind | Depends on | If it fails, users see | SOP |
|---|---|---|---|---|
| frontend | Deployment | productcatalog, currency, cart, recommendation, shipping, checkout, ad | the whole store is down | SOP-SVC-001, SOP-POD-001 |
| cartservice | Deployment | redis-cart | cannot add to cart; checkout fails | SOP-POD-001, SOP-OCP-014 |
| redis-cart | Deployment | — | carts lost; cartservice and checkout fail | SOP-POD-002, SOP-POD-001, SOP-DEP-001 |
| checkoutservice | Deployment | productcatalog, currency, cart, shipping, payment, email | cannot place orders | SOP-POD-001, SOP-NET-001 |
| productcatalogservice | Deployment | — | no products on the home page, checkout and recommendations fail | SOP-POD-001, SOP-POD-004 |
| currencyservice | Deployment | — | prices cannot be shown or converted | SOP-POD-001 |
| paymentservice | Deployment | — | checkout fails at payment; browsing still works | SOP-POD-001 |
| shippingservice | Deployment | — | shipping quote and checkout fail | SOP-POD-001 |
| emailservice | Deployment | — | no order confirmation email; orders still succeed | SOP-POD-001 |
| recommendationservice | Deployment | productcatalog | no recommendations; store still works | SOP-POD-001 |
| adservice | Deployment | — | no ads; store still works | SOP-POD-001 |
| loadgenerator | Deployment | frontend | synthetic traffic stops; no user impact | — |

## 4. How services find each other
- Each service is reached through a Kubernetes Service of the same name.
- Callers name their dependencies in environment variables, for example `CART_SERVICE_ADDR=cartservice:7070`
  on frontend and checkoutservice, and `REDIS_ADDR=redis-cart:6379` on cartservice. The knowledge graph reads
  these to draw the dependency map.

## 5. How it is deployed
- All 12 services are Deployments in namespace `online-boutique`, one replica each in the lab.
- Images come from the project's container registry; a wrong image name or tag stops the pod in ImagePullBackOff.
- redis-cart keeps carts in memory (no persistent volume): a restart empties carts, which is acceptable for the demo.

## 6. Failure modes
| Symptom | Likely cause | Impact | SOP |
|---|---|---|---|
| redis-cart in ImagePullBackOff after a change | wrong image name or tag | cartservice cannot reach Redis; add to cart and checkout fail | SOP-POD-002 (roll back the image) |
| cartservice CrashLoopBackOff | cannot reach redis-cart, or a bad release | cart and checkout fail | SOP-POD-001, then check redis-cart |
| cartservice or redis-cart OOMKilled (exit 137) | memory limit too low under load | carts lost, checkout errors | SOP-OCP-014 |
| productcatalogservice not ready | readiness probe failing | home page, checkout and recommendations fail | SOP-POD-004 |
| checkoutservice errors only at payment | paymentservice down | orders fail; browsing works | SOP-POD-001 |
| frontend 503 on the route, pods running | readiness or Service selector | store down | SOP-POD-004, SOP-SVC-001 |
| a service has 0 ready replicas | rollout stuck or pods not starting | depends on the service (table above) | SOP-DEP-001 |

## 7. Escalation
- Application owner: team-boutique.
- Platform issues (nodes, storage, network): platform on-call, per the cluster card.
