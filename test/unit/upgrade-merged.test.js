import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "upg-merged-"));
const CSR = await import("../../src/services/cert-csr.js");
const INV = await import("../../src/services/cert-inventory.js");
const CP = await import("../../src/services/cert-providers.js");
const BL = await import("../../src/services/upgrade-blockers.js");
const RUN = await import("../../src/services/upgrade-run.js");
const STORE = await import("../../src/services/upgrade-assessment-store.js");
const NR = await import("../../src/services/node-rollout.js");

const FX = JSON.parse(readFileSync(new URL("./fixtures-certs.json", import.meta.url), "utf8"));
const b64 = (s) => Buffer.from(s).toString("base64");
const NOW = Date.parse("2026-12-16T10:00:00Z");
const hasOpenssl = (() => { try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();

/** A tiny in-memory cluster API for k.get/post/patch/put/del. */
function fakeCluster(objects = {}) {
  const db = new Map(Object.entries(objects));
  const calls = [];
  const strip = (p) => p.replace(/[?&]dryRun=All$/, "");
  const merge = (a, b) => { const o = { ...(a || {}) }; for (const [k, v] of Object.entries(b || {})) o[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(o[k], v) : v; return o; };
  return {
    db, calls,
    get: async (p) => { calls.push(["GET", p]); if (db.has(p)) return JSON.parse(JSON.stringify(db.get(p))); const list = [...db.entries()].filter(([k]) => k.startsWith(p + "/") && !k.slice(p.length + 1).includes("/")).map(([, v]) => v); if (list.length) return { items: list }; throw new Error(`OCP API 404: ${p}`); },
    post: async (p, body) => { calls.push(["POST", p, body]); db.set(`${p}/${body.metadata.name}`, body); return body; },
    patch: async (p, body) => { calls.push(["PATCH", p, body]); if (/dryRun=All/.test(p)) return {}; const k = strip(p); db.set(k, merge(db.get(k), body)); return db.get(k); },
    put: async (p, body) => { calls.push(["PUT", p, body]); return body; },
    del: async (p) => { calls.push(["DELETE", p]); db.delete(p); return {}; },
  };
}

describe("certificate signing request", () => {
  it("builds a valid PKCS#10 with SANs and keeps the key separate", { skip: !hasOpenssl }, () => {
    const r = CSR.createKeyAndCsr({ subject: { CN: "*.apps.cluster01.caaslab.local" }, dnsNames: ["apps.cluster01.caaslab.local"] });
    const dir = mkdtempSync(path.join(os.tmpdir(), "csr-"));
    writeFileSync(path.join(dir, "r.csr"), r.csrPem);
    const out = execFileSync("openssl", ["req", "-in", path.join(dir, "r.csr"), "-noout", "-verify", "-text"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.match(out, /DNS:\*\.apps\.cluster01\.caaslab\.local, DNS:apps\.cluster01\.caaslab\.local/);
    assert.match(r.keyPem, /BEGIN PRIVATE KEY/);
    assert.ok(!r.csrPem.includes("PRIVATE"));
  });
  it("refuses bad host names", () => {
    assert.throws(() => CSR.createKeyAndCsr({ subject: { CN: "bad host" } }), /valid host/);
  });
});

describe("certificate inventory", () => {
  const data = {
    secrets: [
      { metadata: { namespace: "openshift-ingress", name: "router-certs-custom", managedFields: [{ manager: "kubectl-create", time: "2025-12-20T10:00:00Z" }] }, data: { "tls.crt": b64(FX.digicertLeaf) } },
      { metadata: { namespace: "openshift-service-ca", name: "signing-key", annotations: { "openshift.io/owning-component": "service-ca" } }, data: { "tls.crt": b64(FX.platform) } },
      { metadata: { namespace: "payments", name: "payments-mtls", ownerReferences: [{ kind: "ExternalSecret", name: "payments-mtls" }] }, data: { "tls.crt": b64(FX.platform) } },
    ],
    ingressControllers: [{ metadata: { name: "default" }, spec: { defaultCertificate: { name: "router-certs-custom" } }, status: { domain: "apps.cluster01.caaslab.local" } }],
    externalSecrets: [{ metadata: { namespace: "payments", name: "payments-mtls" }, spec: { secretStoreRef: { name: "vault-prod", kind: "ClusterSecretStore" } } }],
  };
  it("traces where a certificate is used, who issued it and who manages it", () => {
    const inv = INV.buildCertInventory(data, { now: NOW });
    const router = inv.certs.find((c) => c.name === "router-certs-custom");
    assert.equal(router.owner.kind, "manual");
    assert.equal(router.owner.lastChangedBy, "kubectl-create");
    assert.equal(router.issuerOrg, "DigiCert Inc");
    assert.equal(router.used[0].kind, "ingress-default");
    assert.ok(router.publicIssuer);
    assert.deepEqual(router.sans.sort(), ["*.apps.cluster01.caaslab.local", "apps.cluster01.caaslab.local"]);
  });
  it("platform certificates rotate themselves and are never blockers; others expiring before the window are", () => {
    const inv = INV.buildCertInventory(data, { now: NOW });
    const plat = inv.certs.find((c) => c.name === "signing-key");
    assert.equal(plat.status, "platform");
    // fixtures: the platform cert expires in ~30 days from generation; External Secrets copy with the same expiry
    const es = inv.certs.find((c) => c.name === "payments-mtls");
    assert.equal(es.owner.kind, "external-secrets");
    assert.equal(es.owner.store, "vault-prod");
    const later = INV.buildCertInventory(data, { now: Date.parse(plat.notAfter) - 5 * 86400000 });
    assert.equal(later.certs.find((c) => c.name === "payments-mtls").status, "blocker");
    assert.equal(later.certs.find((c) => c.name === "signing-key").status, "platform");
    assert.equal(later.certs.find((c) => c.name === "payments-mtls").action, "refresh-external-secret");
  });
  it("a cert-manager certificate that will renew in time is a warning, not a blocker", () => {
    const notAfter = INV.parseCert(FX.platform).notAfter;
    const cm = { secrets: [{ metadata: { namespace: "shop", name: "shop-tls", annotations: { "cert-manager.io/certificate-name": "shop-tls", "cert-manager.io/issuer-name": "letsencrypt" } }, data: { "tls.crt": b64(FX.platform) } }], cmCerts: [{ metadata: { namespace: "shop", name: "shop-tls" }, spec: { issuerRef: { name: "letsencrypt" } }, status: { renewalTime: new Date(Date.parse(notAfter) - 10 * 86400000).toISOString(), conditions: [{ type: "Ready", status: "True" }] } }] };
    const inv = INV.buildCertInventory(cm, { now: Date.parse(notAfter) - 12 * 86400000 });
    assert.equal(inv.certs[0].status, "warning");
    assert.match(inv.certs[0].why, /renews/);
  });
});

describe("providers", () => {
  beforeEach(() => { process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "certprov-")); });
  it("suggests the same public issuer for a hand-uploaded DigiCert certificate, cert-manager renewal for a managed one", async () => {
    process.env.DIGICERT_API_KEY = "test";
    const s = CP.defaultProviders();
    const inv = INV.buildCertInventory({ secrets: [{ metadata: { namespace: "openshift-ingress", name: "router-certs-custom" }, data: { "tls.crt": b64(FX.digicertLeaf) } }] }, { now: NOW });
    s.defaults.public = "";
    assert.equal(CP.suggestProvider(inv.certs[0], s, []).id, "digicert");
    assert.equal(CP.suggestProvider({ owner: { kind: "cert-manager" } }, s, []).id, "renew-cert-manager");
    assert.equal(CP.suggestProvider({ owner: { kind: "manual" }, publicIssuer: false, issuer: "TCS CA" }, { ...s, defaults: { public: "", internal: "", unknown: "pki-team" } }, []).id, "pki-team");
    delete process.env.DIGICERT_API_KEY;
  });
  it("discovers cert-manager issuers and their type", async () => {
    const k = fakeCluster({ "/apis/cert-manager.io/v1/clusterissuers/le": { metadata: { name: "le" }, spec: { acme: { server: "https://acme-v02.api.letsencrypt.org/directory" } }, status: { conditions: [{ type: "Ready", status: "True" }] } }, "/apis/cert-manager.io/v1/clusterissuers/tcs-pki": { metadata: { name: "tcs-pki" }, spec: { ca: { secretName: "x" } }, status: { conditions: [{ type: "Ready", status: "False", message: "secret missing" }] } } });
    const is = await CP.discoverIssuers(k.get);
    assert.deepEqual(is.map((i) => [i.issuerName, i.type, i.ready]), [["le", "Let's Encrypt", true], ["tcs-pki", "Internal CA", false]]);
  });
});

describe("procure from DigiCert: approve, order, install, verify", { skip: !hasOpenssl }, () => {
  it("keeps the key on the cluster, installs on the ingress and proves it over TLS", async () => {
    process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "certreq-"));
    const dir = mkdtempSync(path.join(os.tmpdir(), "ca-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "ca.key"), "-out", path.join(dir, "ca.crt"), "-days", "30", "-subj", "/O=DigiCert Inc/CN=Test DigiCert CA"], { stdio: "ignore" });
    const inv = INV.buildCertInventory({ secrets: [{ metadata: { namespace: "openshift-ingress", name: "router-certs-custom" }, data: { "tls.crt": b64(FX.digicertLeaf) } }], ingressControllers: [{ metadata: { name: "default" }, spec: { defaultCertificate: { name: "router-certs-custom" } }, status: { domain: "apps.cluster01.caaslab.local" } }] }, { now: NOW });
    const settings = { ...CP.defaultProviders() };
    settings.providers = settings.providers.map((p) => (p.id === "digicert" ? { ...p, enabled: true, orgId: "1234" } : p));
    const req = await CP.createRequest({ cluster: "cluster01", cert: inv.certs[0], providerId: "digicert", by: "alice", settings });
    assert.equal(req.status, "awaiting_approval");
    const k = fakeCluster({ "/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers/default": { metadata: { name: "default" }, spec: {} } });
    let ordered = null;
    const digicert = {
      order: async (o) => { ordered = o; return { id: 418265771, requests: [{ status: "approved" }] }; },
      status: async () => ({ status: "issued", certificate: { id: 999 } }),
      download: async () => { writeFileSync(path.join(dir, "r.csr"), ordered.csr); execFileSync("openssl", ["x509", "-req", "-in", path.join(dir, "r.csr"), "-CA", path.join(dir, "ca.crt"), "-CAkey", path.join(dir, "ca.key"), "-CAcreateserial", "-out", path.join(dir, "r.crt"), "-days", "397", "-copy_extensions", "copy"], { stdio: "ignore" }); return readFileSync(path.join(dir, "r.crt"), "utf8"); },
    };
    await assert.rejects(CP.approveRequest(req.id, { by: "alice", deps: { k, digicert } }), /different person/);
    const a = await CP.approveRequest(req.id, { by: "bob", deps: { k, digicert } });
    assert.equal(a.status, "ordered");
    assert.equal(ordered.product, "ssl_wildcard");
    assert.match(ordered.csr, /BEGIN CERTIFICATE REQUEST/);
    const pending = [...k.db.keys()].find((x) => /pending/.test(x));
    assert.ok(pending, "key stored in a pending Secret on the cluster");
    assert.ok(!JSON.stringify(await CP.getRequest(req.id)).includes("PRIVATE KEY"), "the key is never in the record");
    let served = null;
    const tlsProbe = async () => ({ ok: true, serial: served });
    const done = await CP.advanceRequest(req.id, { deps: { k, digicert, tlsProbe: async (h) => { served = (await CP.getRequest(req.id))?.newSerial || INV.parseCert(readFileSync(path.join(dir, "r.crt"), "utf8")).serial; return tlsProbe(h); } } });
    assert.equal(done.status, "done", JSON.stringify(done.steps));
    const ic = k.db.get("/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers/default");
    assert.equal(ic.spec.defaultCertificate.name, done.newSecret);
    assert.ok(!k.db.has(pending), "pending key Secret removed after install");
    assert.equal(done.rollback[0].previous, "router-certs-custom");
  });
});

describe("blockers with fixes and recommendations", () => {
  const rec = {
    targetVersion: "4.19.30",
    operators: { blockers: [], updateFirst: [] },
    apps: { blocks: [{ namespace: "online-boutique", name: "cart-pdb", effect: "no disruption", problem: "pdb-blocks" }], outages: [{ namespace: "online-boutique", name: "cartservice", kind: "Deployment", problem: "single-replica", node: "w2", callers: ["checkoutservice"] }, { namespace: "db", name: "pg", kind: "StatefulSet", problem: "single-replica" }] },
    vm: { blocks: [{ namespace: "vms", name: "win-sql-02", node: "w3", label: "Disks not live-migratable", why: "RWO disk", option: "Use RWX storage" }], restart: [{ namespace: "vms", name: "rhel-app", reason: "EvictionStrategy", label: "Eviction strategy None" }], stuck: [], room: null },
  };
  const data = {
    csrs: [{ metadata: { name: "csr-a" }, spec: { username: "system:serviceaccount:openshift-machine-config-operator:node-bootstrapper" } }, { metadata: { name: "csr-b" }, spec: { username: "system:node:worker-3" } }, { metadata: { name: "csr-x" }, spec: { username: "alice" } }],
    mcps: [{ metadata: { name: "worker" }, spec: { paused: true } }],
    pdbs: [{ metadata: { namespace: "online-boutique", name: "cart-pdb" }, spec: { selector: { matchLabels: { app: "cartservice" } } } }],
    deployments: [{ metadata: { namespace: "online-boutique", name: "cartservice" }, spec: { replicas: 1, template: { metadata: { labels: { app: "cartservice" } } } } }],
  };
  const pf = { checks: [{ category: "Certificate Expiry", status: "fail", details: "x" }, { category: "Etcd Cluster", status: "pass" }, { category: "Firing Alerts", status: "warning", details: "2 alerts" }] };
  it("turns every finding into an item with a recommendation and the safest fix", () => {
    const items = BL.buildItems(rec, { data, preflight: pf, certs: { certs: [] } });
    const by = (id) => items.find((i) => i.id === id);
    assert.equal(by("csr:pending").fix.ops[0].names.length, 2, "only expected requesters");
    assert.equal(by("csr:unexpected").fix.mode, "guided");
    assert.equal(by("mcp:worker:paused").fix.ops[0].op, "unpause-mcp");
    assert.deepEqual(by("pdb:online-boutique/cart-pdb").fix.ops[0], { op: "scale", kind: "Deployment", namespace: "online-boutique", name: "cartservice", replicas: 2, restoreTo: 1 });
    assert.equal(by("app:online-boutique/cartservice").fix.mode, "window");
    assert.match(by("app:online-boutique/cartservice").detail, /checkoutservice/);
    assert.equal(by("app:db/pg").fix.mode, "accept", "a one-member StatefulSet is never scaled automatically");
    assert.equal(by("vm:vms/win-sql-02:blocks").fix.ops[0].when, "upgrade-start");
    assert.match(by("vm:vms/rhel-app:restart").recommendation, /LiveMigrate/);
    assert.ok(!items.some((i) => i.id === "check:Certificate Expiry"), "certificates are traced one by one instead");
    assert.equal(by("check:Firing Alerts").severity, "warning");
  });
  it("the verdict follows open items; accepted and fixed ones no longer hold it", () => {
    const items = BL.buildItems(rec, { data, preflight: pf, certs: { certs: [] } });
    assert.equal(BL.verdictFrom(items, rec).verdict, "blocked");
    const done = items.map((i) => (["blocker", "drain"].includes(i.severity) ? { ...i, status: "fixed" } : i));
    assert.equal(BL.verdictFrom(done, rec).verdict, "ready_with_impact");
  });
  it("a fix that did not hold comes back open on the re-check; an acceptance carries over", () => {
    const items = BL.buildItems(rec, { data, preflight: pf });
    const prev = items.map((i) => (i.id === "csr:pending" ? { ...i, status: "fixed", fixed: { by: "a" } } : i.id === "vm:vms/rhel-app:restart" ? { ...i, status: "accepted", accepted: { by: "b" } } : i));
    const next = BL.carryDecisions(items, prev);
    assert.equal(next.find((i) => i.id === "csr:pending").status, "open");
    assert.equal(next.find((i) => i.id === "vm:vms/rhel-app:restart").status, "accepted");
  });
});

describe("one upgrade record: fix → change → upgrade → monitor → validate", () => {
  beforeEach(() => STORE._resetStore());
  const base = async (extra = {}) => STORE.saveAssessment({ cluster: "cluster01", fromVersion: "4.19.21", targetVersion: "4.19.30", at: new Date().toISOString(), verdict: "blocked", items: [
    { id: "csr:pending", severity: "blocker", status: "open", title: "2 CSRs", fix: { mode: "auto", label: "Approve", ops: [{ op: "approve-csr", names: ["csr-a"] }] } },
    { id: "app:shop/cart", severity: "impact", status: "open", title: "cart 1 replica", fix: { mode: "window", label: "Scale to 2", ops: [{ op: "scale", kind: "Deployment", namespace: "shop", name: "cart", replicas: 2, restoreTo: 1 }], restore: "back to 1" } },
    { id: "vm:vms/a:blocks", severity: "drain", status: "open", title: "VM a", fix: { mode: "window", label: "Stop in window", ops: [{ op: "vm-stop", namespace: "vms", name: "a", when: "upgrade-start", restore: "vm-start" }] } },
  ], ...extra });
  const cluster = () => fakeCluster({
    "/apis/certificates.k8s.io/v1/certificatesigningrequests/csr-a": { metadata: { name: "csr-a" }, spec: { username: "system:node:worker-3" }, status: {} },
    "/apis/apps/v1/namespaces/shop/deployments/cart": { metadata: { namespace: "shop", name: "cart" }, spec: { replicas: 1 }, status: { readyReplicas: 1 } },
    "/apis/kubevirt.io/v1/namespaces/vms/virtualmachines/a": { metadata: { name: "a" }, status: { printableStatus: "Running" } },
    "/apis/config.openshift.io/v1/clusterversions/version": { spec: { channel: "stable-4.19" }, status: { desired: { version: "4.19.21" }, availableUpdates: [{ version: "4.19.30", image: "quay.io/x@sha256:abc" }], history: [{ version: "4.19.21", state: "Completed" }] } },
  });
  it("stages move with the record", async () => {
    const r = await base();
    assert.equal(RUN.stageOf(r), "fix");
    assert.equal(RUN.stageOf({ ...r, items: [], change: { number: "CHG1", status: "pending" } }), "change");
    assert.equal(RUN.stageOf({ ...r, items: [], change: { number: "CHG1", status: "approved" } }), "window");
    assert.equal(RUN.stageOf({ ...r, execution: { startedAt: "x", progress: { phase: "monitor" } } }), "monitor");
    assert.equal(RUN.stageOf({ ...r, validation: { done: true } }), "done");
  });
  it("a fix is a dry run first, then applied and recorded; a window change is undone after the check", async () => {
    const r = await base();
    const k = cluster();
    const dry = await RUN.fixItem(r.id, "csr:pending", { k, dryRun: true, by: "alice" });
    assert.match(dry.output, /requester system:node:worker-3/);
    assert.ok(!k.calls.some((c) => c[0] === "PUT"), "dry run changes nothing");
    let rec = await RUN.fixItem(r.id, "csr:pending", { k, by: "alice" });
    assert.equal(rec.items.find((i) => i.id === "csr:pending").status, "fixed");
    assert.ok(k.calls.some((c) => c[0] === "PUT" && /approval$/.test(c[1])));
    rec = await RUN.fixItem(r.id, "app:shop/cart", { k, by: "alice" });
    assert.equal(k.db.get("/apis/apps/v1/namespaces/shop/deployments/cart").spec.replicas, 2);
    rec = await RUN.fixItem(r.id, "vm:vms/a:blocks", { k, by: "alice" });
    assert.equal(rec.items.find((i) => i.id === "vm:vms/a:blocks").status, "scheduled", "VM stop waits for the upgrade start");
    assert.ok(!k.calls.some((c) => /\/stop$/.test(c[1])));
    assert.equal(rec.verdict, "ready_with_impact");
  });
  it("will not start without an approved change; starts, stops the VM, records the baseline", async () => {
    const r = await base({ items: [{ id: "vm:vms/a:blocks", severity: "drain", status: "scheduled", title: "VM a", fix: { mode: "window", ops: [] } }], windowChanges: [{ itemId: "vm:vms/a:blocks", op: { op: "vm-stop", namespace: "vms", name: "a", when: "upgrade-start" }, appliedAt: null, restore: { op: "vm-start", namespace: "vms", name: "a" } }] });
    const k = cluster();
    await assert.rejects(RUN.startUpgrade(r.id, { k, by: "alice" }), /Raise the change/);
    await STORE.updateAssessment(r.id, { change: { number: "CHG0031510", status: "approved" } });
    await assert.rejects(RUN.startUpgrade(r.id, { k, by: "alice" }), /etcd backup/);
    await RUN.confirmBackup(r.id, { path: "/home/core/backup/snapshot_2026-12-19.db", by: "alice" });
    const s = await RUN.startUpgrade(r.id, { k, by: "alice" });
    assert.ok(s.execution.startedAt);
    assert.ok(k.calls.some((c) => c[0] === "PUT" && /virtualmachines\/a\/stop$/.test(c[1])));
    assert.deepEqual(k.db.get("/apis/config.openshift.io/v1/clusterversions/version").spec.desiredUpdate, { version: "4.19.30", image: "quay.io/x@sha256:abc" });
    assert.ok(s.baseline);
    assert.equal(RUN.stageOf(s), "upgrade");
  });
  it("names a node drain stuck on a PodDisruptionBudget, with the fix", async () => {
    const lbl = { "node-role.kubernetes.io/worker": "" };
    const k = fakeCluster({
      "/apis/config.openshift.io/v1/clusterversions/version": { status: { history: [{ version: "4.19.30", state: "Partial" }], conditions: [{ type: "Progressing", status: "True", message: "Working towards 4.19.30" }] } },
      "/api/v1/nodes/worker-3": { metadata: { name: "worker-3", labels: lbl, annotations: { "machineconfiguration.openshift.io/state": "Working", "machineconfiguration.openshift.io/currentConfig": "rendered-worker-old", "machineconfiguration.openshift.io/desiredConfig": "rendered-worker-new" } }, spec: { unschedulable: true, taints: [{ key: "node.kubernetes.io/unschedulable", timeAdded: new Date(Date.now() - 15 * 60000).toISOString() }] }, status: { conditions: [{ type: "Ready", status: "True" }] } },
      "/apis/policy/v1/poddisruptionbudgets/api-pdb": { metadata: { namespace: "payments", name: "api-pdb" }, spec: { minAvailable: 2, selector: { matchLabels: { app: "api" } } }, status: { disruptionsAllowed: 0, currentHealthy: 2 } },
      "/api/v1/pods/api-1": { metadata: { namespace: "payments", name: "api-6d8-x2", labels: { app: "api" }, ownerReferences: [{ kind: "ReplicaSet", name: "api-6d8" }] }, spec: { nodeName: "worker-3" }, status: { phase: "Running" } },
      "/apis/apps/v1/replicasets/api-6d8": { metadata: { namespace: "payments", name: "api-6d8", ownerReferences: [{ kind: "Deployment", name: "api" }] } },
      "/apis/apps/v1/deployments/api": { metadata: { namespace: "payments", name: "api" }, spec: { replicas: 2, selector: { matchLabels: { app: "api" } } } },
      "/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker": { metadata: { name: "worker" }, spec: { nodeSelector: { matchLabels: lbl }, configuration: { name: "rendered-worker-new" } }, status: { configuration: { name: "rendered-worker-old" }, machineCount: 5, updatedMachineCount: 2, conditions: [{ type: "Updating", status: "True" }] } },
    });
    const p = await RUN.progressOf(k, { targetVersion: "4.19.30" });
    assert.equal(p.phase, "upgrade");
    const n = p.pools.find((x) => x.name === "worker").nodes.find((x) => x.name === "worker-3");
    assert.equal(n.phase, "draining");
    assert.ok(n.stuck);
    const r = n.reasons.find((x) => x.kind === "pdb");
    assert.deepEqual(r.fix.op, { op: "scale", kind: "Deployment", namespace: "payments", name: "api", replicas: 3, restoreTo: 2 });
    assert.equal(p.stuck[0].pdb, "payments/api-pdb");
  });
  it("post-upgrade check compares with before and undoes the temporary changes", async () => {
    const before = { operators: { healthy: 33, total: 33 }, apps: { ready: 2, total: 2, notReady: [] }, vms: { running: 1, total: 1 }, nodes: { ready: 5, total: 5 }, routes: null };
    const r = await base({ baseline: before, execution: { startedAt: "x", completedAt: "y" }, windowChanges: [{ itemId: "app:shop/cart", op: { op: "scale", kind: "Deployment", namespace: "shop", name: "cart", replicas: 2, restoreTo: 1 }, appliedAt: "t", restore: { op: "scale", kind: "Deployment", namespace: "shop", name: "cart", replicas: 1, restoreTo: 1 } }] });
    const k = cluster();
    const v = await RUN.validate(r.id, { k, by: "alice" });
    assert.ok(v.validation.done);
    assert.equal(k.db.get("/apis/apps/v1/namespaces/shop/deployments/cart").spec.replicas, 1, "restored");
    assert.ok(v.validation.restored[0].ok);
    assert.equal(v.validation.rows.find((x) => x.check === "Cluster operators healthy").result, "worse", "the fake cluster has no operators: reported, not hidden");
    assert.equal(v.validation.ok, false);
  });
});

describe("local change, ServiceNow later, and remove", () => {
  beforeEach(() => STORE._resetStore());
  it("a change saved locally does not lock the record, can be removed, and is sent once ServiceNow is reachable", async () => {
    const FLOW = await import("../../src/services/upgrade-assessment-flow.js");
    const r = await STORE.saveAssessment({ cluster: "cluster01", fromVersion: "4.20.40", targetVersion: "4.20.46", verdict: "ready", items: [], vm: { installed: false, restart: [], blocks: [], migrate: 0, total: 0 }, apps: { outages: [], blocks: [], affected: [], unaffected: 0 }, doFirst: [], platform: {}, operators: { blockers: [], updateFirst: [], rows: [], order: [] }, window: { totalMin: 60, controlPlaneMin: 35, workerRollMin: 0, contingencyMin: 25, workers: 0 } });
    const local = await FLOW.raiseChange(r.id, { snow: { configured: false }, who: "alice" });
    assert.equal(local.change.status, "local");
    assert.equal(FLOW.effectiveLock(local), null);
    // an old record locked by the system for a local change is not really locked
    const old = await STORE.updateAssessment(r.id, { locked: { by: "system", reason: "Change LOCAL raised" } });
    assert.equal(FLOW.effectiveLock(old), null);
    assert.equal(STORE.summaryOf(old).locked, null);
    let created = null;
    const sent = await FLOW.raiseChange(r.id, { snow: { configured: true, create: async (x) => { created = x; return { result: { number: "CHG0031777", sys_id: "abc", state: "-4" } }; } }, who: "alice" });
    assert.equal(sent.change.number, "CHG0031777");
    assert.ok(created);
    assert.ok(FLOW.effectiveLock(sent), "a real ServiceNow change locks it");
    const r2 = await STORE.saveAssessment({ cluster: "cluster01", fromVersion: "4.20.40", targetVersion: "4.20.47", verdict: "ready", items: [], vm: { installed: false, restart: [], blocks: [], migrate: 0, total: 0 }, apps: { outages: [], blocks: [], affected: [], unaffected: 0 }, doFirst: [], platform: {}, operators: { blockers: [], updateFirst: [], rows: [], order: [] }, window: { totalMin: 60, controlPlaneMin: 35, workerRollMin: 0, contingencyMin: 25, workers: 0 } });
    await FLOW.raiseChange(r2.id, { snow: { configured: false }, who: "alice" });
    await FLOW.removeAssessment(r2.id, "alice");
    assert.equal(await STORE.getAssessment(r2.id), null);
  });
  it("a check item without a name never shows 'undefined'", () => {
    const items = BL.buildItems({ operators: {}, apps: {}, vm: {} }, { preflight: { checks: [{ category: "Firing Alerts", status: "fail", details: "2 alerts", items: [{ alertname: "KubeJobFailed", message: "job failed" }, { issue: "x" }] }] } });
    const it = items.find((i) => i.id === "check:Firing Alerts");
    assert.ok(!/undefined/.test(it.recommendation + it.fix.steps.join(" ")), it.recommendation);
    assert.match(it.recommendation, /KubeJobFailed: job failed/);
  });
});


describe("node rollout watcher", () => {

  const lbl = { "node-role.kubernetes.io/worker": "" };
  const now = Date.parse("2026-12-16T10:40:00Z");
  const node = (name, extra = {}) => ({ metadata: { name, labels: lbl, annotations: { "machineconfiguration.openshift.io/state": "Done", "machineconfiguration.openshift.io/currentConfig": "rendered-old", "machineconfiguration.openshift.io/desiredConfig": "rendered-old", ...(extra.ann || {}) } }, spec: extra.spec || {}, status: { conditions: [{ type: "Ready", status: extra.ready === false ? "False" : "True", lastTransitionTime: "2026-12-16T10:00:00Z", message: extra.msg }] } });
  const data = () => ({
    mcps: [{ metadata: { name: "worker" }, spec: { nodeSelector: { matchLabels: lbl }, configuration: { name: "rendered-new", source: [{ name: "99-worker-generated-kubelet" }] } }, status: { configuration: { name: "rendered-old" }, machineCount: 3, updatedMachineCount: 1, conditions: [{ type: "Updating", status: "True", lastTransitionTime: "2026-12-16T10:12:00Z" }] } }],
    nodes: [
      node("worker-1", { ann: { "machineconfiguration.openshift.io/currentConfig": "rendered-new", "machineconfiguration.openshift.io/desiredConfig": "rendered-new" } }),
      node("worker-3", { ann: { "machineconfiguration.openshift.io/state": "Working", "machineconfiguration.openshift.io/desiredConfig": "rendered-new" }, spec: { unschedulable: true, taints: [{ key: "node.kubernetes.io/unschedulable", timeAdded: "2026-12-16T10:20:00Z" }] } }),
      node("worker-2"),
    ],
    pods: [
      { metadata: { namespace: "shop", name: "cart-7c9-p4", labels: { app: "cart" }, ownerReferences: [{ kind: "ReplicaSet", name: "cart-7c9" }] }, spec: { nodeName: "worker-3" }, status: { phase: "Running" } },
      { metadata: { namespace: "logging", name: "fluentd-agg-0", deletionTimestamp: "2026-12-16T10:29:00Z", deletionGracePeriodSeconds: 600, finalizers: ["logging.openshift.io/aggregator"] }, spec: { nodeName: "worker-3" }, status: { phase: "Running" } },
      { metadata: { namespace: "vms", name: "virt-launcher-win-sql-02-abcde", labels: { "kubevirt.io": "virt-launcher", "vm.kubevirt.io/name": "win-sql-02" } }, spec: { nodeName: "worker-3" }, status: { phase: "Running" } },
      { metadata: { namespace: "x", name: "ds-1", ownerReferences: [{ kind: "DaemonSet", name: "ds" }] }, spec: { nodeName: "worker-3" }, status: { phase: "Running" } },
    ],
    pdbs: [], deployments: [{ metadata: { namespace: "shop", name: "cart" }, spec: { replicas: 1 } }], replicasets: [{ metadata: { namespace: "shop", name: "cart-7c9", ownerReferences: [{ kind: "Deployment", name: "cart" }] } }],
    quotas: [{ metadata: { namespace: "shop", name: "shop-quota" }, spec: { hard: { pods: "20" } }, status: { hard: { pods: "20" }, used: { pods: "20" } } }],
    vas: [], mcs: [{ metadata: { name: "99-worker-generated-kubelet", creationTimestamp: "2026-12-16T10:11:00Z", managedFields: [{ manager: "machine-config-controller", time: "2026-12-16T10:11:00Z" }] } }],
    kubeletconfigs: [{ metadata: { name: "set-max-pods", creationTimestamp: "2026-12-16T10:11:30Z", managedFields: [{ manager: "kubectl-client-side-apply", time: "2026-12-16T10:11:30Z" }] }, spec: { kubeletConfig: { maxPods: 300 } } }],
    cv: { status: { history: [{ state: "Completed" }] } },
  });
  it("shows each node's phase and names why a node waits, with the fix", () => {
    const v = NR.buildView(data(), { now });
    const pool = v.pools[0];
    const by = (n) => pool.nodes.find((x) => x.name === n);
    assert.equal(by("worker-1").phase, "done");
    assert.equal(by("worker-2").phase, "waiting");
    const w3 = by("worker-3");
    assert.equal(w3.phase, "draining");
    assert.ok(w3.stuck);
    assert.equal(w3.pods.blocking, 3, "DaemonSet pods do not count");
    const kinds = w3.reasons.map((r) => r.kind).sort();
    assert.deepEqual(kinds, ["quota", "terminating", "vm"]);
    const q = w3.reasons.find((r) => r.kind === "quota");
    assert.deepEqual(q.fix.op, { op: "raise-quota", namespace: "shop", name: "shop-quota", resource: "pods", value: "22", restoreTo: "20" });
    assert.equal(w3.reasons.find((r) => r.kind === "terminating").alt.mode, "admin");
    assert.equal(w3.reasons.find((r) => r.kind === "vm").fix.op.op, "vm-stop");
  });
  it("says what started the rollout", () => {
    const d = data();
    const t = NR.triggerOf(NR.buildView(d, { now }).pools[0], d);
    assert.equal(t.kind, "KubeletConfig"); assert.equal(t.name, "set-max-pods"); assert.match(t.detail, /maxPods 300/);
  });
  it("a degraded daemon and a node that does not come back are named too", () => {
    const d = data();
    d.nodes[1] = node("worker-3", { ann: { "machineconfiguration.openshift.io/state": "Degraded", "machineconfiguration.openshift.io/reason": "failed to render kubelet config: invalid maxPods" } });
    const v = NR.buildView(d, { now });
    const w3 = v.pools[0].nodes.find((x) => x.name === "worker-3");
    assert.equal(w3.reasons[0].kind, "mcd");
    assert.match(w3.reasons[0].detail, /invalid maxPods/);
  });
  it("opens a record when a pool starts rolling, holds, fixes through the runner, and restores when done", async () => {
    process.env.KV_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "rollout-"));
    const d = data();
    const objs = {};
    const put = (prefix, list, key = (o) => o.metadata.name) => list.forEach((o) => { objs[`${prefix}/${key(o)}`] = o; });
    put("/apis/machineconfiguration.openshift.io/v1/machineconfigpools", d.mcps); put("/api/v1/nodes", d.nodes); put("/api/v1/pods", d.pods);
    put("/apis/apps/v1/deployments", d.deployments); put("/apis/apps/v1/replicasets", d.replicasets); put("/api/v1/resourcequotas", d.quotas);
    put("/apis/machineconfiguration.openshift.io/v1/machineconfigs", d.mcs); put("/apis/machineconfiguration.openshift.io/v1/kubeletconfigs", d.kubeletconfigs);
    objs["/apis/config.openshift.io/v1/clusterversions/version"] = d.cv;
    objs["/api/v1/namespaces/shop/resourcequotas/shop-quota"] = d.quotas[0];
    const k = fakeCluster(objs);
    const [r] = await NR.tick({ cluster: "cluster01", k, runOp: RUN.runOp, restoreOp: RUN.restoreOp, now });
    assert.match(r.id, /^ROL-\d{4}-\d{4}$/);
    assert.equal(r.status, "stuck");
    assert.equal(r.trigger.kind, "KubeletConfig");
    const qid = r.view.pools[0].nodes.find((n) => n.name === "worker-3").reasons.find((x) => x.kind === "quota").id;
    const dry = await NR.fixReason(r.id, qid, { k, runOp: RUN.runOp, restoreOp: RUN.restoreOp, dryRun: true, by: "alice" });
    assert.match(dry.output, /pods 20 → 22/);
    const fixed = await NR.fixReason(r.id, qid, { k, runOp: RUN.runOp, restoreOp: RUN.restoreOp, dryRun: false, by: "alice" });
    assert.equal(fixed.windowChanges[0].restore.value, "20");
    const held = await NR.hold(r.id, { k, runOp: RUN.runOp, by: "alice", reason: "checking" });
    assert.equal(held.status, "held");
    assert.ok(k.db.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker").spec.paused);
    await NR.resume(r.id, { k, runOp: RUN.runOp, by: "alice" });
    // the pool finishes: every node on the new config
    for (const n of ["worker-1", "worker-2", "worker-3"]) objs[`/api/v1/nodes/${n}`] = node(n, { ann: { "machineconfiguration.openshift.io/currentConfig": "rendered-new", "machineconfiguration.openshift.io/desiredConfig": "rendered-new" } });
    const k2 = fakeCluster({ ...objs, "/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker": { ...d.mcps[0], spec: { ...d.mcps[0].spec, paused: false }, status: { configuration: { name: "rendered-new" }, machineCount: 3, updatedMachineCount: 3, conditions: [] } }, "/api/v1/pods/cart-7c9-p4": d.pods[0] });
    for (const key of Object.keys(objs)) if (key.startsWith("/api/v1/pods/") && !key.endsWith("cart-7c9-p4")) k2.db.delete(key);
    const [done] = await NR.tick({ cluster: "cluster01", k: k2, runOp: RUN.runOp, restoreOp: RUN.restoreOp, now: now + 30 * 60000 });
    assert.equal(done.status, "done");
    assert.ok(done.windowChanges[0].restoredAt, "quota restored when the pool is done");
    assert.equal(k2.db.get("/api/v1/namespaces/shop/resourcequotas/shop-quota").spec.hard.pods, "20");
  });
  it("raises one linked incident detection for a stuck rollout", () => {
    const v = NR.buildView(data(), { now });
    const det = NR.incidentDetection({ id: "ROL-2026-0007", pool: "worker", trigger: { kind: "KubeletConfig", name: "set-max-pods" }, view: v });
    assert.equal(det.signature, "rolloutStuck:node:worker-3");
    assert.equal(det.source, "node-rollout");
    assert.equal(det.rolloutId, "ROL-2026-0007");
  });
});

describe("pre-check: quota headroom and etcd backup", () => {
  it("a full quota in an app namespace is a blocker with a window raise; no backup is a warning to confirm", () => {
    const items = BL.buildItems({ operators: {}, apps: {}, vm: {} }, { data: { deployments: [{ metadata: { namespace: "shop", name: "cart" } }], quotas: [{ metadata: { namespace: "shop", name: "shop-quota" }, status: { hard: { pods: "20" }, used: { pods: "20" } } }, { metadata: { namespace: "openshift-x", name: "q" }, status: { hard: { pods: "5" }, used: { pods: "5" } } }] } });
    const q = items.find((i) => i.id === "quota:headroom");
    assert.equal(q.severity, "blocker");
    assert.deepEqual(q.fix.ops, [{ op: "raise-quota", namespace: "shop", name: "shop-quota", resource: "pods", value: "22", restoreTo: "20" }]);
    assert.equal(items.find((i) => i.id === "etcd:backup").fix.mode, "confirm-backup");
  });
  it("a recent etcd backup CronJob or OADP backup counts", () => {
    const now = Date.parse("2026-12-19T22:00:00Z");
    assert.equal(BL.detectEtcdBackup({ cronjobs: [{ metadata: { namespace: "openshift-etcd", name: "etcd-backup" }, status: { lastSuccessfulTime: "2026-12-19T02:00:00Z" } }] }, { now }).kind, "cronjob");
    assert.equal(BL.detectEtcdBackup({ veleroBackups: [{ metadata: { name: "nightly" }, status: { phase: "Completed", completionTimestamp: "2026-12-19T03:00:00Z" } }] }, { now }).kind, "oadp");
    assert.equal(BL.detectEtcdBackup({ cronjobs: [{ metadata: { name: "etcd-backup" }, status: { lastSuccessfulTime: "2026-12-10T02:00:00Z" } }] }, { now }), null);
  });
});

describe("upgrade: paused pools, canary, go / no-go, hold", () => {
  beforeEach(() => STORE._resetStore());
  it("pauses workers, forms a canary, waits for a person after a healthy canary, then unpauses", async () => {
    const lbl = { "node-role.kubernetes.io/worker": "" };
    const ready = [{ type: "Ready", status: "True", lastTransitionTime: "2026-12-16T09:00:00Z" }];
    const objs = {
      "/apis/config.openshift.io/v1/clusterversions/version": { spec: { channel: "stable-4.19" }, status: { desired: { version: "4.19.21" }, availableUpdates: [{ version: "4.19.30" }], history: [{ version: "4.19.21", state: "Completed" }] } },
      "/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker": { metadata: { name: "worker" }, spec: { nodeSelector: { matchLabels: lbl } }, status: { machineCount: 3, updatedMachineCount: 3 } },
      "/apis/machineconfiguration.openshift.io/v1/machineconfigpools/master": { metadata: { name: "master" }, spec: {}, status: { machineCount: 3, updatedMachineCount: 3 } },
      ...Object.fromEntries(["worker-1", "worker-2", "worker-3"].map((n) => [`/api/v1/nodes/${n}`, { metadata: { name: n, labels: lbl }, status: { conditions: ready } }])),
    };
    const k = fakeCluster(objs);
    const r = await STORE.saveAssessment({ cluster: "cluster01", fromVersion: "4.19.21", targetVersion: "4.19.30", items: [], apps: { outages: [] }, change: { number: "CHG1", status: "approved" }, backup: { path: "/b", by: "a" } });
    const s = await RUN.startUpgrade(r.id, { k, by: "alice" });
    assert.deepEqual(s.execution.paused, ["worker"]);
    assert.ok(k.db.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker").spec.paused);
    assert.ok(s.execution.canary?.node);
    assert.ok(k.db.has("/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker-canary"));
    assert.equal(s.execution.phase, "control-plane");
    const held = await RUN.holdUpgrade(r.id, { k, by: "alice", reason: "latency" });
    assert.equal(held.execution.held.by, "alice");
    const resumed = await RUN.resumeUpgrade(r.id, { k, by: "alice" });
    assert.equal(resumed.execution.held, null);
    await STORE.updateAssessment(r.id, { execution: { ...resumed.execution, phase: "go-no-go" } });
    const go = await RUN.goAfterCanary(r.id, { k, by: "bob" });
    assert.equal(go.execution.phase, "workers");
    assert.equal(k.db.get("/apis/machineconfiguration.openshift.io/v1/machineconfigpools/worker").spec.paused, false);
  });
});
