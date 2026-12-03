import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, serviceRefs, externalHosts } from "../../src/services/knowledge-graph/builder.js";
import { dependsOn, imageUsage } from "../../src/services/knowledge-graph/analyses.js";
import { splitImage, packagesOf, labelsOf, diffPackages } from "../../src/services/image-sbom.js";

const pod = (ns, name, rs, labels, containers, o = {}) => ({ metadata: { namespace: ns, name, labels, ownerReferences: [{ kind: "ReplicaSet", name: rs }] }, spec: { nodeName: "w1", containers, volumes: o.volumes || [] }, status: { phase: "Running", containerStatuses: [{ ready: o.ready ?? true, restartCount: o.restarts || 0 }] } });
const svc = (ns, name, sel) => ({ metadata: { namespace: ns, name }, spec: { selector: sel } });
const raw = {
  namespaces: [{ metadata: { name: "mlflow" } }, { metadata: { name: "ml" } }],
  pods: [
    pod("mlflow", "mlflow-server-5b8c7d9f4-q2wrt", "mlflow-server-5b8c7d9f4", { app: "mlflow-server" }, [{ name: "mlflow-server", image: "quay.io/tcs/mlflow-server:2.16.2", resources: { limits: { memory: "389Mi" } },
      env: [{ name: "MLFLOW_BACKEND_STORE_URI", value: "postgresql://mlflow:pw@postgres-mlflow:5432/mlflow" }, { name: "GREETING", value: "postgres-mlflow is great" }, { name: "OIDC_URL", value: "https://login.example.com/realms/x" }],
      envFrom: [{ configMapRef: { name: "mlflow-config" } }] }], { ready: false, restarts: 14 }),
    pod("mlflow", "mlflow-server-5b8c7d9f4-x7k2p", "mlflow-server-5b8c7d9f4", { app: "mlflow-server" }, [{ name: "mlflow-server", image: "quay.io/tcs/mlflow-server:2.16.2", resources: { limits: { memory: "389Mi" } } }]),
    pod("mlflow", "postgres-mlflow-0", "x", { app: "postgres-mlflow" }, [{ name: "pg", image: "postgres:16" }], { volumes: [{ persistentVolumeClaim: { claimName: "postgres-data" } }] }),
    pod("mlflow", "minio-6c5b4d7f2-zzzzz", "minio-6c5b4d7f2", { app: "minio" }, [{ name: "minio", image: "minio:1" }]),
    pod("ml", "training-pipeline-7f4d9c8b6-w2b7c", "training-pipeline-7f4d9c8b6", { app: "training" }, [{ name: "t", image: "train:1", env: [{ name: "MLFLOW_TRACKING_URI", value: "http://mlflow-server.mlflow.svc:5000" }] }]),
  ],
  services: [svc("mlflow", "mlflow-server", { app: "mlflow-server" }), svc("mlflow", "postgres-mlflow", { app: "postgres-mlflow" }), svc("mlflow", "minio", { app: "minio" })],
  configmaps: [{ metadata: { namespace: "mlflow", name: "mlflow-config" }, data: { MLFLOW_S3_ENDPOINT_URL: "http://minio:9000" } }],
  routes: [{ metadata: { namespace: "mlflow", name: "mlflow-server" }, spec: { host: "mlflow.apps", to: { name: "mlflow-server" } } }],
  pvcs: [{ metadata: { namespace: "mlflow", name: "postgres-data" }, spec: {} }],
};

describe("call links from configuration", () => {
  const idx = new Map([["mlflow/postgres-mlflow", "S1"], ["mlflow/minio", "S2"], ["mlflow/mlflow-server", "S3"]]);
  it("finds services named as hosts, not as words", () => {
    assert.deepEqual(serviceRefs("postgresql://u:p@postgres-mlflow:5432/db", "mlflow", idx), ["S1"]);
    assert.deepEqual(serviceRefs("minio", "mlflow", idx), ["S2"]);
    assert.deepEqual(serviceRefs("http://mlflow-server.mlflow.svc:5000", "ml", idx), ["S3"]);
    assert.deepEqual(serviceRefs("postgres-mlflow is great", "mlflow", idx), [], "a word in a sentence is not a call");
    assert.deepEqual(externalHosts("https://login.example.com/realms/x and http://minio:9000"), ["login.example.com"]);
  });
  it("draws who calls it, what it calls, the pods behind the service and where callees keep data", () => {
    const g = buildGraph(raw, { cluster: "Cluster01" });
    const d = dependsOn(g, { ns: "mlflow", name: "mlflow-server" });
    assert.deepEqual(d.capacity, { ready: 1, total: 2 });
    assert.equal(d.pods.find((p) => !p.ready).restarts, 14);
    assert.deepEqual(d.callers.map((c) => [c.name, c.key]), [["training-pipeline", "MLFLOW_TRACKING_URI"]]);
    const calls = Object.fromEntries(d.calls.map((c) => [c.name, c]));
    assert.equal(calls["postgres-mlflow"].key, "MLFLOW_BACKEND_STORE_URI");
    assert.deepEqual(calls["postgres-mlflow"].stores, ["postgres-data"]);
    assert.equal(calls.minio.source, "ConfigMap mlflow-config");
    assert.equal(calls["login.example.com"].kind, "External");
    assert.equal(d.memLimit, "389Mi");
    assert.equal(d.behind[0].pods.length, 2);
  });
  it("finds where an image runs on the cluster, with its limit and health", () => {
    const g = buildGraph(raw, { cluster: "Cluster01" });
    const u = imageUsage(g, { repo: "quay.io/tcs/mlflow-server" });
    assert.deepEqual(u.map((x) => [x.workload, x.tag, x.memLimit, x.pods, x.ready, x.restarts]), [["mlflow-server", "2.16.2", "389Mi", 2, 1, 14]]);
  });
});

describe("what's inside an image (Trivy SBOM)", () => {
  const bom = { metadata: { component: { properties: [{ name: "aquasecurity:trivy:Labels:org.opencontainers.image.source", value: "https://github.com/tcs/mlflow-platform" }, { name: "aquasecurity:trivy:Labels:org.opencontainers.image.revision", value: "4e1b9c2" }] } },
    components: [{ name: "mlflow", version: "2.16.2", purl: "pkg:pypi/mlflow@2.16.2" }, { name: "pyarrow", version: "16.1.0", purl: "pkg:pypi/pyarrow@16.1.0" }, { name: "ubi", type: "operating-system" }] };
  it("reads packages, build labels and what changed", () => {
    assert.deepEqual(splitImage("quay.io/tcs/mlflow-server:2.16.2"), { repo: "quay.io/tcs/mlflow-server", tag: "2.16.2", digest: null });
    const p = packagesOf(bom);
    assert.deepEqual(p.map((x) => [x.name, x.type]), [["mlflow", "pypi"], ["pyarrow", "pypi"]]);
    assert.equal(labelsOf(bom).source, "https://github.com/tcs/mlflow-platform");
    assert.equal(labelsOf(bom).revision, "4e1b9c2");
    const d = diffPackages([{ name: "mlflow", version: "2.15.1", type: "pypi" }, { name: "six", version: "1", type: "pypi" }], p);
    assert.deepEqual(d.changed, [{ name: "mlflow", from: "2.15.1", to: "2.16.2" }]);
    assert.deepEqual(d.added.map((x) => x.name), ["pyarrow"]); assert.deepEqual(d.removed.map((x) => x.name), ["six"]);
  });
});
