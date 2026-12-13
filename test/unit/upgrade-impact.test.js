import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { analyseVMs, analyseApps, analyseOperators, buildAssessment, diffAssessments, impactText, vmCsv, appCsv, reportHtml, nodeFree, collectImpactData } from "../../src/services/upgrade-impact.js";
import { saveAssessment, getAssessment, listAssessments, updateAssessment, nextId, _resetStore } from "../../src/services/upgrade-assessment-store.js";

const node = (name, { worker = true, memGi = 64, ready = true, cp = false } = {}) => ({
  metadata: { name, labels: { ...(worker ? { "node-role.kubernetes.io/worker": "" } : {}), ...(cp ? { "node-role.kubernetes.io/master": "" } : {}) } },
  spec: {}, status: { allocatable: { memory: `${memGi}Gi` }, conditions: [{ type: "Ready", status: ready ? "True" : "False" }] },
});
const vmi = (name, nodeName, { strategy, migratable = true, reason, memGi = 8, vols = [], ns = "apps" } = {}) => ({
  metadata: { name, namespace: ns },
  spec: { evictionStrategy: strategy, domain: { memory: { guest: `${memGi}Gi` }, cpu: { cores: 2 } }, volumes: vols },
  status: { phase: "Running", nodeName, conditions: [{ type: "LiveMigratable", status: migratable ? "True" : "False", reason }] },
});
const pod = (name, ns, nodeName, { labels = {}, memMi = 0, volumes = [] } = {}) => ({ metadata: { name, namespace: ns, labels }, spec: { nodeName, volumes, containers: [{ resources: { requests: { memory: `${memMi}Mi` } } }] } });
const dep = (name, ns, replicas, ready = replicas, labels = { app: name }) => ({ metadata: { name, namespace: ns }, spec: { replicas, selector: { matchLabels: labels } }, status: { readyReplicas: ready } });

describe("VM impact", () => {
  const nodes = [node("w1"), node("w2"), node("w3")];
  const pvcs = [{ metadata: { name: "db-disk", namespace: "fin" }, spec: { accessModes: ["ReadWriteOnce"], storageClassName: "thin-csi" } }];

  it("classifies migrate, restart and blocks from eviction strategy and LiveMigratable", () => {
    const r = analyseVMs({
      kubevirtApi: true, nodes, pods: [], pvcs,
      hco: { spec: { evictionStrategy: "LiveMigrate", liveMigrationConfig: { parallelMigrationsPerCluster: 5, parallelOutboundMigrationsPerNode: 2 } }, status: { versions: [{ name: "operator", version: "4.16.5" }], conditions: [{ type: "Upgradeable", status: "False", message: "update first" }] } },
      vmis: [
        vmi("web-1", "w1"),
        vmi("db-vm-01", "w2", { strategy: "LiveMigrateIfPossible", migratable: false, reason: "DisksNotLiveMigratable", ns: "fin", vols: [{ persistentVolumeClaim: { claimName: "db-disk" } }] }),
        vmi("gpu-train-02", "w3", { migratable: false, reason: "HostDeviceNotLiveMigratable" }),
        vmi("legacy", "w1", { strategy: "None" }),
      ],
    }, { targetVersion: "4.17.12" });
    assert.equal(r.installed, true);
    assert.equal(r.total, 4);
    assert.equal(r.migrate, 1);
    assert.deepEqual(r.restart.map((v) => v.name).sort(), ["db-vm-01", "legacy"]);
    assert.deepEqual(r.blocks.map((v) => v.name), ["gpu-train-02"]); // cluster default LiveMigrate on a non-migratable VM
    const db = r.restart.find((v) => v.name === "db-vm-01");
    assert.equal(db.label, "Disk is RWO");
    assert.match(db.why, /thin-csi/);
    assert.equal(r.restart.find((v) => v.name === "legacy").reason, "EvictionStrategy");
    assert.equal(r.operator.updateFirst, true);
    assert.equal(r.operator.upgradeable, false);
    assert.deepEqual(r.limits, { perCluster: 5, perNode: 2, bandwidth: null });
  });

  it("reports not installed when KubeVirt is absent", () => {
    assert.deepEqual(analyseVMs({ kubevirtApi: false, vmis: [] }).installed, false);
  });

  it("checks there is room to live-migrate off the busiest worker", () => {
    const big = { kubevirtApi: true, nodes: [node("w1", { memGi: 64 }), node("w2", { memGi: 32 })], pods: [pod("x", "a", "w2", { memMi: 30 * 1024 })], vmis: [vmi("a", "w1", { strategy: "LiveMigrate", memGi: 40 })] };
    const r = analyseVMs(big);
    assert.equal(r.room.enough, false);
    assert.equal(r.room.worstNode, "w1");
    assert.equal(r.room.needGi, 40);
  });

  it("finds stuck migrations", () => {
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    const r = analyseVMs({ kubevirtApi: true, vmis: [], migrations: [{ metadata: { name: "m1", namespace: "a", creationTimestamp: old }, spec: { vmiName: "v" }, status: { phase: "Running" } }] });
    assert.equal(r.stuck.length, 1);
  });

  it("free memory skips control-plane and cordoned nodes", () => {
    const f = nodeFree({ nodes: [node("cp", { worker: false, cp: true }), node("w1"), { ...node("w2"), spec: { unschedulable: true } }], pods: [pod("p", "a", "w1", { memMi: 1024 })] });
    assert.deepEqual(f.map((n) => n.name), ["w1"]);
    assert.equal(Math.round(f[0].freeMi), 64 * 1024 - 1024);
  });
});

