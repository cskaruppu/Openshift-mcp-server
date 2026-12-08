---
service: mlflow-server
tier: 2
owner: team-data
on_call: team-data-oncall
business: Data scientists cannot record or compare training runs; training pipelines that log to MLflow fail.
last_reviewed: 2026-12-08
---

# mlflow-server

## What it does
Tracks machine-learning experiments: parameters, metrics and model files for every training run.
Training pipelines and notebooks write to it; the model registry reads from it.

## Where it runs
| Cluster | Namespace | Kind / name | GitOps repository and path |
|---|---|---|---|
| cluster02-gpu | mlflow | Deployment/mlflow-server | git@git.example:data/mlflow-deploy.git · overlays/prod |

## Depends on (it calls)
| Dependency | Type | How it is configured | If it is down |
|---|---|---|---|
| mlflow-db | PostgreSQL | env `MLFLOW_BACKEND_STORE_URI` | runs cannot be recorded |
| model artefact store | object storage (S3 API) | env `MLFLOW_S3_ENDPOINT_URL` | model files cannot be saved |

## Used by (calls it)
| Caller | Impact if this service is down |
|---|---|
| training pipelines (namespace ml) | runs fail when they try to log |
| notebooks (namespace ml) | experiments not recorded |

## Normal behaviour
- Memory: usual 300 Mi, peak 540 Mi (when large experiment lists are opened)
- CPU: usual 0.2 core, peak 1 core
- Busy hours: 09:00–19:00; nightly training 01:00–04:00
- Expected restarts: none

## Service levels
- Availability target: 99.5 %
- Change window: weekdays 18:00–20:00
- Recovery: RTO 1 h, RPO 15 min (database backups)

## Runbooks
- SOP-OCP-014: Pod killed for running out of memory
