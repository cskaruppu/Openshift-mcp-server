# Bring your own templates — App Deployment Agent

The App Deployment Agent can build an application from **your platform team's
approved templates** (Helm charts, OpenShift Templates, Kustomize bases)
instead of its built-in manifest generator. The requirement document supplies
*what* (image, port, replicas, environment, resources, who calls whom). The
template decides *how*. The AI (or the deterministic table reader) only
fills **values the template's own schema declares**. It never writes YAML,
never adds an object or field the template does not render, and never changes
a security setting.

This is an extension of the existing agent, not a new one. Extraction, the
CIS / image / admission gate, the server-side dry run, deploy, the ServiceNow
change, verification and rollback are the same code paths.

Where it lives: **Automation Hub → App Deployment Agent → Deployments | Templates | Sources**.

## The flow

| Step | What happens | Where |
|---|---|---|
| 1. Catalog | Templates sync from Git at one commit. Every version is checked before use. | Templates tab |
| 2. Plan | Each tier is matched to an approved template. Values are filled from the document, each labelled with its source. | Deployments → "Match templates and fill values" |
| 3. Review | A person edits values, swaps a template, confirms assumptions. Every change is recorded with who made it. | Values review |
| 4. Validate | Values are checked against each template's schema in plain words. Render is refused until every tier is valid and every assumption is confirmed. | Validation panel |
| 5. Render | Offline and deterministic: same values → same objects → same fingerprint. | Render panel |
| 6. Gate | The rendered YAML goes through the existing CIS / image / admission checks and dry run. | Pre-deploy gate |
| 7. Deliver | **Apply now** (the agent's deploy, ServiceNow change, verification, rollback) **or** a **pull request** to the GitOps repository for Argo CD. | Deploy choice |

## Matching a tier to a template

The image beats the protocol, and the protocol beats the role:

- **Image:** `match.images` globs, e.g. `*redis*`.
- **Protocol:** gRPC or HTTP, read from the tier's protocol or its probes.
- **Role:** `frontend`, `app`, `database`, `job`…
- **Hard rules:**
  - a template declared `exposed: true/false` or `storage: true/false` never takes a tier that contradicts it;
  - a template that declares protocols never takes a tier that speaks a different one, or listens on nothing.

When nothing fits, the tier goes to the built-in generator, and the review
says why. The **namespace baseline** always comes from the built-in generator:
the Namespace, default-deny and DNS network policies, the document's
connectivity matrix, shared Secrets and ConfigMaps. Rendered pods get the
`app: <tier>` label so those rules apply. Nothing else is changed after render.

If two approved versions of a template exist, the newest stable release is
used. A pre-release (`3.5.0-rc1`) is never chosen over a stable release.

## Value sources (shown on every row)

| Source | Meaning |
|---|---|
| document | Read from the document's tables (deterministic) |
| AI extracted | Read from prose by the model (only when the document has no tables) |
| AI assumption | Not stated: a conservative default for the role. **Must be confirmed before render.** |
| assumption confirmed | Confirmed by a named reviewer; listed in the pull request |
| reviewer | Set by a person; recorded in the run history |
| template default | The template's own default; not committed |

Facts the document states that the template has no value for are listed as
"no place in this template". The template decides those.

## What makes a template approvable

The checks run on every sync:

1. **Structure:** it parses, has a semantic version, and has a values schema.
   - Helm: `values.schema.json` is required.
   - OpenShift Template: the schema is built from its parameters.
   - Kustomize: the schema is declared in `tcs-template.yaml`.
2. **Security lives in the template:** the schema exposes no security key
   (`securityContext`, `privileged`, `hostNetwork`, `runAsUser`, `capabilities`, …).
3. **Renders offline:**
   - Helm dependencies must be vendored under `charts/`;
   - Kustomize may not use remote bases or `helmCharts`;
   - every object must be namespaced and of a kind the agent deploys.
4. **Restricted SCC:** every pod passes OpenShift restricted-v2 / Pod Security "restricted".
5. **CIS:** the workload controls pass on the default render.

Approval states:

- **Policy approval** (`APP_TEMPLATE_APPROVAL=checks`, the default): a Git version that passes every check is approved automatically.
- **Reviewer approval** (`=reviewer`): every version waits for a reviewer.
- **Always waits for a reviewer:**
  - a version whose checks fail;
  - a pre-release;
  - a template uploaded by hand.

Only an administrator can approve a version whose checks failed. They must give a reason of at least 15 characters, and it is recorded as an exception.

If content changes under an unchanged version number, the digest catches it and the version goes back to Proposed.

A template removed from Git is kept as **Removed**, so past onboardings still say what built them.

## Template layout

Start from [`deploy/app-templates/`](../deploy/app-templates/). It holds two
Helm charts, a Redis chart, a PostgreSQL OpenShift Template and a Kustomize
CronJob base. All of them pass every check.

`tcs-template.yaml` is optional for Helm and OpenShift Templates and required for Kustomize:

```yaml
name: batch-job            # Kustomize only (Helm: Chart.yaml; OpenShift: metadata.name)
version: 1.3.0
owner: platform-team
match:
  roles: [job]             # frontend | app | database | job …
  protocols: []            # http | grpc
  images: []               # globs: "*redis*"
  exposed: false           # optional hard rule
values:                    # optional: map a value path to a document fact
  image.repository: imageRepository
kustomize:                 # Kustomize only
  image: app-image         # image name in the base replaced by values.image
  configMap: batch-config  # values.env merges into this generator
  namePrefix: true         # objects named <tier>-…
  bindings:                # other values → JSON patches
    - { value: schedule, target: { kind: CronJob, name: batch-job }, path: /spec/schedule }
schema: { … }              # Kustomize only: JSON Schema of the accepted values
```

**Document facts:**

- `fullname`, `image`, `imageRepository`, `imageTag`, `replicas`;
- `minReplicas` / `maxReplicas` / `autoscaling`;
- `port`, `env`, `secretEnv`, `passwordSecret`;
- `cpuRequest` / `cpuLimit` / `memoryRequest` / `memoryLimit`;
- `storageSize`, `storageClass`;
- `expose`, `hostname`;
- `callers` (tiers allowed in by the connectivity matrix);
- `namespace`, `partOf`.

**Conventional value paths:** without `values:`, these are found by name:

- `image` or `image.repository` + `image.tag`;
- `replicas` / `replicaCount`;
- `port` / `service.port`;
- `env`;
- `resources.requests.cpu` …;
- `persistence.size`;
- `route.enabled` / `route.host`;
- `networkPolicy.from`;
- `fullnameOverride`;
- OpenShift parameters `NAME`, `IMAGE`, `REPLICAS`, `MEMORY_LIMIT`, `VOLUME_CAPACITY` ….

## GitOps pull request

**Files in the pull request:**

- `apps/<app>/<tier>/values.yaml` for each Helm tier: the reviewed values only.
- `apps/<app>/manifests/<tier>.yaml` for OpenShift Template and Kustomize tiers and for built-in tiers: the rendered manifests.
- `apps/<app>/manifests/00-namespace-baseline.yaml`: the namespace baseline.
- `apps/<app>/argocd-application.yaml`, with:
  - one multi-source Application per Helm tier: the chart pinned to the **template commit** that was checked, plus values from the GitOps repository;
  - one directory Application for the rendered manifests.
- **Secrets are never committed.** The pull request lists them for your secret manager (External Secrets / Sealed Secrets).

**What the description carries:**

- the requirement document;
- the template per tier, with its commit;
- assumptions the reviewer confirmed;
- values the reviewer changed;
- validation findings fixed before render;
- CIS, restricted SCC and dry-run results;
- the ServiceNow change number.

**After it opens:**

- Pull-request status (open / merged / closed, CI) is followed every 5 minutes.
- Values cannot be changed while the pull request is open.
- The Argo CD destination is `name: <cluster>` for a managed cluster, or the in-cluster server for the hub.
- Argo CD syncs manually after merge unless "Argo CD syncs automatically" is set under Sources.

## Configuration

| Setting (Sources tab) | Environment default | Meaning |
|---|---|---|
| Template repository / branch / folder | `APP_TEMPLATES_REPO`, `APP_TEMPLATES_BRANCH`, `APP_TEMPLATES_PATH` | Where the templates are |
| Sync every N minutes | `APP_TEMPLATES_SYNC_MINUTES` (60) | 0 = manual |
| GitOps repository / branch / folder | `APP_GITOPS_REPO`, `APP_GITOPS_BRANCH`, `APP_GITOPS_PATH` (apps) | Where pull requests go |
| Argo CD namespace / project / auto-sync | `ARGOCD_NAMESPACE` (openshift-gitops), `ARGOCD_PROJECT` (default), `ARGOCD_AUTO_SYNC` | The generated Applications |
| Approval | `APP_TEMPLATE_APPROVAL` (`checks` \| `reviewer`) | See above |
| — | `APP_TEMPLATE_APPROVER_ROLE` (manage) | Who approves, rejects and retires |
| — | `HELM_BIN`, `KUSTOMIZE_BIN`, `APP_TEMPLATE_WORKDIR`, `APP_TEMPLATE_RENDER_TIMEOUT_MS` | Renderer overrides |

**Git tokens** are the same ones remediation pull requests use: `GITHUB_TOKEN` /
`GITLAB_TOKEN`, or `REMEDIATION_GIT_HOSTS` for self-hosted servers. They are
read from the server's Secret and never sent to the browser.

**Template tools:** the server image installs Helm 3.16.4 and Kustomize 5.5.0,
with pinned SHA-256 checksums. Where the build cannot reach get.helm.sh or
github.com, build with `TEMPLATE_TOOLS=false`
(`TEMPLATE_TOOLS=false ./deploy/dashboard/deploy.sh`). Helm and Kustomize
templates then stay Proposed with "not installed in this image".
OpenShift Templates need no tool.

## Roles

| Action | Role |
|---|---|
| View catalog, runs | any signed-in user |
| Sync, upload, plan, review, render, open a pull request | write (operator) |
| Approve / reject / retire / reopen a template | `APP_TEMPLATE_APPROVER_ROLE` (manage) |
| Approve a version whose checks failed | manage, with a reason |
| Change Sources | manage |

Every action is written to the audit trail.

## API

All routes are hub records (never proxied to a cluster). Run routes take `?cluster=`.

| Method | Path | |
|---|---|---|
| GET | `/api/app-templates` | Catalog, settings, tool versions |
| GET / PUT | `/api/app-templates/settings` | Sources |
| POST | `/api/app-templates/sync` | Sync from Git now |
| POST | `/api/app-templates/upload` | `{ yaml }` OpenShift Template or `{ tgz }` (base64 Helm chart) |
| GET | `/api/app-templates/t/<name@version>` | Detail: checks, schema, defaults, files, history |
| POST | `/api/app-templates/t/<id>/decision` | `{ decision: approve\|reject\|retire\|reopen, reason }` |
| POST | `/api/app-templates/t/<id>/recheck` | Run the checks again |
| POST | `/api/app-templates/plan` | `{ requirement, namespace, sourceName, sourceUrl }` → run `ONB-<year>-<nnnn>` |
| GET | `/api/app-templates/runs`, `/runs/<id>` | Runs of this cluster |
| POST | `/api/app-templates/runs/<id>/tier` | `{ tier, template?, set?, unset?, confirm? }` |
| POST | `/api/app-templates/runs/<id>/render` | → `{ run, manifests, yaml }` |
| POST | `/api/app-templates/runs/<id>/delivery` | `{ kind: dry-run\|applied, ok, deployId, changeRequest }` |
| POST / GET | `/api/app-templates/runs/<id>/pr` | Open the pull request / refresh its status |

## Limits, stated plainly

- **Helm:** templates render with `helm template --no-hooks --skip-tests`.
  - Hooks and test pods are not applied.
  - `lookup` returns nothing offline.
  - A chart that generates random values (`randAlphaNum`) gives new Secret
    values on each render. Fingerprints mask Secret data, but prefer
    `existingSecret` patterns, as `redis-cache` does.
- **OpenShift Templates:** processed in the server with `oc process` rules
  (`${P}`, `${{P}}`, `generate: expression`). Generated values appear only in
  Secrets, which are never stored in the run record or committed to Git.
- **Template sources:** the catalog reads Git through the GitHub / GitLab APIs
  (the same hosts as remediation pull requests). Other Git servers are not
  supported yet. Templates can also be uploaded by hand.
- **Delivery records:** a deploy through "Apply now" is recorded against the
  onboarding by the console. Deploys made outside the console are not linked
  to it.