describe("application impact", () => {
  const data = {
    deployments: [dep("redis-cart", "shop", 1), dep("frontend", "shop", 3), dep("router", "openshift-ingress", 1), dep("idle", "shop", 1, 0)],
    statefulsets: [{ metadata: { name: "kafka", namespace: "stream" }, spec: { replicas: 3, selector: { matchLabels: { app: "kafka" } } }, status: { readyReplicas: 3 } }],
    pods: [pod("redis-cart-abc12", "shop", "w3", { labels: { app: "redis-cart" } }), pod("kafka-0", "stream", "w2", { labels: { app: "kafka" } }), pod("kafka-1", "stream", "w2", { labels: { app: "kafka" } }), pod("kafka-2", "stream", "w1", { labels: { app: "kafka" } }),
      pod("reports-db-0", "fin", "w4", { labels: { app: "reports-db" }, volumes: [{ persistentVolumeClaim: { claimName: "data" } }] })],
    pdbs: [{ metadata: { name: "payments-pdb", namespace: "pay" }, spec: { minAvailable: 2 }, status: { disruptionsAllowed: 0, currentHealthy: 2, expectedPods: 2 } },
      { metadata: { name: "ok-pdb", namespace: "pay" }, spec: { maxUnavailable: 1 }, status: { disruptionsAllowed: 1, currentHealthy: 3, expectedPods: 3 } }],
    pvcs: [{ metadata: { name: "data", namespace: "fin" }, spec: { volumeName: "pv-local" } }],
    pvs: [{ metadata: { name: "pv-local" }, spec: { local: { path: "/mnt" } } }],
  };

  it("finds single replicas, blocking PDBs, local storage and quorum risk; skips system namespaces", () => {
    const r = analyseApps(data, { callers: { "shop/redis-cart": ["cartservice"] } });
    const by = (p) => r.affected.filter((a) => a.problem === p).map((a) => a.name);
    assert.deepEqual(by("single-replica"), ["redis-cart"]); // idle has 0 ready, router is system
    assert.deepEqual(by("pdb-blocks"), ["payments-pdb"]);
    assert.deepEqual(by("local-storage"), ["reports-db"]);
    assert.deepEqual(by("quorum"), ["kafka"]);
    assert.equal(r.affected.find((a) => a.name === "redis-cart").node, "w3");
    assert.deepEqual(r.affected.find((a) => a.name === "redis-cart").callers, ["cartservice"]);
    assert.equal(r.blocks.length, 1);
    assert.equal(r.outages.length, 3);
    assert.equal(r.total, 4); // 3 shop deployments + kafka
  });
});

