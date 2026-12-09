---
id: SOP-SVC-001
title: Service or Route unavailable (503, no endpoints, TLS errors)
owner: team-platform
applies_to: []
scope:
  clusters: ["*"]
  namespaces: ["*", "!kube-*"]
  openshift: ">=4.14"
risk: low
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-POD-004, SOP-NET-001, SOP-CLU-004]
---

# Service or Route unavailable (503, no endpoints, TLS errors)

## 1. Symptoms
- Users get `503 Service Unavailable` ("Application is not available") from the router, connection timeouts, or certificate errors.
- Error rate on the route rises; pods may look healthy.

## 2. Confirm
1. **Check:** whether the Service has endpoints
   **Command:** `oc get endpoints {service} -n {namespace}`
   **Expect:** one or more `IP:port` entries. Empty means no ready pod matches the Service.
   **Why:** the router sends traffic only to ready endpoints of the Service.

2. **Check:** the Service selector against the pod labels
   **Command:** `oc get service {service} -n {namespace} -o jsonpath='{.spec.selector} {.spec.ports}'`
   **Expect:** a selector that matches the pods' labels (`oc get pod -n {namespace} --show-labels`) and a `targetPort` the container listens on.
   **Why:** a label or port mismatch leaves the Service with no endpoints even when pods run.

3. **Check:** the Route and its TLS settings
   **Command:** `oc describe route {service} -n {namespace}`
   **Expect:** the Service name, target port and TLS termination (`edge`, `reencrypt`, `passthrough`) as designed; `Admitted` by the router.
   **Why:** a Route pointing at the wrong Service or port, or with the wrong termination, fails at the router.

4. **Check:** the router's view (platform)
   **Command:** `oc logs -n openshift-ingress deployment/router-default --tail=100`
   **Expect:** no errors for this Route.
   **Why:** separates an application problem from an ingress problem.

## 3. Fix
1. **Step:** make pods ready when endpoints are empty because of failing readiness
   **Command:** `oc get pod -n {namespace} -l app={workload}`
   **Expect:** pods `0/1` ready → follow SOP-POD-004.
   **Why:** endpoints appear as soon as pods become ready.

2. **Step:** correct the Service selector or target port (mismatch found in Confirm 2)
   **Command:** `oc patch service {service} -n {namespace} --type=merge -p '{"spec":{"selector":{"app":"{workload}"}}}'`
   **Expect:** endpoints appear.
   **Verify:** `oc get endpoints {service} -n {namespace}` lists pod IPs.
   **Why:** the Service only finds pods whose labels match its selector.

3. **Step:** renew an expired or wrong certificate (TLS errors)
   **Command:** `oc get secret -n {namespace}`
   **Expect:** the certificate secret used by the Route; renew it as in SOP-CLU-004.
   **Why:** clients reject the connection until the certificate is valid.

## 4. Rollback
1. Undo step 2: re-apply the previous Service from Git, or `oc apply -f <previous-service.yaml> -n {namespace}`.

## 5. When not to do this
- **Managed by Argo CD:** change the Service or Route in Git; a cluster-only patch is reverted at the next sync.
- **Every route on the cluster fails:** it is the router or ingress, not this application — follow ARCH-PLAT-001 and escalate to the platform team.

## 6. Escalate to
- Team / on-call: the application owner (Service, Route, readiness), team-platform-oncall (router, ingress, certificates).
- When: a Tier 1 route returns 503 for more than 5 minutes.
