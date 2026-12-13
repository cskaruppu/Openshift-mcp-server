import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseImage, credsFor, imageExists, memoryCheck, probeCheck, evaluate, messages, safeLimit, DEFAULT_SETTINGS } from "../../src/services/precheck.js";

const res = (status, headers = {}, body = null) => ({ status, ok: status < 300, headers: { get: (k) => headers[k.toLowerCase()] || null }, json: async () => body });

describe("image references and registry lookup", () => {
  it("parses Docker Hub, Quay and digests", () => {
    assert.deepEqual(parseImage("redis:alpine"), { registry: "registry-1.docker.io", repo: "library/redis", tag: "alpine", digest: null, ref: "redis:alpine" });
    assert.equal(parseImage("quay.io/karuppucs/mcp-dashboard:latest").registry, "quay.io");
    assert.equal(parseImage("gcr.io/google-samples/microservices-demo/cartservice@sha256:abc").digest, "sha256:abc");
    assert.equal(parseImage("localhost:5000/app").tag, "latest");
  });
  it("finds credentials in a pull secret", () => {
    assert.equal(credsFor({ auths: { "quay.io": { auth: "dTpw" } } }, "quay.io"), "dTpw");
    assert.equal(credsFor({ auths: { "https://index.docker.io/v1/": { username: "u", password: "p" } } }, "registry-1.docker.io"), Buffer.from("u:p").toString("base64"));
  });
  it("404 → fails; token flow → passes; unreachable → not checked (never blocks)", async () => {
    const calls = [];
    const fetchImpl = async (url, o) => {
      calls.push(url);
      if (url.startsWith("https://auth.docker.io/")) return res(200, {}, { token: "t" });
      if (!o.headers.Authorization) return res(401, { "www-authenticate": 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/redis:pull"' });
      return url.endsWith("/no-such-tag") ? res(404) : res(200);
    };
    assert.equal((await imageExists("redis:no-such-tag", { fetchImpl })).status, "fail");
    assert.equal((await imageExists("redis:alpine", { fetchImpl })).status, "pass");
    assert.ok(calls.some((u) => u.startsWith("https://auth.docker.io/token?")));
    const down = await imageExists("quay.io/x/y:1", { fetchImpl: async () => { throw new Error("ENOTFOUND"); } });
    assert.equal(down.status, "unknown");
  });
  it("OpenShift's internal registry is read through ImageStreamTags", async () => {
    const r = await imageExists("image-registry.openshift-image-registry.svc:5000/shop/cart:v2", { istag: async (ns, name, tag) => ns === "shop" && name === "cart" && tag === "v1" });
    assert.equal(r.status, "fail");
  });
});

describe("workload checks", () => {
  it("memory below the measured peak fails with a safe value", () => {
    const r = memoryCheck("20Mi", 96);
    assert.equal(r.status, "fail"); assert.equal(r.safe, "128Mi"); assert.equal(safeLimit(96), "128Mi");
    assert.equal(memoryCheck("256Mi", 96).status, "pass");
    assert.equal(memoryCheck("100Mi", 96).status, "warn");
    assert.equal(memoryCheck("20Mi", null).status, "unknown");
  });
  it("probe ports must be declared by the container", () => {
    const c = (port) => ({ containers: [{ name: "server", ports: [{ containerPort: 3550, name: "grpc" }], readinessProbe: { tcpSocket: { port } } }] });
    assert.equal(probeCheck(c(9999)).status, "fail");
    assert.equal(probeCheck(c(3550)).status, "pass");
    assert.equal(probeCheck(c("grpc")).status, "pass");
    assert.equal(probeCheck({ containers: [{ name: "x" }] }).status, "warn");
  });
});

describe("the verdict", () => {
  const input = { image: "redis:no-such-tag", previousImage: "redis:alpine", imageResult: { status: "fail", detail: "redis:no-such-tag: manifest unknown (registry answered 404)" }, podSpec: { containers: [{ name: "redis", ports: [{ containerPort: 6379 }], readinessProbe: { tcpSocket: { port: 6379 } } }] }, replicas: 1, tier: 1, at: "2026-12-13T23:00:00Z" };
  it("warn mode never holds; enforce holds a failing change", () => {
    assert.equal(evaluate(input, { ...DEFAULT_SETTINGS, mode: "warn" }).verdict, "warn");
    const e = evaluate(input, { ...DEFAULT_SETTINGS, mode: "enforce" });
    assert.equal(e.verdict, "hold"); assert.deepEqual(e.fails, ["image"]);
    assert.match(e.todo[0], /redis:alpine/);
    assert.ok(e.checks.some((c) => c.id === "replicas" && c.status === "warn"));
    assert.equal(evaluate(input, { ...DEFAULT_SETTINGS, mode: "off" }).verdict, "allow");
  });
  it("a check switched off is not run; an unknown never holds", () => {
    const e = evaluate(input, { mode: "enforce", checks: { ...DEFAULT_SETTINGS.checks, image: false } });
    assert.ok(!e.checks.some((c) => c.id === "image")); assert.notEqual(e.verdict, "hold");
    assert.notEqual(evaluate({ ...input, imageResult: { status: "unknown", detail: "not reachable" } }, { ...DEFAULT_SETTINGS, mode: "enforce" }).verdict, "hold");
  });
  it("admission messages name the problem", () => {
    const m = messages(evaluate(input, { ...DEFAULT_SETTINGS, mode: "enforce" }), { workload: "online-boutique/redis-cart" });
    assert.match(m[0], /online-boutique\/redis-cart.*manifest unknown/);
  });
});
