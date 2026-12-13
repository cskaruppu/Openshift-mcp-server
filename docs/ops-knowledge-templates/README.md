# Ops knowledge templates

Starter kit for the SOPs and architecture documents that TCS Agentic AI reads when
it prepares a fix. Copy this folder into **your own Git repository** (for example
`ops-knowledge`). Do not keep your real SOPs in the product's repository — they are
specific to your organisation and change more often than the product.

> Status: the product does not read these documents yet. The SOP library
> (Administration → Integrations → Knowledge sources, and AI Intelligence →
> Automation → Playbooks & rules → SOP library) is the next build. Documents
> written in this format now are picked up as soon as it ships.

## What is here

| File | Use it for |
|---|---|
| `sop-template.md` | One SOP per problem (for example "pod killed for running out of memory") |
| `service-card-template.md` | One card per application: what it does, owner, dependencies, where it is deployed |
| `cluster-card-template.md` | One card per cluster: version, node pools, storage, network, windows |
| `CODEOWNERS.example` | Who reviews and approves changes to each folder |
| `examples/SOP-OCP-014-memory-limits.md` | A filled-in SOP |
| `examples/service-mlflow.md` | A filled-in service card |
| `samples/` | A full sample set (20 SOPs): pod (CrashLoopBackOff, ImagePullBackOff, Pending, not ready, init containers, stuck Terminating, OOMKilled incl. traffic spikes), config / Secret errors, SCC / permission denied, deployment, service / route, namespace, storage (PVC full, volume mount failed), jobs / CronJobs, network and cluster SOPs; application and platform architecture with Mermaid diagrams; service and cluster cards. See `samples/README.md`. SOP-OCP-014 is in both `examples/` and `samples/sops/platform/` |

## Suggested repository layout

```
ops-knowledge/
  sops/platform/          # cluster-wide problems (memory, storage, nodes, certificates)
  sops/apps/<app>/        # application-specific runbooks
  architecture/services/  # one service card per application
  architecture/platform/  # one cluster card per cluster
  templates/              # this folder
  CODEOWNERS
```

## Rules that make the AI's answers accurate

1. **One SOP per problem**, not one per system.
2. **Fill in the header (front matter).** `applies_to` is how an incident is matched
   to the SOP; `scope` stops an SOP being used where it does not apply.
3. **Keep the six headings** in every SOP: Symptoms · Confirm · Fix · Rollback ·
   When not to do this · Escalate to. Fixes quote them by section number.
4. **Use placeholders, not real names:** `{namespace}`, `{workload}`, `{kind}`,
   `{container}`, `{pvc}`, `{node}`. The product fills them in from the incident, and
   the SOP does not go out of date when something is renamed.
5. **Give each step one command, the expected result and how to verify it**, plus one
   sentence on *why*. The AI uses that sentence to judge whether the step fits.
6. **No passwords, tokens, keys or IP addresses.** Say where they are kept instead
   (for example `credentials: Vault path ops/redis`).
7. **Review on a schedule** (`last_reviewed`, `review_every`). The product will flag
   SOPs that no longer match the live cluster.

## Word, PDF and diagrams

- **Word (.docx) and PDF** files in the repository are read like Markdown. Word
  headings become sections; in PDFs, numbered lines ("2 Fix", "3.1 Size the
  limit") become sections. Markdown with the template header gives the most
  accurate matching.
- **Diagrams** (PNG, JPEG, GIF, WebP, SVG, draw.io) belong to a document when:
  - the Markdown references them: `![Request flow](ARCH-SHOP-flow.svg)` (the alt text becomes the caption);
  - they sit next to it with the same name: `ARCH-SHOP.md` + `ARCH-SHOP.png`, `ARCH-SHOP-flow.svg`;
  - they are in a folder named after it: `ARCH-SHOP/network.drawio`, or `diagrams/ARCH-SHOP_db.png`.
- Images inside Word files are picked up automatically.
- **Labels in SVG and draw.io diagrams are searchable** — a workload named only in
  a diagram still finds the document. Text inside PNG/JPEG images is not read, so
  give them alt text, or prefer SVG / draw.io / Mermaid.
- Up to 12 diagrams per document, 2 MB each. SVGs are cleaned (no scripts or
  links); diagram labels are checked for hidden AI instructions like any text.

```
architecture/
  ARCH-SHOP.md
  ARCH-SHOP-flow.svg          # next to it, same name
  ARCH-SHOP/network.drawio    # folder named after it
  checkout-architecture.docx  # Word, with its embedded diagrams
sops/
  payments-runbook.pdf
```

## Where documents live once the SOP library is built

| Source | Set up in | Stored |
|---|---|---|
| Your Git repository (recommended) | AI Intelligence → Automation → Playbooks & rules → SOP library → Sources (URL, branch, folder; read-only token in the cluster secret) | In your Git; the product keeps its search index and a copy of the diagrams |
| ServiceNow knowledge articles | SOP library → Sources, using the existing ServiceNow connection | In ServiceNow |
| Upload (Word, PDF, Markdown) and attached diagrams | SOP library → Upload documents; a document's page → Attach diagram | In the product database on the hub (namespace `openshift-mcp`), included in backups |
