---
id: ARCH-APP-001
type: architecture
title: Online store (shop) — application architecture
owner: team-shop
services: [frontend, checkout, cart, redis-cart, catalog, postgres]
scope:
  clusters: ["cluster01"]
  namespaces: ["shop"]
tier: 1
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-001, SOP-POD-004, SOP-DEP-001, SOP-SVC-001, SOP-STO-001, SOP-NET-001, SOP-OCP-014]
---

# Online store (shop) — application architecture

## 1. Purpose
The customer-facing online store: browse the catalog, keep a cart, pay at checkout.
Tier 1 — every minute of checkout downtime is lost revenue. Runs in namespace `shop` on cluster01.

## 2. Diagram
```mermaid
flowchart LR
  U[Customers] --> R[Route shop.apps<br/>edge TLS]
  R --> FE[frontend<br/>Deployment x3]
  FE --> CO[checkout<br/>Deployment x3]
  FE --> CA[cart<br/>Deployment x2]
  FE --> CT[catalog<br/>Deployment x2]
  CA --> RC[(redis-cart<br/>StatefulSet x1)]
  CO --> PG[(postgres<br/>StatefulSet x1, PVC 50Gi)]
  CT --> PG
  CO --> PAY[[Payment provider API<br/>external, egress allowed]]
  CO --> CA
```

## 3. Components
| Component | Kind | Replicas / scaling | Depends on | If it fails, users see | SOP |
|---|---|---|---|---|---|
| frontend | Deployment | 3, HPA 3–8 on CPU, PDB minAvailable 2 | checkout, cart, catalog | the site is down (503) | SOP-SVC-001, SOP-POD-001 |
| checkout | Deployment | 3, PDB minAvailable 2 | cart, postgres, payment API | cannot pay; orders lost | SOP-POD-001, SOP-NET-001 |
| cart | Deployment | 2 | redis-cart | cart empties, cannot add items | SOP-POD-001 |
| redis-cart | StatefulSet | 1, PVC 5Gi | — | carts lost, checkout errors | SOP-POD-001, SOP-STO-001 |
| catalog | Deployment | 2 | postgres | no products shown | SOP-POD-004 |
| postgres | StatefulSet | 1, PVC 50Gi, nightly backup | — | checkout and catalog fail | SOP-STO-001, SOP-OCP-014 |

## 4. How it is deployed
- Git repository `shop-deploy`, path `overlays/prod`; Argo CD Application `shop` syncs automatically.
- **Every change goes through Git.** A change made only on the cluster is reverted at the next sync.
- Images are built by the CI pipeline and pinned by digest in Git.

## 5. Network and security
- NetworkPolicies: default deny in `shop`; allow router → frontend :8080; frontend → checkout, cart, catalog :8080; checkout, catalog → postgres :5432; cart → redis-cart :6379.
- EgressFirewall: only the payment provider's API host is allowed out.
- Secrets (database password, payment API key) come from the external secret store — never in Git or tickets.

## 6. Service levels
- Availability 99.9 % per month (checkout); p95 latency < 400 ms on `/checkout`.
- Peak: weekday evenings and sale events; change freeze during announced sales.

## 7. Failure modes
| Symptom | Likely cause | SOP |
|---|---|---|
| checkout CrashLoopBackOff right after a release | bad release | SOP-POD-001 (roll back), SOP-DEP-001 |
| checkout OOMKilled (exit 137) at peak | memory limit too low | SOP-OCP-014 |
| cart errors, redis-cart scaled to 0 or crashing | redis-cart not running | SOP-DEP-001, SOP-POD-001 |
| 503 on the route, pods running | readiness failing or Service selector | SOP-POD-004, SOP-SVC-001 |
| checkout times out to payment API | EgressFirewall / proxy | SOP-NET-001 |
| postgres volume above 85 % | data growth | SOP-STO-001 |
