---
id: SOP-NET-001
title: Pods cannot reach a service, DNS or an external endpoint
owner: team-platform
applies_to: []
scope:
  clusters: ["*"]
  namespaces: ["*", "!kube-*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: required
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-SVC-001, SOP-POD-004]
---

# Pods cannot reach a service, DNS or an external endpoint

## 1. Symptoms
- Logs show `connection refused`, `connection timed out`, `no such host`, or `i/o timeout` to another service, a database or an external API.
- Readiness fails because a dependency cannot be reached.

## 2. Confirm
1. **Check:** whether the name resolves inside the pod
   **Command:** `oc exec {pod} -n {namespace} -- getent hosts {service}.{namespace}.svc.cluster.local`
   **Expect:** an address. No answer means DNS; continue with step 4.
   **Why:** separates name resolution from connectivity.

2. **Check:** whether the service answers from the pod
   **Command:** `oc exec {pod} -n {namespace} -- curl -sv --max-time 5 http://{service}.{namespace}.svc:<port>/`
   **Expect:** an HTTP response. A timeout points at a NetworkPolicy or egress rule; `connection refused` at the target having no ready endpoints.
   **Why:** tests the exact path the application uses.

3. **Check:** NetworkPolicies on both sides
   **Command:** `oc get networkpolicy -n {namespace}`
   **Expect:** a policy that allows ingress from the caller's namespace / labels on the target port.
   **Why:** with any policy in a namespace, traffic not explicitly allowed is dropped.

4. **Check:** cluster DNS (platform)
   **Command:** `oc get pods -n openshift-dns`
   **Expect:** all `dns-default` pods `Running`.
   **Why:** if cluster DNS is down, every name lookup fails.

5. **Check:** egress rules for external endpoints
   **Command:** `oc get egressfirewall -n {namespace}`
   **Expect:** a rule allowing the external host or CIDR, if an EgressFirewall exists.
   **Why:** an EgressFirewall blocks external traffic that is not listed.

## 3. Fix
1. **Step:** allow the caller in the target's NetworkPolicy (in Git)
   **Command:** `oc describe networkpolicy -n {namespace}`
   **Expect:** the policy to extend; add the caller's namespace / pod selector and port in Git and let Argo CD sync.
   **Verify:** the curl in Confirm 2 succeeds.
   **Why:** policies are part of the application's security design and must be reviewed.

2. **Step:** restore cluster DNS when its pods are not running
   **Command:** `oc get co dns`
   **Expect:** `Available=True`; otherwise follow SOP-CLU-003 for the dns operator.
   **Why:** DNS is a platform component managed by its operator.

3. **Step:** allow an external endpoint in the EgressFirewall (in Git, with security approval)
   **Command:** `oc get egressfirewall -n {namespace} -o yaml`
   **Expect:** the rule list; add the endpoint by DNS name where possible.
   **Why:** external access is a security decision, not an incident shortcut.

## 4. Rollback
1. Undo step 1 or 3: revert the Git commit; Argo CD restores the previous policy.

## 5. When not to do this
- **Never delete a NetworkPolicy or EgressFirewall to "test"**: it opens the namespace to all traffic.
- **Many namespaces affected at once:** it is the platform (DNS, SDN, proxy) — escalate to the platform team.

## 6. Escalate to
- Team / on-call: the application owner (policies), team-platform-oncall (DNS, SDN, proxy), security (egress).
- When: DNS fails cluster-wide, or a Tier 1 service cannot reach its database for more than 5 minutes.
