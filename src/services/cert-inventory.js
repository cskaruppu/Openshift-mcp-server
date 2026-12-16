// Certificate inventory for a cluster: where each certificate is used, who
// issued it, who manages it, and whether it is really a blocker.
//
// Managed by:
//   openshift      — the platform's own certificates (service CA, internal API
//                    server, signers): they rotate themselves, never a blocker
//   cert-manager   — renewed by cert-manager; a blocker only if renewal is not
//                    due before expiry or the Certificate is not Ready
//   external-secrets — pulled from a secret manager (Vault, CyberArk, AWS)
//   manual         — uploaded by hand: nobody renews it; procurement needed
//
// Read-only. `get(path)` is a cluster-aware GET.

import crypto from "node:crypto";

const items = (r) => (Array.isArray(r) ? r : r?.items || []);
const DAY = 86400000;

/** Parse the first certificate of a PEM bundle. */
export function parseCert(pem) {
  const m = String(pem || "").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!m) return null;
  try {
    const c = new crypto.X509Certificate(m[0]);
    const cn = (s) => (String(s || "").match(/CN=([^\n,]+)/) || [])[1] || null;
    const org = (s) => (String(s || "").match(/O=([^\n,]+)/) || [])[1] || null;
    const sans = String(c.subjectAltName || "").split(/,\s*/).map((x) => x.replace(/^DNS:/, "")).filter((x) => x && !/^IP Address:/.test(x));
    const key = c.publicKey;
    const kd = key?.asymmetricKeyDetails || {};
    return {
      subject: cn(c.subject) || c.subject, issuer: cn(c.issuer) || c.issuer, issuerOrg: org(c.issuer),
      sans, serial: c.serialNumber, notBefore: new Date(c.validFrom).toISOString(), notAfter: new Date(c.validTo).toISOString(),
      key: key ? `${String(key.asymmetricKeyType || "").toUpperCase()}${kd.modulusLength ? ` ${kd.modulusLength}` : kd.namedCurve ? ` ${kd.namedCurve}` : ""}` : null,
      selfSigned: c.issuer === c.subject, ca: !!c.ca,
    };
  } catch { return null; }
}

const b64 = (s) => (s ? Buffer.from(s, "base64").toString("utf8") : "");
const PLATFORM_ISSUER = /^(openshift-|kube-apiserver|kube-control-plane|kubelet-signer|ingress-operator@|service-ca|root-ca|admin-kubeconfig-signer|kube-csr-signer|aggregator-|etcd-|openshift-kube)/i;

/** Who looks after this certificate. */
export function ownerOf(secret, cert, { cmCerts = [], externalSecrets = [], usedAsDefaultIngress = false } = {}) {
  const md = secret.metadata || {};
  const ann = md.annotations || {}, lab = md.labels || {};
  const ns = md.namespace;
  const cmName = ann["cert-manager.io/certificate-name"];
  if (cmName) {
    const c = cmCerts.find((x) => x.metadata?.namespace === ns && x.metadata?.name === cmName);
    return { kind: "cert-manager", label: `cert-manager · ${ann["cert-manager.io/issuer-name"] || c?.spec?.issuerRef?.name || "issuer"}`, issuer: ann["cert-manager.io/issuer-name"] || c?.spec?.issuerRef?.name || null, issuerKind: ann["cert-manager.io/issuer-kind"] || c?.spec?.issuerRef?.kind || null, certificate: cmName, renewalTime: c?.status?.renewalTime || null, ready: c ? (c.status?.conditions || []).some((x) => x.type === "Ready" && x.status === "True") : null };
  }
  const es = (md.ownerReferences || []).find((o) => o.kind === "ExternalSecret") || (lab["reconcile.external-secrets.io/managed"] === "true" ? { name: lab["external-secrets.io/name"] || md.name } : null);
  if (es) {
    const e = externalSecrets.find((x) => x.metadata?.namespace === ns && x.metadata?.name === es.name);
    return { kind: "external-secrets", label: `External Secrets · ${e?.spec?.secretStoreRef?.name || "store"}`, externalSecret: es.name, store: e?.spec?.secretStoreRef?.name || null, storeKind: e?.spec?.secretStoreRef?.kind || null, refreshInterval: e?.spec?.refreshInterval || null };
  }
  const platformNs = /^(openshift-|kube-)/.test(ns || "");
  const platformMarkers = ann["auth.openshift.io/certificate-issuer"] || ann["service.beta.openshift.io/originating-service-name"] || ann["service.alpha.openshift.io/originating-service-name"] || ann["openshift.io/owning-component"];
  if (!usedAsDefaultIngress && (platformMarkers || (platformNs && cert && PLATFORM_ISSUER.test(cert.issuer || "")))) {
    return { kind: "openshift", label: "OpenShift — rotates itself", component: ann["openshift.io/owning-component"] || ann["auth.openshift.io/certificate-issuer"] || null };
  }
  const lastBy = (md.managedFields || []).slice().sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0))[0];
  return { kind: "manual", label: "uploaded by hand", lastChangedBy: lastBy?.manager || null, lastChangedAt: lastBy?.time || md.creationTimestamp || null };
}

