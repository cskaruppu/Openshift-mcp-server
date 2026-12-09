---
id: ARCH-APP-002
type: architecture
title: ML platform (MLflow, training, notebooks) — application architecture
owner: team-data
services: [mlflow-server, mlflow-db, trainer, notebook]
scope:
  clusters: ["cluster02-gpu"]
  namespaces: ["mlflow", "ml"]
tier: 2
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-OCP-014, SOP-POD-003, SOP-STO-001, SOP-NET-001]
---

# ML platform (MLflow, training, notebooks) — application architecture

## 1. Purpose
Experiment tracking (MLflow), GPU training jobs and data-science notebooks. Tier 2 — an outage stops
training and experiment logging but not customer traffic. Runs on the GPU cluster cluster02-gpu.

## 2. Diagram
```mermaid
flowchart LR
  DS[Data scientists] --> NB[notebook<br/>StatefulSet per user, ns ml]
  NB --> MS[mlflow-server<br/>Deployment x2, ns mlflow]
  TR[trainer<br/>Jobs on GPU nodes, ns ml] --> MS
  MS --> DB[(mlflow-db<br/>PostgreSQL StatefulSet, PVC 20Gi)]
  MS --> S3[[Object storage<br/>S3 API, model artefacts]]
  TR --> S3
  subgraph GPU[GPU worker nodes]
    TR
    NB
  end
```

## 3. Components
| Component | Kind | Replicas / scaling | Depends on | If it fails, users see | SOP |
|---|---|---|---|---|---|
| mlflow-server | Deployment | 2 | mlflow-db, object storage | runs cannot be logged; UI down | SOP-OCP-014, SOP-POD-001 |
| mlflow-db | StatefulSet | 1, PVC 20Gi | — | MLflow fails | SOP-STO-001 |
| trainer | Job (GPU) | per run | mlflow-server, object storage | training jobs fail or wait | SOP-POD-003 |
| notebook | StatefulSet | 1 per user | mlflow-server | notebook cannot start | SOP-POD-003 |

## 4. How it is deployed
- Git repository `mlflow-deploy`, Argo CD Application `mlflow`. Memory limits change in Git (Argo CD resets cluster-only changes).
- GPU jobs request `nvidia.com/gpu`; they wait in `Pending` when no GPU is free (SOP-POD-003).

## 5. Normal behaviour
- mlflow-server memory: usual 300 Mi, peak 540 Mi when large experiment lists are opened.
- Nightly training 01:00–04:00 uses most GPUs.

## 6. Failure modes
| Symptom | Likely cause | SOP |
|---|---|---|
| mlflow-server OOMKilled | limit below peak; Argo CD reset the limit | SOP-OCP-014 |
| trainer pods Pending | no free GPU or quota | SOP-POD-003, SOP-NS-001 |
| artefact upload errors | object storage unreachable | SOP-NET-001 |
| mlflow-db volume full | experiment growth | SOP-STO-001 |
