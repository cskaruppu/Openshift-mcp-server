---
id: SOP-XXX-000                  # unique, never reused
title: Short name of the problem # e.g. "Pod killed for running out of memory"
owner: team-name                 # who approves changes to this SOP
applies_to: []                   # signals / alerts it covers, e.g. [oomKilled], [crashLoop], [pvcFilling], [KubePodCrashLooping]
scope:
  clusters: ["*"]                # or ["cluster01", "cluster02-gpu"]
  namespaces: ["*"]              # or ["shop", "mlflow"]; exclude with "!openshift-*"
  openshift: ">=4.14"            # versions the commands were checked on
risk: low                        # low | medium | high
reversible: true                 # can every step be undone?
gitops: check                    # check | required | not-used — must the change go through Git / Argo CD?
last_reviewed: YYYY-MM-DD
review_every: 6 months
related: []                      # other SOP ids, ServiceNow KB numbers
access:
  level: internal                # public | internal (everyone signed in) | restricted | confidential
  namespaces: []                 # restricted/confidential: readers who may see these namespaces, e.g. [payments, "payments-*"]
  groups: []                     # optional: OpenShift groups that may read it, e.g. [payments-sre]
  # confidential also means the text never goes to an outside AI model (Private AI Factory only)
---

# {title}

## 1. Symptoms
What the alert or incident looks like. One or two lines per symptom.

- Alert / signal: `...`
- What users notice: ...

## 2. Confirm
Checks to run **before** changing anything, each with the result that confirms this SOP applies.

1. **Check:** `oc get pod -n {namespace} -l app={workload}`
   **Expect:** ...
   **Why:** one sentence.

## 3. Fix
Numbered steps. One command per step, then the expected result and how to verify it.

1. **Step:** short name
   **Command:** `oc ... -n {namespace} {kind}/{workload}`
   **Expect:** ...
   **Verify:** ...
   **Why:** one sentence.

## 4. Rollback
How to undo each fix step, in reverse order.

1. Undo step N: `...`

## 5. When not to do this
Cases where this SOP must not be followed, and what to do instead.

- If the workload is managed by Argo CD: change the Git repository, not the cluster.
- ...

## 6. Escalate to
- Team / on-call: ...
- When: e.g. the fix does not verify within 15 minutes, or it happens again within 24 h.

<!-- No passwords, tokens, keys or IP addresses in this document. Point to where they are kept. -->