/** Read the cluster's certificates. */
export async function collectCertData(get) {
  const safe = (p) => get(p).then(items).catch(() => []);
  const one = (p) => get(p).catch(() => null);
  const [secrets, ingressControllers, apiserver, routes, cmCerts, externalSecrets] = await Promise.all([
    safe("/api/v1/secrets?fieldSelector=type%3Dkubernetes.io%2Ftls"),
    safe("/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers"),
    one("/apis/config.openshift.io/v1/apiservers/cluster"),
    safe("/apis/route.openshift.io/v1/routes"),
    safe("/apis/cert-manager.io/v1/certificates"),
    safe("/apis/external-secrets.io/v1beta1/externalsecrets"),
  ]);
  return { secrets, ingressControllers, apiserver, routes, cmCerts, externalSecrets };
}

/**
 * Inventory. `windowAt` (ISO) is the planned upgrade window; a certificate is a
 * blocker if it expires within `blockDays` of it (default 14) and nobody will renew it in time.
 */
export function buildCertInventory(data, { now = Date.now(), windowAt = null, blockDays = 14, warnDays = 30 } = {}) {
  const { secrets = [], ingressControllers = [], apiserver = null, routes = [], cmCerts = [], externalSecrets = [] } = data;
  const ref = Math.max(now, windowAt ? Date.parse(windowAt) || now : now);
  const usage = new Map();
  const use = (ns, name, u) => { const k = `${ns}/${name}`; if (!usage.has(k)) usage.set(k, []); usage.get(k).push(u); };
  for (const ic of ingressControllers) {
    const n = ic.spec?.defaultCertificate?.name;
    const domain = ic.status?.domain || ic.spec?.domain || null;
    if (n) use("openshift-ingress", n, { kind: "ingress-default", label: `Ingress default${domain ? ` · *.${domain}` : ""}`, controller: ic.metadata?.name, host: domain ? `console-openshift-console.${domain}` : null, domain });
  }
  for (const nc of apiserver?.spec?.servingCerts?.namedCertificates || []) {
    const n = nc.servingCertificate?.name;
    if (n) use("openshift-config", n, { kind: "apiserver", label: `API server · ${(nc.names || []).join(", ") || "named"}`, host: nc.names?.[0] || null, names: nc.names || [] });
  }
  for (const r of routes) {
    const ext = r.spec?.tls?.externalCertificate?.name;
    if (ext) use(r.metadata.namespace, ext, { kind: "route", label: `Route ${r.metadata.name}`, route: r.metadata.name, host: r.spec?.host || null });
  }
  for (const c of cmCerts) {
    const sn = c.spec?.secretName;
    if (sn && !usage.has(`${c.metadata.namespace}/${sn}`)) use(c.metadata.namespace, sn, { kind: "secret", label: `cert-manager Certificate ${c.metadata.name}`, host: c.spec?.dnsNames?.[0] || null });
  }
  const out = [];
  const defaultIngress = new Set([...usage.entries()].filter(([, us]) => us.some((u) => u.kind === "ingress-default")).map(([k]) => k));
  for (const s of secrets) {
    const ns = s.metadata?.namespace, name = s.metadata?.name;
    const cert = parseCert(b64(s.data?.["tls.crt"]));
    if (!cert || cert.ca) continue;
    const owner = ownerOf(s, cert, { cmCerts, externalSecrets, usedAsDefaultIngress: defaultIngress.has(`${ns}/${name}`) });
    const used = usage.get(`${ns}/${name}`) || [];
    out.push(classify({ id: `secret:${ns}/${name}`, source: "secret", namespace: ns, name, cert, owner, used, ref, now, blockDays, warnDays }));
  }
  // Routes carrying their certificate inline (spec.tls.certificate).
  for (const r of routes) {
    const pem = r.spec?.tls?.certificate;
    if (!pem) continue;
    const cert = parseCert(pem);
    if (!cert || cert.ca) continue;
    out.push(classify({ id: `route:${r.metadata.namespace}/${r.metadata.name}`, source: "route", namespace: r.metadata.namespace, name: r.metadata.name, cert, owner: { kind: "manual", label: "inline in the Route" }, used: [{ kind: "route-inline", label: `Route ${r.metadata.name}`, route: r.metadata.name, host: r.spec?.host || null }], ref, now, blockDays, warnDays }));
  }
  const rank = { blocker: 0, warning: 1, ok: 2, platform: 3 };
  out.sort((a, b) => rank[a.status] - rank[b.status] || a.daysLeft - b.daysLeft);
  return {
    certs: out,
    blockers: out.filter((c) => c.status === "blocker"),
    warnings: out.filter((c) => c.status === "warning"),
    platform: out.filter((c) => c.owner.kind === "openshift").length,
    checked: out.length,
    certManager: cmCerts.length > 0 || null,
  };
}

