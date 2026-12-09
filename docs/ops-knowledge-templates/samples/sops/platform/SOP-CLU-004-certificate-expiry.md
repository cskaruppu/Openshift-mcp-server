---
id: SOP-CLU-004
title: Certificate expiring or expired (routes, ingress, application TLS)
owner: team-platform
applies_to: []
scope:
  clusters: ["*"]
  namespaces: ["*"]
  openshift: ">=4.14"
risk: medium
reversible: true
gitops: check
last_reviewed: 2026-12-09
review_every: 6 months
related: [SOP-SVC-001, SOP-CLU-003]
---

# Certificate expiring or expired (routes, ingress, application TLS)

## 1. Symptoms
- Users or clients get certificate errors (`certificate has expired`, `x509`), or a prediction says a certificate expires soon.
- Integrations calling the application fail TLS handshakes.

## 2. Confirm
1. **Check:** the expiry date of the certificate in a TLS secret
   **Command:** `oc get secret <tls-secret> -n {namespace} -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -noout -enddate -subject`
   **Expect:** `notAfter=` in the past or within 30 days, and the subject (host names).
   **Why:** confirms which certificate and when it expires.

2. **Check:** whether cert-manager manages it
   **Command:** `oc get certificate -n {namespace}`
   **Expect:** a Certificate resource for the secret, `READY=True`, and its renewal time.
   **Why:** managed certificates should renew themselves; a failed renewal is the real problem.

3. **Check:** the default ingress certificate (platform)
   **Command:** `oc get ingresscontroller default -n openshift-ingress-operator -o jsonpath='{.spec.defaultCertificate}'`
   **Expect:** the custom secret name, or empty for the cluster-generated certificate.
   **Why:** tells which secret the router serves for `*.apps` routes.

## 3. Fix
1. **Step:** renew a cert-manager certificate that did not renew
   **Command:** `oc describe certificate <certificate> -n {namespace}`
   **Expect:** the reason the issuer refused (DNS validation, issuer credentials, rate limit); fix it and cert-manager renews.
   **Verify:** Confirm 1 shows the new `notAfter`.
   **Why:** fixing the issuer keeps future renewals automatic.

2. **Step:** replace a manually managed certificate with the new one from the CA
   **Command:** `oc create secret tls <tls-secret> -n {namespace} --cert=<cert.pem> --key=<key.pem> --dry-run=client -o yaml`
   **Expect:** the Secret manifest; apply it (or commit it to the sealed / external secret store).
   **Verify:** the route serves the new certificate (`openssl s_client -connect <host>:443` shows the new dates).
   **Why:** the route or application picks up the new secret.

## 4. Rollback
1. Undo step 2: re-apply the previous secret from the secret store (only if it is still valid).

## 5. When not to do this
- **Never paste private keys into a ticket, chat or this document.**
- **Cluster internal certificates (API server, kubelet, etcd)** are rotated by OpenShift; if they fail, escalate (SOP-CLU-003) instead of replacing them by hand.

## 6. Escalate to
- Team / on-call: the certificate owner / PKI team, team-platform-oncall (ingress).
- When: a certificate for a Tier 1 route expires within 7 days without a renewal plan.
