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
| Automation Hub → **Knowledge graph** → Explore | the whole fleet as one interactive graph | search anything, click to expand, facts about the selected thing; saved questions |
| Automation Hub → **Knowledge graph** → Ask the graph | plain English → read-only Cypher (Neo4j) | "Who has cluster-admin on any cluster?" — answer, graph, table and the query used |
| Automation Hub → **Knowledge graph** → Insights | graph algorithms over the fleet | single points of failure (incl. key people), app communities, shortest attack paths |
| Automation Hub → **Knowledge graph** → Status | freshness and stores | per cluster: synced, stale, error; Rebuild now |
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

### Neo4j (on by default)

`./deploy/dashboard/deploy.sh` builds the Neo4j image, pushes it to your
registry and deploys it on the hub, unless `DEPLOY_NEO4J=false`.

- Image: `deploy/neo4j/Containerfile`: the official Neo4j Community 5.26 image
  with the Graph Data Science plugin baked in (no internet needed in the
  cluster) and folders writable under OpenShift's random user id. Pushed as
  `NEO4J_IMAGE` (default `quay.io/karuppucs/mcp-neo4j:5.26`), like the other
  images. `NEO4J_GDS=false` builds it without the plugin;
  `NEO4J_GDS_VERSION` picks the plugin version (default 2.13.4, for Neo4j 5.26).
  If the plugin cannot be added the image is still built and Insights uses
  the built-in ranking.
- Cluster: Secret `mcp-neo4j-auth` (random password, URL) and
  `deploy/dashboard/manifests/neo4j.yaml` (10 GiB volume, Bolt only, reachable
  only from the control plane). The control plane is restarted when the Secret
  is new, to pick up `NEO4J_URL` / `NEO4J_PASSWORD`.
- Make the `mcp-neo4j` repository readable by the cluster the same way as the
  other images (public, or the same pull secret).

What needs Neo4j: **Ask the graph** and saved questions (Cypher), and GDS
PageRank. Explore, Insights and every agent screen work without it.

### Ask the graph and your AI model

The question, the graph's schema and the result rows (at most 30, for the
one-line answer) go to the AI model configured on the hub. To keep them on the
on-prem models, set `KG_ASK_PROVIDER=private` on the hub. Every generated query
is checked before it runs (no writes, no procedures, at most 200 rows,
10 seconds), runs in a read-only Neo4j session, is shown on screen and is
written to the audit trail.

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
| `DEPLOY_NEO4J` (deploy.sh) | `true` | deploy Neo4j on the hub |
| `NEO4J_GDS` (deploy.sh) | `true` | add the Graph Data Science plugin (needs internet at Neo4j start) |
| `KG_ASK_PROVIDER` | (hub default) | `private` sends Ask the graph to the on-prem models only |

## Who sees what

Access paths, who-can, the raw graph export and the Knowledge graph page
(Explore, Ask, Insights) are for admins: they show who holds what on every
cluster. Blast radius,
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