describe("operators", () => {
  const preflight = { allOLMOperators: [
    { name: "kubevirt-hyperconverged", csvName: "kubevirt-hyperconverged-operator.v4.16.5", version: "4.16.5", compatible: "yes" },
    { name: "odf-operator", csvName: "odf-operator.v4.16.3", version: "4.16.3", compatible: "yes" },
    { name: "vendor-db", csvName: "vendor-db.v3.1.0", version: "3.1.0", compatible: "no", issue: "maxOpenShiftVersion 4.16" },
    { name: "gitops", csvName: "openshift-gitops-operator.v1.14.0", version: "1.14.0", compatible: "yes" },
  ] };
  it("orders platform-aligned updates first and flags blockers", () => {
    const r = analyseOperators(preflight, { targetVersion: "4.17.12" });
    assert.deepEqual(r.blockers.map((o) => o.name), ["vendor-db"]);
    assert.deepEqual(r.updateFirst.map((o) => o.name), ["OpenShift Virtualization", "OpenShift Data Foundation"]);
    assert.equal(r.rows.find((o) => o.name === "gitops").status, "supported");
    assert.deepEqual(r.order.slice(0, 3), ["OpenShift Virtualization", "OpenShift Data Foundation", "OpenShift platform"]);
  });
  it("a patch upgrade inside the same minor needs no operator update", () => {
    assert.equal(analyseOperators(preflight, { targetVersion: "4.16.30" }).updateFirst.length, 0);
  });
});

