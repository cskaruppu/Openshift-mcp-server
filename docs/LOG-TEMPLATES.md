# Log templates (Drain) — root cause evidence and SOP matching

Pod logs are mined into **templates** with the Drain algorithm (as in Drain3: fixed-depth parse
tree, similarity threshold 0.4, depth 4). Variable parts — IPs, IDs, UUIDs, numbers, emails,
key=value values, and placeholders left by secret masking — become `<*>`:

```
GetCartAsync called with userId=8f1c…e2 failed after 5003 ms
→ GetCartAsync called with userId=<*> failed after <*> ms
```

## Root cause evidence (incident → Root cause → Evidence → Log patterns)
For the incident's workload (up to 4 pods, 2 containers, current and previous instance, last
30–60 min, 3,000 lines each) the templates are compared with
- the same logs **before** the incident started, and
- the workload's stored **baseline** (per cluster, last 7 days, `logtpl:<cluster>|<ns>/<workload>`).

Templates that are **new** or **surging** (≥5× the usual rate, ≥20 lines) become numbered
evidence `P1…` with their first-seen time, so the order in which errors started is visible to
the root cause engine and the model. Only templates and counts reach a model, never raw lines.
Only the healthy part (before the incident) updates the baseline.

## SOP matching — the third retrieval signal
SOPs carry **log signatures**:
- **written**: log lines pasted in the SOP's *Symptoms* section (a code block) are mined on sync;
- **learned**: after a verified fix of the SOP, the incident's new templates are **proposed**; a
  person approves them (SOP library → document → Log signatures). Reject / remove / restore too.

During fix planning, signatures that match the incident's new/surging templates rank the SOP in a
third list fused with keywords (BM25) and meaning (embeddings, kNN) by Reciprocal Rank Fusion. An
exact template match makes the match strong. The Fix tab shows **How the SOP was found**; the
Needs you card shows "✓ matched by log signature".

Guardrails: templates seen in ≥3 healthy workloads of the cluster are never used as signatures;
a match raises confidence but never replaces the SOP's own checks; baselines are per cluster.
