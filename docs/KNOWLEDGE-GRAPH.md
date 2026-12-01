# Fleet knowledge graph

One map of how everything is connected across the fleet: nodes, pods,
services, Routes, storage, people, groups, roles, service accounts, models,
GPUs and vulnerabilities. Every agent reads the same map, so no two screens
disagree.

It is a **read-only copy**. The agent on each cluster rebuilds its cluster's
graph from the API; the cluster stays the source of truth, and anything that
changes a cluster still goes through the usual request, guardrails and
approval. Secret **contents** are never read: secret names come from the pods
that mount them.

## Where it shows up

| Where | What | Question it answers |
|---|---|---|
| Automation Hub → User & Access → **Access paths** | every route to a permission, across clusters | "Why does bob have cluster-admin?" — directly, through a group, or hidden: a pod running as a powerful service account, impersonation, role binding |
| Automation Hub → Ops Twin → *Drain a node / A node fails* | **Blast radius** under the result | node → workloads → services → applications → business service (tier) |
| Vulnerability Center → **Attack paths** | CVEs ranked by real exposure | which critical CVEs an attacker can reach from the internet, and which sensitive data they could get to |
| Automation Hub → VM Migration Agent → analysis → **Move groups** | waves from real traffic | which VMs must move together; blockers; outside systems |
| Private AI Factory → **AI-BOM** | AI bill of materials | each model's data, GPU nodes, serving, apps that call it; ISO/IEC 42001 and EU AI Act evidence; single points of failure |
| Automation Hub → **Knowledge graph** | status | per-cluster freshness, stores, read-only Cypher (Neo4j) |
| AI Chat and MCP clients | tools | `graph_blast_radius`, `graph_access_paths`, `graph_attack_paths`, `graph_ai_bom` |

## Labels that add business meaning

On a workload (pod template) or its namespace:

| Label | Example | Used by |
|---|---|---|
| `tcs.com/business-service` | `Checkout journey` | Blast radius |
| `tcs.com/tier` | `1` | Blast radius (risk), Tier 1 counts |
| `tcs.com/data-class` | `pci`, `pii`, `customer` (namespace) | Attack paths: what counts as sensitive data |
| `tcs.com/owner` | `Customer care` | Blast radius, AI-BOM |
| `tcs.com/uses-model` | `llama-31-8b,bge-m3` (app) | AI-BOM: which apps call which model |

On a KServe `InferenceService` (annotations), for the AI-BOM:
`tcs.com/model`, `tcs.com/model-version`, `tcs.com/licence`, `tcs.com/model-card`,
`tcs.com/training-data`, `tcs.com/data-sources` (`name@owner,…`),
`tcs.com/risk-class`, `tcs.com/human-oversight`.

Without labels the screens still work; they say what is missing.

## Move groups: traffic

vCenter does not record traffic between VMs. Paste or upload a CSV
`source,destination,bytes_per_day` exported from VMware NSX, Aria Operations
for Networks, or firewall logs. It is used for the calculation only and not
stored. VMs from the connected vCenter tell VMs apart from outside systems.

## Stores

| Store | When | Holds |
|---|---|---|
| Memory | always (hub) | the latest copy of each cluster |
| PostgreSQL | when the hub has its database | 48 copies per cluster: "what changed since it worked" (`GET /api/graph-fleet/changes?cluster=&since=`) |
| Neo4j | `NEO4J_URL` set on the hub | the whole fleet as one graph; read-only Cypher from the Knowledge graph page |

Each sync replaces a cluster's part entirely, so a store never keeps a link
the cluster no longer has. A cluster that cannot be reached keeps its last copy,
marked stale.

### Neo4j (optional)

```bash
DEPLOY_NEO4J=true ./deploy/dashboard/deploy.sh
```

Creates Secret `mcp-neo4j-auth` (random password, URL) and
`deploy/dashboard/manifests/neo4j.yaml` (Community Edition, 10 GiB volume, Bolt
only, reachable only from the control plane). The control plane picks up
`NEO4J_URL` / `NEO4J_PASSWORD` from the Secret on its next restart.

To use an existing Neo4j instead, set on the hub: `NEO4J_URL`
(`bolt://` or `neo4j+s://`), `NEO4J_USER`, `NEO4J_PASSWORD` (from a Secret),
optionally `NEO4J_DATABASE`.

**Licence:** Neo4j Community Edition is GPLv3 and single-instance. Clustering,
online backup and fine-grained security need Neo4j Enterprise (commercial).
Check the licence model before offering it to customers. Everything above works
without Neo4j.

## Settings

| Variable | Default | |
|---|---|---|
| `KNOWLEDGE_GRAPH` | `on` | `off` turns every part off (the screens say so) |
| `KNOWLEDGE_GRAPH_SYNC_MS` | `900000` | how often the hub pulls each cluster's graph (minimum 60 s) |

## Who sees what

Access paths, who-can and the raw graph export are for admins. Blast radius,
attack paths and the AI-BOM follow the normal read permission. Cypher on the
Knowledge graph page is read-only (writes and procedures are refused) and
admin-only.

## API

Per cluster (answered by that cluster's agent; add `?cluster=`):
`GET /api/graph`, `/api/graph/export`, `/api/graph/access?user=&verb=&resource=&namespace=`,
`/api/graph/who-can`, `/api/graph/hidden-admins`, `/api/graph/blast?node=`,
`/api/graph/attack-paths`, `/api/graph/ai-bom?model=`.

Fleet (hub): `GET /api/graph-fleet`, `POST /api/graph-fleet/sync`,
`GET /api/graph-fleet/access?user=…`, `GET /api/graph-fleet/changes`,
`POST /api/graph-fleet/move-groups` (`{ csv }` or `{ flows: [{src,dst,bytes}] }`),
`POST /api/graph-fleet/query` (`{ cypher }`, Neo4j only).

Agents on spoke clusters need the new image for `/api/graph/*`; an older agent
shows as "older version: redeploy it".

## Turning it off or removing it

- Off without a redeploy of code: set `KNOWLEDGE_GRAPH=off` on the hub and agents.
- Remove Neo4j: `oc -n openshift-mcp delete -f deploy/dashboard/manifests/neo4j.yaml`
  and `oc -n openshift-mcp delete secret mcp-neo4j-auth`, then restart the control plane.
- Remove the feature from the code: revert the three commits
  "Fleet knowledge graph: …", "Knowledge graph screens in the agents" and
  "Knowledge graph: Neo4j deployment and docs".
