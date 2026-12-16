// Certificate providers and requests: renew or procure a certificate, install
// it where it is used, and prove it with a TLS handshake.
//
// Providers (more than one at a time):
//   digicert   DigiCert CertCentral API v2 (DIGICERT_API_KEY, DIGICERT_ORG_ID)
//   cm-issuer  a cert-manager ClusterIssuer/Issuer on the cluster (ACME — Let's
//              Encrypt or DigiCert ACME —, internal CA, Vault, Venafi …);
//              found on the cluster, listed automatically
//   pki-team   a ServiceNow request to the PKI team with the CSR attached;
//              the certificate is uploaded here when they return it
// Plus two actions that need no provider: renew a cert-manager Certificate,
// and refresh an External Secrets copy.
//
// Safety: every request needs an approver (manage role) before anything is
// ordered or changed. The private key is generated here and written only to a
// Secret on the target cluster — never to a record, a log or a response.
// The previous certificate is kept for rollback.

import tls from "node:tls";
import { kvGet, kvSet } from "../utils/kv-store.js";
import { createKeyAndCsr, certMatchesKey, firstPem } from "./cert-csr.js";
import { parseCert } from "./cert-inventory.js";

const K = { providers: "cert:providers", requests: "cert:requests", req: (id) => `cert:request:${id}`, seq: "cert:seq" };
const ymd = (t = Date.now()) => new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

/* ───────────────────────────── providers ───────────────────────────── */

export function defaultProviders() {
  return {
    providers: [
      { id: "digicert", kind: "digicert", name: "DigiCert CertCentral", enabled: !!process.env.DIGICERT_API_KEY, product: process.env.DIGICERT_PRODUCT || "ssl_basic", wildcardProduct: process.env.DIGICERT_WILDCARD_PRODUCT || "ssl_wildcard", orgId: process.env.DIGICERT_ORG_ID || "", validityDays: 397, usedFor: "Public OV / wildcard" },
      { id: "pki-team", kind: "pki-team", name: "PKI team (ServiceNow)", enabled: true, assignmentGroup: process.env.CERT_PKI_GROUP || "", usedFor: "Anything not automated" },
    ],
    defaults: { public: "digicert", internal: "", unknown: "pki-team" },
  };
}

export async function getProviderSettings() {
  const saved = (await kvGet(K.providers)) || null;
  const base = defaultProviders();
  if (!saved) return base;
  const byId = new Map(base.providers.map((p) => [p.id, p]));
  for (const p of saved.providers || []) byId.set(p.id, { ...(byId.get(p.id) || {}), ...p });
  return { providers: [...byId.values()], defaults: { ...base.defaults, ...(saved.defaults || {}) } };
}

const PROVIDER_KEYS = { digicert: ["enabled", "product", "wildcardProduct", "orgId", "validityDays", "usedFor"], "pki-team": ["enabled", "assignmentGroup", "usedFor"] };
export async function saveProviderSettings(patch, by) {
  const cur = await getProviderSettings();
  const providers = cur.providers.map((p) => {
    const upd = (patch.providers || []).find((x) => x.id === p.id);
    if (!upd) return p;
    const out = { ...p };
    for (const k of PROVIDER_KEYS[p.kind] || []) if (upd[k] !== undefined) out[k] = k === "enabled" ? !!upd[k] : k === "validityDays" ? Math.max(1, Math.min(397, Number(upd[k]) || 397)) : String(upd[k]).slice(0, 120);
    return out;
  });
  const defaults = { ...cur.defaults, ...(patch.defaults || {}) };
  const next = { providers, defaults, updatedBy: by, updatedAt: new Date().toISOString() };
  await kvSet(K.providers, next);
  return next;
}

