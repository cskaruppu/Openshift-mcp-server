# Sample knowledge set

A ready-to-adapt set of SOPs and architecture documents for OpenShift. Copy the folders into
your own `ops-knowledge` repository, replace the sample names (shop, mlflow, cluster01, owners,
repositories) with yours, and connect the repository in **Settings → Integrations → Knowledge
sources**, or upload the files in **AI Intelligence → Automation → Playbooks & rules → SOP library**.

## What is here

| Folder | Documents |
|---|---|
| `sops/platform/` | Pod: CrashLoopBackOff (SOP-POD-001), ImagePullBackOff (SOP-POD-002), Pending (SOP-POD-003), not ready / probes (SOP-POD-004) · Deployment rollout / replicas (SOP-DEP-001) · Service / Route 503 (SOP-SVC-001) · Namespace quota, LimitRange, Terminating (SOP-NS-001) · PVC Pending / full (SOP-STO-001) · ConfigMap / Secret errors (SOP-CFG-001) · NetworkPolicy, DNS, egress (SOP-NET-001) · Init container failure (SOP-POD-005) · Pod stuck Terminating (SOP-POD-006) · Memory / OOMKilled incl. traffic spikes (SOP-OCP-014) · SCC / permission denied / CreateContainerError (SOP-SEC-001) · Volume mount failed / ContainerCreating (SOP-STO-002) · Job / CronJob failed (SOP-JOB-001) · Cluster: node NotReady (SOP-CLU-001), node pressure (SOP-CLU-002), cluster operator degraded (SOP-CLU-003), certificate expiry (SOP-CLU-004). |
| `architecture/` | ARCH-APP-001 online store (shop) · ARCH-APP-003 Online Boutique (12 microservices, namespace online-boutique) · ARCH-APP-002 ML platform (mlflow, training, notebooks) · ARCH-PLAT-001 OpenShift platform (hub, spokes, ingress, DNS, monitoring, GitOps, identity, storage, egress) |
| `services/` | Service cards: checkout, redis-cart (shop) · `online-boutique/`: frontend, cartservice, redis-cart, checkoutservice, productcatalogservice |
| `clusters/` | Cluster card: cluster01 |

## How an incident finds these documents

When a pod fails, the incident is matched against the whole library and the best passages are
used for the fix plan (Needs you → Fix, incident page → Fix):

1. **SOPs by alert** — an SOP whose `applies_to` lists the incident's signal (for example
   `crashLoop`, `oomKilled`, `configError`, `containerStartError`, `containerCreating`,
   `initFailure`, `podTerminating`, `jobFailed`, `nodeNotReady`, `pvcFilling`) ranks first. SOPs with an empty
   `applies_to` (Service/Route, network, quota, certificates) are found by meaning.
2. **Architecture by workload** — an architecture document whose `services:` lists the failing
   workload is pulled in ("architecture of this application"), so the plan sees what depends on
   what and what users lose.
3. **Service card by name** — the card whose `service:` is the failing workload ("service card of
   this workload"): owner, normal memory and CPU, dependencies, runbooks.
4. **Knowledge graph** — documents that mention the workload's callers or the services it calls
   are boosted, so a redis failure also finds the cart and checkout documents.
5. **Scope** — `scope.clusters`, `scope.namespaces` and `scope.openshift` keep a document away from
   clusters, namespaces or versions it was not written for.

At most three passages per document are used, so the SOP, the architecture and the service
card all reach the plan together.

## Diagrams must be text

The AI reads text. Draw diagrams in **Mermaid** inside the Markdown (as in `architecture/`):
GitHub, GitLab and the SOP library show them as diagrams, and the AI reads the boxes and arrows
as text. PNG, Visio or draw.io images are not read — if you have them, add a Mermaid version or
describe the flow in a table.

## Writing your own

- SOPs: `../sop-template.md` — front matter, the six numbered headings, one command per step,
  `{placeholders}` instead of real names.
- Architecture: front matter `type: architecture` and `services: [workload names]`, then purpose,
  Mermaid diagram, components table (kind, replicas, depends on, user impact, SOP), how it is
  deployed, network and security, service levels, failure modes → SOP.
- Service and cluster cards: `../service-card-template.md`, `../cluster-card-template.md`.
- No passwords, tokens, keys or IP addresses anywhere.
