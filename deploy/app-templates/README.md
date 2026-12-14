# Starter template repository

Approved application templates for the App Deployment Agent
(Automation Hub → App Deployment Agent → Templates). Copy this folder into
your platform team's Git repository, point **Sources** at it, and sync.

| Template | Type | Fits |
|---|---|---|
| `web-service` | Helm chart | HTTP tiers exposed through a Route (HPA, NetworkPolicy, PDB) |
| `grpc-service` | Helm chart | internal gRPC backends (gRPC probes, PDB) |
| `redis-cache` | Helm chart | images named `redis` (StatefulSet + PVC, no Route) |
| `openshift/postgres-statefulset.yaml` | OpenShift Template | images named `postgres` (generated credentials) |
| `batch-job` | Kustomize base | `job` tiers (CronJob) |

Rules every template here follows (the catalog checks them on every sync):

- a **values schema** with `additionalProperties: false` — the AI can set only what is declared;
- **no security setting in values** — the restricted security context is fixed in the template;
- every pod passes **restricted-v2 / Pod Security "restricted"** and the CIS workload controls;
- **renders offline** — Helm dependencies vendored under `charts/`, no remote Kustomize bases.

`tcs-template.yaml` (optional for Helm and OpenShift Templates, required for
Kustomize) says which tiers a template fits and who owns it. See
`docs/APP-TEMPLATES.md`.
