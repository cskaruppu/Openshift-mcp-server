# Trusted certificate for the console ("Not secure" in the browser)

The console Route (`mcp-dashboard-openshift-mcp.apps.<cluster-domain>`) uses the
cluster's default ingress certificate. On lab clusters that certificate is
self-signed, so browsers show **Not secure**. Fix it once, with one of these.

## Option 1 — a certificate for the whole apps domain (recommended)

Replaces the default certificate for every Route on the cluster.

1. Get a wildcard certificate for `*.apps.<cluster-domain>` from your company CA
   (or a public CA if the domain is public). You need `tls.crt` (with the full
   chain) and `tls.key`.
2. Apply it:
   ```bash
   oc create secret tls apps-cert -n openshift-ingress \
     --cert=tls.crt --key=tls.key
   oc patch ingresscontroller/default -n openshift-ingress-operator --type=merge \
     -p '{"spec":{"defaultCertificate":{"name":"apps-cert"}}}'
   ```
3. If the CA is internal, make sure laptops trust it (company devices usually do;
   otherwise install the CA's root certificate once).

## Option 2 — only the console Route

```bash
oc -n openshift-mcp patch route mcp-dashboard --type=merge -p "$(cat <<EOF
{"spec":{"tls":{"termination":"edge","insecureEdgeTerminationPolicy":"Redirect",
"certificate":$(jq -Rs . < tls.crt),"key":$(jq -Rs . < tls.key),"caCertificate":$(jq -Rs . < ca.crt)}}}
EOF
)"
```
(Use the name of the console Route in your installation: `oc -n openshift-mcp get routes`.)

## Option 3 — cert-manager

With the cert-manager Operator and a ClusterIssuer for your CA, request a
`Certificate` for the console host and reference its Secret from the Route
(the OpenShift Routes support for cert-manager), so it renews by itself.

## Check

Open the console in a new browser window: the address bar shows a padlock and
no **Not secure** label. `curl -v https://<console-host>` shows the new issuer.