/** cert-manager issuers on this cluster, as providers. */
export async function discoverIssuers(get) {
  const items = (r) => (Array.isArray(r) ? r : r?.items || []);
  const list = [...items(await get("/apis/cert-manager.io/v1/clusterissuers").catch(() => [])).map((i) => ({ ...i, _scope: "ClusterIssuer" })), ...items(await get("/apis/cert-manager.io/v1/issuers").catch(() => [])).map((i) => ({ ...i, _scope: "Issuer" }))];
  return list.map((i) => {
    const s = i.spec || {};
    const type = s.acme ? (/digicert/i.test(s.acme.server || "") ? "DigiCert ACME" : /letsencrypt/i.test(s.acme.server || "") ? "Let's Encrypt" : "ACME") : s.ca ? "Internal CA" : s.vault ? "HashiCorp Vault PKI" : s.venafi ? "Venafi" : s.selfSigned ? "Self-signed" : "External issuer";
    const ready = (i.status?.conditions || []).find((c) => c.type === "Ready");
    return { id: `cm:${i._scope}:${i.metadata.namespace ? `${i.metadata.namespace}/` : ""}${i.metadata.name}`, kind: "cm-issuer", name: `cert-manager · ${i.metadata.name}`, issuerName: i.metadata.name, issuerKind: i._scope, namespace: i.metadata.namespace || null, type, ready: ready?.status === "True", message: ready?.status === "True" ? null : ready?.message || "not ready", selfSigned: !!s.selfSigned };
  });
}