function classify({ id, source, namespace, name, cert, owner, used, ref, now, blockDays, warnDays }) {
  const daysLeft = Math.floor((Date.parse(cert.notAfter) - now) / DAY);
  const daysAtWindow = Math.floor((Date.parse(cert.notAfter) - ref) / DAY);
  let status = "ok", why = null, action = null;
  if (owner.kind === "openshift") { status = "platform"; why = "OpenShift renews this certificate itself"; }
  else if (owner.kind === "cert-manager") {
    const renewsInTime = owner.renewalTime && Date.parse(owner.renewalTime) < Date.parse(cert.notAfter) && owner.ready !== false;
    if (daysAtWindow < blockDays && !renewsInTime) { status = "blocker"; why = owner.ready === false ? "cert-manager reports the Certificate is not Ready, so it is not renewing" : "no renewal is scheduled before it expires"; action = "renew-cert-manager"; }
    else if (daysAtWindow < warnDays) { status = "warning"; why = renewsInTime ? `cert-manager renews it ${owner.renewalTime.slice(0, 10)}` : "expires soon"; action = renewsInTime ? null : "renew-cert-manager"; }
  } else if (owner.kind === "external-secrets") {
    if (daysAtWindow < blockDays) { status = "blocker"; why = `the copy in ${owner.store || "the secret manager"} is about to expire — renew it there, then refresh`; action = "refresh-external-secret"; }
    else if (daysAtWindow < warnDays) { status = "warning"; why = "expires soon"; action = "refresh-external-secret"; }
  } else {
    if (daysAtWindow < blockDays) { status = "blocker"; why = "nobody renews it"; action = "procure"; }
    else if (daysAtWindow < warnDays) { status = "warning"; why = "nobody renews it; expires soon"; action = "procure"; }
  }
  if (daysLeft < 0 && owner.kind !== "openshift") { status = "blocker"; why = "already expired"; action = action || "procure"; }
  const publicIssuer = /digicert|sectigo|globalsign|let'?s encrypt|^r\d+$|^e\d+$|entrust|godaddy|amazon|google trust/i.test(`${cert.issuer} ${cert.issuerOrg || ""}`);
  return {
    id, source, namespace, name, ...cert, owner, used, daysLeft, daysAtWindow, status, why, action,
    publicIssuer, recommendation: recommendationFor({ owner, cert, publicIssuer, action }),
  };
}

function recommendationFor({ owner, cert, publicIssuer, action }) {
  if (owner.kind === "openshift") return null;
  if (action === "renew-cert-manager") return `Renew through cert-manager (${owner.issuer || "its issuer"}) now`;
  if (action === "refresh-external-secret") return `Renew it in ${owner.store || "the secret manager"}, then refresh the ExternalSecret`;
  if (action === "procure") {
    const from = cert.issuerOrg || cert.issuer || "the same issuer";
    return publicIssuer
      ? `Procure a new certificate from ${from} — the same issuer, so clients' trust is unchanged. Consider moving it to cert-manager afterwards so it renews itself.`
      : `Request a new certificate from ${from} (internal CA), or move it to a cert-manager issuer so it renews itself.`;
  }
  return null;
}