describe("assessment, diff and outputs", () => {
  const base = () => ({
    kubevirtApi: true, nodes: [node("w1"), node("w2"), node("cp1", { worker: false, cp: true })], pods: [], pvcs: [], pvs: [], pdbs: [], statefulsets: [],
    deployments: [dep("redis-cart", "shop", 1)],
    vmis: [vmi("web-1", "w1", { strategy: "LiveMigrate" }), vmi("db-vm-01", "w2", { strategy: "LiveMigrateIfPossible", migratable: false, reason: "DisksNotLiveMigratable" })],
  });
  const pf = { summary: { total: 22, pass: 22, warning: 0, fail: 0 }, checks: [], allOLMOperators: [] };

  it("gives a verdict, score, do-first list and window", () => {
    const a = buildAssessment({ cluster: "cluster01", fromVersion: "4.16.21", targetVersion: "4.17.12", preflight: pf, data: base() });
    assert.equal(a.verdict, "ready_with_impact");
    assert.equal(a.upgradeType, "minor");
    assert.ok(a.score < 100 && a.score > 80);
    assert.match(a.impactLine, /1 of 2 VMs live-migrate, 1 restart/);
    assert.ok(a.doFirst.some((d) => /db-vm-01/.test(d)));
    assert.equal(a.window.workers, 2);
    assert.equal(a.window.totalMin, 35 + 2 * 12 + 30);
    assert.equal(a.computed, true);
  });

  it("blocked beats fix_first beats impact", () => {
    const d = base(); d.pdbs = [{ metadata: { name: "p", namespace: "shop" }, spec: { minAvailable: 1 }, status: { disruptionsAllowed: 0, currentHealthy: 1, expectedPods: 1 } }];
    assert.equal(buildAssessment({ targetVersion: "4.17.12", fromVersion: "4.16.1", preflight: pf, data: d }).verdict, "fix_first");
    const pf2 = { ...pf, allOLMOperators: [{ name: "x", version: "1.0", compatible: "no" }] };
    assert.equal(buildAssessment({ targetVersion: "4.17.12", fromVersion: "4.16.1", preflight: pf2, data: d }).verdict, "blocked");
    const clean = base(); clean.vmis = [vmi("web-1", "w1", { strategy: "LiveMigrate" })]; clean.deployments = [dep("a", "shop", 2)];
    assert.equal(buildAssessment({ targetVersion: "4.16.30", fromVersion: "4.16.1", preflight: pf, data: clean }).verdict, "ready");
  });

  it("diffs a re-run against the approved assessment", () => {
    const a = buildAssessment({ targetVersion: "4.17.12", fromVersion: "4.16.21", preflight: pf, data: base() });
    const d2 = base(); d2.vmis.push(vmi("sap-vm-07", "w1", { strategy: "LiveMigrateIfPossible", migratable: false, reason: "DisksNotLiveMigratable" })); d2.deployments = [dep("redis-cart", "shop", 2)];
    const b = buildAssessment({ targetVersion: "4.17.12", fromVersion: "4.16.21", preflight: pf, data: d2 });
    const ch = diffAssessments(a, b);
    assert.ok(ch.some((c) => c.item === "VM sap-vm-07" && c.kind === "new"));
    assert.ok(ch.some((c) => /redis-cart/.test(c.item) && c.kind === "fixed"));
  });

  it("writes change text, CSVs and a printable report", () => {
    const a = { ...buildAssessment({ cluster: "cluster01", targetVersion: "4.17.12", fromVersion: "4.16.21", preflight: pf, data: base() }), id: "UPG-2026-0001" };
    const t = impactText(a);
    assert.match(t, /UPG-2026-0001/);
    assert.match(t, /restart: apps\/db-vm-01/);
    assert.match(t, /PRE-REQUISITES/);
    assert.equal(vmCsv(a).split("\n")[0], "vm,namespace,node,os,memory_gib,eviction_strategy,outcome,reason,option");
    assert.match(appCsv(a), /redis-cart,shop,Deployment,Single replica/);
    const h = reportHtml({ ...a, headline: "<b>x</b>" });
    assert.match(h, /&lt;b&gt;x/);
    assert.match(h, /UPG-2026-0001/);
  });

  it("collects with missing APIs read as empty", async () => {
    const get = async (p) => { if (p.includes("kubevirt") || p.includes("hco")) throw new Error("404"); return { items: [] }; };
    const d = await collectImpactData(get);
    assert.equal(d.kubevirtApi, false);
    assert.deepEqual(d.vmis, []);
  });
});

describe("persistent store", () => {
  beforeEach(() => _resetStore());
  it("issues readable sequential IDs and supersedes the earlier run, carrying the change over", async () => {
    assert.match(await nextId(new Date("2026-12-13T00:00:00Z")), /^UPG-2026-0001$/);
    _resetStore();
    const a = await saveAssessment({ cluster: "c1", targetVersion: "4.17.12", fromVersion: "4.16.21", at: "2026-12-13T10:00:00Z", verdict: "ready_with_impact", score: 86 });
    await updateAssessment(a.id, { change: { number: "CHG0031207", state: "Assess" } });
    const b = await saveAssessment({ cluster: "c1", targetVersion: "4.17.12", fromVersion: "4.16.21", at: "2026-12-14T02:00:00Z", verdict: "ready_with_impact", score: 84 });
    assert.notEqual(a.id, b.id);
    assert.equal(b.supersedes, a.id);
    assert.equal(b.change.number, "CHG0031207");
    assert.equal((await getAssessment(a.id)).status, "superseded");
    const list = await listAssessments({ cluster: "c1" });
    assert.equal(list[0].id, b.id);
    assert.equal(list.length, 2);
    assert.equal((await listAssessments({ cluster: "c1", includeSuperseded: false })).length, 1);
  });
});
