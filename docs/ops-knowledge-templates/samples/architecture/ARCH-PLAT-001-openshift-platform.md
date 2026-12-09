---
id: ARCH-PLAT-001
type: architecture
title: OpenShift platform — hub, spokes and shared services
owner: team-platform
services: [router-default, dns-default, prometheus-k8s, alertmanager-main, openshift-gitops-server, image-registry, oauth-openshift]
scope:
  clusters: ["*"]
  namespaces: ["openshift-ingress", "openshift-dns", "openshift-monitoring", "openshift-gitops", "openshift-image-registry", "openshift-authentication"]
tier: 1
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-CLU-001, SOP-CLU-002, SOP-CLU-003, SOP-CLU-004, SOP-SVC-001, SOP-NET-001]
---

# OpenShift platform — hub, spokes and shared services

## 1. Purpose
The shared platform every application runs on: the hub cluster (management, TCS Agentic AI, GitOps)
and the spoke clusters (cluster01 for applications, cluster02-gpu for AI workloads).

## 2. Diagram
```mermaid
flowchart TB
  subgraph HUB[Hub cluster]
    AI[TCS Agentic AI<br/>ns openshift-mcp]
    GO[OpenShift GitOps<br/>Argo CD]
  end
  subgraph C1[cluster01 — applications]
    R1[router-default<br/>ns openshift-ingress] --> APPS[Application namespaces]
    MON1[Prometheus / Alertmanager<br/>ns openshift-monitoring]
    DNS1[dns-default]
  end
  subgraph C2[cluster02-gpu — AI workloads]
    GPU[GPU worker nodes<br/>NVIDIA GPU Operator, DCGM]
  end
  GIT[(Git repositories)] --> GO
  GO --> C1
  GO --> C2
  AI -. agents .-> C1
  AI -. agents .-> C2
  IDP[[Identity provider<br/>OAuth / LDAP]] --> C1
  APPS --> PROXY[[Egress proxy / firewall]] --> EXT[(External APIs)]
```

## 3. Platform components
| Component | Where | If it fails, users see | SOP |
|---|---|---|---|
| Ingress router (router-default) | openshift-ingress | every route returns 503 or times out | SOP-SVC-001, SOP-CLU-003 |
| Cluster DNS (dns-default) | openshift-dns | services cannot find each other | SOP-NET-001, SOP-CLU-003 |
| Monitoring (Prometheus, Alertmanager) | openshift-monitoring | no alerts, no predictions, no metrics | SOP-CLU-003 |
| OpenShift GitOps (Argo CD) | hub | deployments and fixes in Git are not applied | SOP-CLU-003 |
| Image registry | openshift-image-registry | builds and internal image pulls fail | SOP-POD-002 |
| Authentication (oauth-openshift) | openshift-authentication | nobody can log in to the console or oc | SOP-CLU-003, SOP-CLU-004 |
| Worker nodes | all clusters | pods evicted or Pending | SOP-CLU-001, SOP-CLU-002 |
| Storage (CSI drivers, storage classes) | all clusters | PVCs Pending, databases stop | SOP-STO-001 |

## 4. Storage classes
| Class | Backed by | Expandable | Used for |
|---|---|---|---|
| standard-csi (default) | block storage | yes | databases, application volumes |
| shared-nfs | NFS | no | shared files, notebooks |

## 5. Operations
- Upgrades: stable channel, monthly, Saturday 22:00–02:00; nodes reboot in order (check `oc get mcp`).
- Monitoring alerts go to Alertmanager → TCS Agentic AI → ServiceNow and Teams.
- Egress: application namespaces reach the internet only through the egress proxy and EgressFirewall rules.

## 6. Failure modes
| Symptom | Likely cause | SOP |
|---|---|---|
| every route 503 | router pods or ingress operator | SOP-CLU-003 (ingress), SOP-SVC-001 |
| name lookups fail everywhere | dns operator | SOP-CLU-003 (dns), SOP-NET-001 |
| several nodes NotReady | network, storage or hypervisor | SOP-CLU-001 (escalate) |
| logins fail | authentication operator or IdP certificate | SOP-CLU-003, SOP-CLU-004 |
