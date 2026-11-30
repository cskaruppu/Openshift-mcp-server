import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatCacheScope } from "../../src/utils/chat-cache-scope.js";
import { redisOptions } from "../../src/utils/cache.js";

const roles = { alice: "admin", bob: "viewer", carol: "viewer", dave: "operator" };
const nss = { bob: ["payments"], carol: ["payments", "web"] };
const deps = { getRole: (n) => roles[n] || "viewer", getNamespaces: (n) => nss[n] || [] };

describe("chat cache scope", () => {
  it("separates an admin from a namespace-limited viewer", () => {
    assert.notEqual(chatCacheScope({ name: "alice" }, deps), chatCacheScope({ name: "bob" }, deps));
  });
  it("separates viewers with different namespaces", () => {
    assert.notEqual(chatCacheScope({ name: "bob" }, deps), chatCacheScope({ name: "carol" }, deps));
  });
  it("shares a bucket for people with the same role and namespaces", () => {
    const d = { ...deps, getNamespaces: (n) => (n === "x" ? ["web", "payments"] : ["payments", "web"]) };
    assert.equal(chatCacheScope({ name: "carol" }, d), chatCacheScope({ name: "x" }, d));
  });
  it("separates roles and token sign-in", () => {
    assert.notEqual(chatCacheScope({ name: "dave" }, deps), chatCacheScope({ name: "zed" }, deps));
    assert.notEqual(chatCacheScope({ name: "alice" }, deps), chatCacheScope({ name: "alice", method: "token" }, deps));
  });
  it("gives anonymous callers their own bucket", () => {
    assert.equal(chatCacheScope(null, deps), "anon");
  });
});

describe("redis connection options", () => {
  it("takes the password from REDIS_PASSWORD", () => {
    assert.equal(redisOptions({ REDIS_URL: "redis://h:6379", REDIS_PASSWORD: "pw" }).password, "pw");
    assert.equal(redisOptions({ REDIS_URL: "redis://h:6379" }).password, undefined);
  });
  it("turns on TLS with the service CA for rediss://", () => {
    const o = redisOptions({ REDIS_URL: "rediss://h:6379" }, (f) => {
      if (f.endsWith("service-ca.crt")) return "CA";
      throw new Error("missing");
    });
    assert.deepEqual(o.tls, { ca: "CA" });
    assert.equal(redisOptions({ REDIS_URL: "redis://h:6379" }).tls, undefined);
  });
});
