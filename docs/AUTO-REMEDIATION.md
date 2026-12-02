# Zero-touch incident remediation

This builds on the incident orchestrator (AI Intelligence → approval inbox). Detection, the ServiceNow ticket, the RCA, the dry run and the fix work as before. What is new is **policy**: it decides which fixes run without a person, where, and when, and what happens after a fix.

## Where to find it

| Place | What |
|---|---|
| AI Intelligence → Automation → **Auto-remediation** | Mode, fix types and trust, gates, scope, windows, safety limits, proposals, versions, kill switch, YAML |
| AI Intelligence → Incidents → **Auto-fixed** | Incidents the policy fixed, held, or (in Shadow) would have fixed. Each has Undo and a post-incident review draft |
| Approval inbox card | **Evidence**: causes tested, numbered evidence, changes, how the confidence was worked out, and "Was this RCA right?". Also the reason the fix is waiting for you |

## Evidence-based RCA

- Every fact gets an id: E (events), L (log lines), X (exit codes), R (limits), M (metric trends), C (changes), N (node), S (scheduling/quota) and G (business impact from namespace labels).
- The likely causes for the signal are each tested against that evidence and marked confirmed, ruled out or unknown.
- The AI must cite evidence ids. Claims the evidence doesn't support are removed.
- Confidence is computed from what agrees, not from what the model says about itself:
  - causes confirmed;
  - a change on the workload shortly before;
  - a matching past incident;
  - the share of claims verified.
- "Was this RCA right?" feeds the RCA accuracy figure (`GET /api/intelligence/rca-accuracy`).

## Policy

| Item | Default |
|---|---|
| Mode | **Shadow**. Off: nothing runs on its own. Shadow: decisions are recorded but nothing runs. On: fixes at the Auto level run |
| Restart / Roll back | Suggest |
| Raise memory | Shadow; at most ×2, up to 2 GiB |
| Expand volume | Disabled (it can't be shrunk back) |
| Scope | Namespaces labelled `tcs.com/auto-remediate=true`. Never system namespaces, PCI/restricted data (`tcs.com/data-class`), or Tier 1 (`tcs.com/tier=1`) |
| Windows | Low risk: any time. Medium risk: Mon–Fri 08:00–20:00. Freezes block everything |
| Safety | 10 fixes per hour per cluster. Stop after 2 rollbacks in 24 h. RCA confidence ≥ 80 with claims verified. No repeat fix on the same workload within 24 h. Hold steady for 120 s after the fix |

**Trust ladder (Shadow → Suggest → Auto).** After 10 verified runs in a row the fix type is marked ready to promote; a person proposes the promotion. An automatic rollback moves the fix type down one level at once, and a new version is recorded.

**Changes need two people.** Every change is a proposal, and the person who proposed it cannot approve it. Every version is kept. Export with `GET /api/intelligence/auto-remediation/policy.yaml`. Set `AUTO_REMEDIATION_POLICY_REPO` (plus `GITHUB_TOKEN` or `GITLAB_TOKEN`) and each proposal is also opened as a pull request. The default path is `policies/auto-remediation.yaml`; change it with `AUTO_REMEDIATION_POLICY_PATH`.

**Single approver (optional).** To let one admin switch Off / Shadow / On (and change anything else in the policy) at once without a second approver, set this on the hub:

```bash
oc -n openshift-mcp set env deploy/agentic-ai-control-plane AUTO_REMEDIATION_SINGLE_APPROVER=true
# back to two people:
oc -n openshift-mcp set env deploy/agentic-ai-control-plane AUTO_REMEDIATION_SINGLE_APPROVER-
```

Each change is still a new version in the history (marked "single approver") and in the audit trail.

**Kill switch.** "Stop all automatic fixes" sets the mode to Off immediately. It needs the operator role, not a second approver.

**SLO check (optional).** Add `slo: { <namespace>: { errorRateQuery: "<PromQL>", objectivePct: 99.9 } }` to the policy. A burning error budget holds the fix, and the error rate is checked again after the fix.

## After an automatic fix

1. Hold steady (`stabilitySeconds`), then compare restarts, pod states and the SLO error rate.
2. If the check fails, the fix is reverted automatically from the change ledger, the incident is marked rolled back, and the fix type is demoted.
3. If it passes, the fix is recorded as verified. If Argo CD manages the workload, a Git change is opened so the next sync doesn't undo the fix. Without a Git token, the change to make by hand is noted on the ticket.
4. Teams/Slack get a message (fixed, rolled back, or held) with buttons that open the incident.
5. A post-incident review draft is available as Markdown at `GET /api/intelligence/incident-sessions/:id/review`.

## Turning it on safely

1. Leave the mode on **Shadow** for a week or two. Watch "would have run" in Auto-fixed and Recent decisions.
2. Label the namespaces you're happy with: `oc label ns shop tcs.com/auto-remediate=true`.
3. Propose mode **On**, and promote Restart to **Auto**. A second admin approves.
4. Promote other fix types as they reach 10 verified runs.

## Revert

Set the mode to Off (or use the kill switch). Nothing then runs without approval, and the inbox works exactly as before. To remove the feature from the code: `git revert` the commits "Auto-remediation policy and zero-touch runs" and "Auto-remediation screens".