/** Which provider to suggest for a certificate. */
export function suggestProvider(cert, settings, issuers = []) {
  const usable = settings.providers.filter((p) => p.enabled);
  const readyIssuers = issuers.filter((i) => i.ready && !i.selfSigned);
  if (cert.owner?.kind === "cert-manager") return { id: "renew-cert-manager", label: "Renew through cert-manager" };
  if (cert.owner?.kind === "external-secrets") return { id: "refresh-external-secret", label: "Refresh from the secret manager" };
  const pick = cert.publicIssuer ? settings.defaults.public : settings.defaults.internal;
  if (pick && (usable.some((p) => p.id === pick) || readyIssuers.some((i) => i.id === pick))) return { id: pick, label: (usable.find((p) => p.id === pick) || readyIssuers.find((i) => i.id === pick)).name };
  if (cert.publicIssuer && usable.some((p) => p.id === "digicert") && /digicert/i.test(`${cert.issuer} ${cert.issuerOrg}`)) return { id: "digicert", label: "DigiCert CertCentral" };
  const sameAcme = readyIssuers.find((i) => (cert.publicIssuer && /ACME|Let's Encrypt/.test(i.type)) || (!cert.publicIssuer && /Internal CA|Vault|Venafi/.test(i.type)));
  if (sameAcme) return { id: sameAcme.id, label: sameAcme.name };
  return { id: settings.defaults.unknown || "pki-team", label: "PKI team (ServiceNow)" };
}

/* ───────────────────────────── DigiCert ───────────────────────────── */

export function digicertClient({ apiKey = process.env.DIGICERT_API_KEY, base = process.env.DIGICERT_API_URL || "https://www.digicert.com/services/v2", fetchImpl = fetch } = {}) {
  const call = async (method, path, body, accept = "application/json") => {
    if (!apiKey) throw new Error("DigiCert is not connected — set DIGICERT_API_KEY in the server's secret");
    const r = await fetchImpl(`${base}${path}`, { method, headers: { "X-DC-DEVKEY": apiKey, "Content-Type": "application/json", Accept: accept }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    if (!r.ok) { let msg = text.slice(0, 300); try { msg = (JSON.parse(text).errors || []).map((e) => e.message).join("; ") || msg; } catch { /* text */ } throw new Error(`DigiCert ${method} ${path.split("?")[0]} → HTTP ${r.status}: ${msg}`); }
    return accept === "application/json" ? (text ? JSON.parse(text) : {}) : text;
  };
  return {
    test: () => call("GET", "/user/me"),
    order: ({ product, commonName, dnsNames, csr, orgId, validityDays = 397 }) => call("POST", `/order/certificate/${encodeURIComponent(product)}`, {
      certificate: { common_name: commonName, dns_names: dnsNames.filter((d) => d !== commonName), csr, signature_hash: "sha256", server_platform: { id: -1 } },
      organization: { id: Number(orgId) }, order_validity: { days: validityDays }, payment_method: "balance",
    }),
    status: (orderId) => call("GET", `/order/certificate/${encodeURIComponent(orderId)}`),
    download: (certId) => call("GET", `/certificate/${encodeURIComponent(certId)}/download/format/pem_all`, null, "*/*"),
  };
}

/* ───────────────────────────── requests ───────────────────────────── */

async function nextId() {
  const n = Number((await kvGet(K.seq)) || 0) + 1;
  await kvSet(K.seq, n);
  return `CRT-${new Date().getUTCFullYear()}-${String(n).padStart(4, "0")}`;
}
async function save(req) {
  req.updatedAt = new Date().toISOString();
  await kvSet(K.req(req.id), req);
  const idx = (await kvGet(K.requests)) || [];
  const row = { id: req.id, cluster: req.cluster, cert: `${req.target.namespace}/${req.target.name}`, provider: req.provider.name, status: req.status, requestedBy: req.requestedBy, createdAt: req.createdAt, updatedAt: req.updatedAt, assessmentId: req.assessmentId || null };
  await kvSet(K.requests, [row, ...idx.filter((r) => r.id !== req.id)].slice(0, 500));
  return req;
}
export async function getRequest(id) { return /^CRT-\d{4}-\d{4,}$/.test(String(id)) ? kvGet(K.req(id)) : null; }
export async function listRequests({ cluster } = {}) { return ((await kvGet(K.requests)) || []).filter((r) => !cluster || r.cluster === cluster); }
const step = (req, text, state = "done") => { req.steps = [...(req.steps || []), { at: new Date().toISOString(), text, state }]; };

/**
 * Ask for a renewal or a new certificate. Nothing is ordered or changed until
 * someone with the approver role approves it.
 */
export async function createRequest({ cluster, cert, providerId, by, assessmentId = null, settings, issuers = [] }) {
  if (!cert) throw new Error("Certificate not found on this cluster");
  if (cert.owner?.kind === "openshift") throw new Error("OpenShift renews this certificate itself — nothing to request");
  let provider;
  if (providerId === "renew-cert-manager" || providerId === "refresh-external-secret") provider = { id: providerId, kind: providerId, name: providerId === "renew-cert-manager" ? `cert-manager · ${cert.owner.issuer || "issuer"}` : `External Secrets · ${cert.owner.store || "store"}` };
  else provider = settings.providers.find((p) => p.id === providerId && p.enabled) || issuers.find((i) => i.id === providerId && i.ready);
  if (!provider) throw new Error(`Provider ${providerId} is not available`);
  if (provider.kind === "renew-cert-manager" && cert.owner?.kind !== "cert-manager") throw new Error("This certificate is not managed by cert-manager");
  if (provider.kind === "refresh-external-secret" && cert.owner?.kind !== "external-secrets") throw new Error("This certificate does not come from External Secrets");
  const req = {
    id: await nextId(), cluster, assessmentId, status: "awaiting_approval", requestedBy: by, createdAt: new Date().toISOString(),
    provider: { id: provider.id, kind: provider.kind, name: provider.name, ...(provider.kind === "cm-issuer" ? { issuerName: provider.issuerName, issuerKind: provider.issuerKind } : {}) },
    target: { id: cert.id, source: cert.source, namespace: cert.namespace, name: cert.name, used: cert.used, oldSerial: cert.serial, oldNotAfter: cert.notAfter, issuer: cert.issuer },
    request: { commonName: cert.subject && !/=/.test(cert.subject) ? cert.subject : cert.sans?.[0], dnsNames: cert.sans?.length ? cert.sans : [cert.subject].filter(Boolean), key: "RSA 2048", validityDays: provider.validityDays || 397 },
    steps: [],
  };
  step(req, `Requested by ${by} · ${provider.name}`);
  return save(req);
}

const pendingKeyName = (req) => `${req.target.name}-pending-${req.id.toLowerCase()}`.slice(0, 63);
const newSecretName = (req) => `${req.target.name.replace(/-\d{8}$/, "")}-${ymd()}`.slice(0, 63);

/**
 * Approve and start. deps = { k: { get, post, patch, put, del }, digicert, snow }.
 */
export async function approveRequest(id, { by, deps }) {
  const req = await getRequest(id);
  if (!req) throw Object.assign(new Error("Request not found"), { status: 404 });
  if (req.status !== "awaiting_approval") throw new Error(`Request is ${req.status}`);
  if (by === req.requestedBy && process.env.CERT_SELF_APPROVAL !== "true") throw Object.assign(new Error("A different person must approve (set CERT_SELF_APPROVAL=true to allow self-approval)"), { status: 403 });
  req.approvedBy = by; req.approvedAt = new Date().toISOString();
  step(req, `Approved by ${by}`);
  const { k } = deps;
  const ns = req.target.namespace;
  try {
    if (req.provider.kind === "renew-cert-manager") {
      const owner = await certificateOf(k, ns, req.target.name);
      if (!owner) throw new Error("The cert-manager Certificate for this Secret was not found");
      await k.patch(`/apis/cert-manager.io/v1/namespaces/${ns}/certificates/${owner}/status`, { status: { conditions: [{ type: "Issuing", status: "True", reason: "ManuallyTriggered", message: `Renewal requested by ${by} (${req.id})`, lastTransitionTime: new Date().toISOString() }] } }, "application/merge-patch+json");
      req.certificate = owner; req.status = "issuing";
      step(req, `cert-manager asked to renew Certificate ${owner}`);
    } else if (req.provider.kind === "refresh-external-secret") {
      const es = await externalSecretOf(k, ns, req.target.name);
      if (!es) throw new Error("The ExternalSecret for this Secret was not found");
      await k.patch(`/apis/external-secrets.io/v1beta1/namespaces/${ns}/externalsecrets/${es}`, { metadata: { annotations: { "force-sync": String(Date.now()) } } }, "application/merge-patch+json");
      req.externalSecret = es; req.status = "refreshing";
      step(req, `ExternalSecret ${es} refreshed from the secret manager`);
    } else if (req.provider.kind === "cm-issuer") {
      const name = newSecretName(req);
      await k.post(`/apis/cert-manager.io/v1/namespaces/${ns}/certificates`, {
        apiVersion: "cert-manager.io/v1", kind: "Certificate",
        metadata: { name, namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" }, annotations: { "tcs.io/cert-request": req.id } },
        spec: { secretName: name, commonName: req.request.commonName, dnsNames: req.request.dnsNames, privateKey: { algorithm: "RSA", size: 2048, rotationPolicy: "Always" }, issuerRef: { name: req.provider.issuerName, kind: req.provider.issuerKind, group: "cert-manager.io" } },
      });
      req.newSecret = name; req.certificate = name; req.status = "issuing";
      step(req, `cert-manager Certificate ${name} created with ${req.provider.name} — it renews itself from now on`);
    } else {
      // DigiCert or PKI team: key and CSR here, key straight to the cluster.
      const { keyPem, csrPem, dnsNames } = createKeyAndCsr({ subject: { CN: req.request.commonName }, dnsNames: req.request.dnsNames });
      await k.post(`/api/v1/namespaces/${ns}/secrets`, { apiVersion: "v1", kind: "Secret", type: "Opaque", metadata: { name: pendingKeyName(req), namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai", "tcs.io/cert-request": req.id.toLowerCase() } }, data: { "tls.key": b64(keyPem) } });
      req.csr = csrPem; req.request.dnsNames = dnsNames; req.pendingKeySecret = pendingKeyName(req);
      step(req, `Private key and CSR generated · key kept in Secret ${ns}/${req.pendingKeySecret}`);
      if (req.provider.kind === "digicert") {
        const s = await getProviderSettings();
        const p = s.providers.find((x) => x.id === "digicert") || {};
        const product = req.request.commonName.startsWith("*.") ? p.wildcardProduct || "ssl_wildcard" : p.product || "ssl_basic";
        const o = await deps.digicert.order({ product, commonName: req.request.commonName, dnsNames: req.request.dnsNames, csr: csrPem, orgId: p.orgId, validityDays: p.validityDays || 397 });
        req.order = { id: o.id, product, requestStatus: o.requests?.[0]?.status || null, certificateId: o.certificate_id || null };
        req.status = "ordered";
        step(req, `Ordered from DigiCert · order ${o.id}${o.requests?.[0]?.status === "pending" ? " · waiting for approval in CertCentral" : ""}`);
      } else {
        const ticket = deps.snow?.createIncident ? await deps.snow.createIncident({
          shortDescription: `Certificate request ${req.id}: ${req.request.commonName} (${req.cluster})`,
          description: `Please issue a certificate for ${req.request.dnsNames.join(", ")}.\nCurrent issuer: ${req.target.issuer}. Current expiry: ${req.target.oldNotAfter}.\nUsed by: ${(req.target.used || []).map((u) => u.label).join("; ") || req.target.namespace + "/" + req.target.name}.\nUpload the issued certificate (PEM) in TCS Agentic AI on request ${req.id}; it is installed with the key kept on the cluster.\n\n${csrPem}`,
          category: "request", urgency: "2", impact: "3", ...(deps.pkiGroup ? { assignmentGroup: deps.pkiGroup } : {}),
        }).catch((e) => ({ error: e.message })) : null;
        req.ticket = ticket?.number || ticket?.result?.number || null;
        req.status = "waiting_pki";
        step(req, req.ticket ? `Request ${req.ticket} sent to the PKI team with the CSR` : "CSR ready — ServiceNow is not connected; download the CSR and send it to the PKI team");
      }
    }
  } catch (e) {
    req.status = "failed"; req.error = e.message;
    step(req, `Failed: ${e.message}`, "failed");
  }
  return save(req);
}

async function certificateOf(k, ns, secretName) {
  const s = await k.get(`/api/v1/namespaces/${ns}/secrets/${secretName}`).catch(() => null);
  return s?.metadata?.annotations?.["cert-manager.io/certificate-name"] || null;
}
async function externalSecretOf(k, ns, secretName) {
  const s = await k.get(`/api/v1/namespaces/${ns}/secrets/${secretName}`).catch(() => null);
  return (s?.metadata?.ownerReferences || []).find((o) => o.kind === "ExternalSecret")?.name || s?.metadata?.labels?.["external-secrets.io/name"] || null;
}

/** Move a request on: poll the provider, install when issued, verify. */
export async function advanceRequest(id, { deps }) {
  const req = await getRequest(id);
  if (!req) throw Object.assign(new Error("Request not found"), { status: 404 });
  const { k } = deps;
  const ns = req.target.namespace;
  try {
    if (req.status === "ordered" && req.provider.kind === "digicert") {
      const o = await deps.digicert.status(req.order.id);
      req.order.status = o.status;
      if (o.status === "issued" && o.certificate?.id) {
        const pem = await deps.digicert.download(o.certificate.id);
        step(req, `Issued by DigiCert · certificate ${o.certificate.id}`);
        await installIssued(req, pem, deps);
      } else if (["rejected", "canceled", "revoked"].includes(o.status)) { req.status = "failed"; req.error = `DigiCert order ${o.status}`; step(req, `DigiCert order ${o.status}`, "failed"); }
    } else if (req.status === "issuing" && req.provider.kind === "cm-issuer") {
      const c = await k.get(`/apis/cert-manager.io/v1/namespaces/${ns}/certificates/${req.certificate}`).catch(() => null);
      if ((c?.status?.conditions || []).some((x) => x.type === "Ready" && x.status === "True")) {
        step(req, `cert-manager issued ${req.newSecret}`);
        await installIssued(req, null, deps, { secretReady: req.newSecret });
      }
    } else if (req.status === "verifying") {
      await verify(req, deps);
    } else if (["issuing", "refreshing"].includes(req.status)) {
      const s = await k.get(`/api/v1/namespaces/${ns}/secrets/${req.target.name}`).catch(() => null);
      const now = parseCert(Buffer.from(s?.data?.["tls.crt"] || "", "base64").toString("utf8"));
      if (now && now.serial !== req.target.oldSerial) {
        req.newSerial = now.serial; req.newNotAfter = now.notAfter;
        step(req, `New certificate in ${ns}/${req.target.name} · expires ${now.notAfter.slice(0, 10)}`);
        await verify(req, deps);
      }
    }
  } catch (e) { req.error = e.message; step(req, `Check failed: ${e.message}`, "failed"); }
  return save(req);
}

/** The PKI team returned the certificate: check it matches the key we kept, then install. */
export async function uploadIssued(id, pem, { deps }) {
  const req = await getRequest(id);
  if (!req) throw Object.assign(new Error("Request not found"), { status: 404 });
  if (req.status !== "waiting_pki") throw new Error(`Request is ${req.status}`);
  if (!firstPem(pem)) throw new Error("Paste the certificate in PEM format (-----BEGIN CERTIFICATE-----)");
  step(req, "Certificate uploaded");
  await installIssued(req, pem, deps);
  return save(req);
}

async function installIssued(req, pem, deps, { secretReady = null } = {}) {
  const { k } = deps;
  const ns = req.target.namespace;
  let secretName = secretReady;
  let issued;
  if (!secretReady) {
    const keySecret = await k.get(`/api/v1/namespaces/${ns}/secrets/${req.pendingKeySecret}`);
    const keyPem = Buffer.from(keySecret.data["tls.key"], "base64").toString("utf8");
    if (!certMatchesKey(pem, keyPem)) throw new Error("The certificate does not match the private key kept for this request");
    issued = parseCert(pem);
    secretName = newSecretName(req);
    await k.post(`/api/v1/namespaces/${ns}/secrets`, { apiVersion: "v1", kind: "Secret", type: "kubernetes.io/tls", metadata: { name: secretName, namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" }, annotations: { "tcs.io/cert-request": req.id, "tcs.io/replaces": req.target.name } }, data: { "tls.crt": b64(pem), "tls.key": b64(keyPem) } });
    await k.del(`/api/v1/namespaces/${ns}/secrets/${req.pendingKeySecret}`).catch(() => {});
  } else {
    const s = await k.get(`/api/v1/namespaces/${ns}/secrets/${secretName}`);
    issued = parseCert(Buffer.from(s.data["tls.crt"], "base64").toString("utf8"));
  }
  req.newSecret = secretName; req.newSerial = issued?.serial; req.newNotAfter = issued?.notAfter;
  const rollback = [];
  for (const u of req.target.used || []) {
    if (u.kind === "ingress-default") {
      await k.patch(`/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers/${u.controller || "default"}`, { spec: { defaultCertificate: { name: secretName } } }, "application/merge-patch+json");
      rollback.push({ kind: "ingress-default", controller: u.controller || "default", previous: req.target.name });
      step(req, `IngressController ${u.controller || "default"} now serves ${secretName} — the router reloads without downtime`);
    } else if (u.kind === "apiserver") {
      const api = await k.get("/apis/config.openshift.io/v1/apiservers/cluster");
      const named = (api.spec?.servingCerts?.namedCertificates || []).map((n) => (n.servingCertificate?.name === req.target.name ? { ...n, servingCertificate: { name: secretName } } : n));
      await k.patch("/apis/config.openshift.io/v1/apiservers/cluster", { spec: { servingCerts: { namedCertificates: named } } }, "application/merge-patch+json");
      rollback.push({ kind: "apiserver", previous: req.target.name });
      step(req, `API server named certificate points to ${secretName} — kube-apiserver rolls out on its own`);
    } else if (u.kind === "route") {
      await k.patch(`/apis/route.openshift.io/v1/namespaces/${ns}/routes/${u.route}`, { spec: { tls: { externalCertificate: { name: secretName } } } }, "application/merge-patch+json");
      rollback.push({ kind: "route", route: u.route, previous: req.target.name });
      step(req, `Route ${u.route} now uses ${secretName}`);
    } else if (u.kind === "route-inline" && pem) {
      const key = (await k.get(`/api/v1/namespaces/${ns}/secrets/${secretName}`)).data["tls.key"];
      await k.patch(`/apis/route.openshift.io/v1/namespaces/${ns}/routes/${u.route}`, { spec: { tls: { certificate: pem, key: Buffer.from(key, "base64").toString("utf8") } } }, "application/merge-patch+json");
      step(req, `Route ${u.route} updated with the new certificate`);
    }
  }
  if (!(req.target.used || []).length && req.target.source === "secret") {
    // Not referenced by name anywhere we can see: replace the Secret's content in place, keep a copy.
    const old = await k.get(`/api/v1/namespaces/${ns}/secrets/${req.target.name}`);
    const copy = `${req.target.name}-previous-${ymd()}`.slice(0, 63);
    await k.post(`/api/v1/namespaces/${ns}/secrets`, { apiVersion: "v1", kind: "Secret", type: old.type, metadata: { name: copy, namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" } }, data: old.data }).catch(() => {});
    const fresh = await k.get(`/api/v1/namespaces/${ns}/secrets/${secretName}`);
    await k.patch(`/api/v1/namespaces/${ns}/secrets/${req.target.name}`, { data: { "tls.crt": fresh.data["tls.crt"], "tls.key": fresh.data["tls.key"] } }, "application/merge-patch+json");
    rollback.push({ kind: "secret-copy", copy });
    step(req, `Secret ${ns}/${req.target.name} updated in place · previous copy kept as ${copy} · pods that read it on start need a rolling restart`);
  }
  req.rollback = rollback;
  req.status = "installed";
  await verify(req, deps);
}

/** TLS handshake to each host that uses the certificate. */
export function tlsProbe(host, { port = 443, timeoutMs = 6000 } = {}) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const c = s.getPeerCertificate();
      s.end();
      resolve({ ok: true, serial: String(c?.serialNumber || "").toUpperCase(), notAfter: c?.valid_to ? new Date(c.valid_to).toISOString() : null, issuer: c?.issuer?.CN || null });
    });
    s.on("error", (e) => resolve({ ok: false, error: e.code || e.message }));
    s.on("timeout", () => { s.destroy(); resolve({ ok: false, error: "timed out" }); });
  });
}

async function verify(req, deps) {
  const probe = deps.tlsProbe || tlsProbe;
  const hosts = [...new Set((req.target.used || []).map((u) => u.host).filter(Boolean))].slice(0, 5);
  const want = String(req.newSerial || "").replace(/:/g, "").toUpperCase();
  const results = [];
  for (const h of hosts) {
    const r = await probe(h);
    results.push({ host: h, ...r, matches: r.ok && r.serial.replace(/:/g, "") === want });
  }
  req.verification = { at: new Date().toISOString(), results };
  if (!hosts.length) { req.status = "done"; step(req, "Installed — no public host to check over TLS; the Secret holds the new certificate"); return; }
  const ok = results.filter((r) => r.matches).length;
  const unreachable = results.filter((r) => !r.ok).length;
  if (ok === hosts.length) { req.status = "done"; step(req, `TLS check: ${hosts.join(", ")} present the new certificate (serial ${want.slice(0, 12)}…)`); }
  else if (unreachable === hosts.length) { req.status = "done"; step(req, `Installed — ${hosts.join(", ")} cannot be reached from this server for a TLS check`, "warning"); }
  else { req.status = "verifying"; step(req, `TLS check: ${ok}/${hosts.length} host(s) present the new certificate yet — the router may still be reloading`, "warning"); }
}

/** Raise the PKI-team ticket for a request that has a CSR but no ticket yet (run where ServiceNow is configured). */
export async function raisePkiTicket(id, { createIncident, pkiGroup = null }) {
  const req = await getRequest(id);
  if (!req || req.status !== "waiting_pki" || req.ticket || !req.csr || !createIncident) return req;
  const t = await createIncident({
    shortDescription: `Certificate request ${req.id}: ${req.request.commonName} (${req.cluster})`,
    description: `Please issue a certificate for ${req.request.dnsNames.join(", ")}.\nCurrent issuer: ${req.target.issuer}. Current expiry: ${req.target.oldNotAfter}.\nUsed by: ${(req.target.used || []).map((u) => u.label).join("; ") || req.target.namespace + "/" + req.target.name}.\nUpload the issued certificate (PEM) in TCS Agentic AI on request ${req.id}; it is installed with the key kept on the cluster.\n\n${req.csr}`,
    category: "request", urgency: "2", impact: "3", ...(pkiGroup ? { assignmentGroup: pkiGroup } : {}),
  });
  req.ticket = t?.number || t?.result?.number || null;
  if (req.ticket) step(req, `Request ${req.ticket} sent to the PKI team with the CSR (raised by the hub)`);
  return save(req);
}

/** Requests that need polling. */
export async function openRequests() {
  return ((await kvGet(K.requests)) || []).filter((r) => ["ordered", "issuing", "refreshing", "verifying"].includes(r.status)).map((r) => r.id);
}

/** What a request looks like to the browser: never the key. */
export const publicRequest = (r) => (r ? { ...r, csr: r.csr ? r.csr : undefined } : r);
