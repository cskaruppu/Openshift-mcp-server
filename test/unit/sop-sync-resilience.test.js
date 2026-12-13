import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getFileBytes, netReason } from "../../src/services/remediation/git-providers.js";
import { syncSource, listDocuments, getDocument, _resetSopLibrary } from "../../src/services/sop-library.js";

const md = (id, extra = "") => Buffer.from(`---\nid: ${id}\ntitle: ${id}\n---\n# ${id}\n## 1. Symptoms\ntext ${extra}\n`);
const dropped = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });

describe("Git requests survive a dropped connection", () => {
  it("retries 'fetch failed' and succeeds", async () => {
    process.env.T_TEST = "x"; process.env.GIT_RETRIES = "3";
    let n = 0;
    const fetchImpl = async () => { if (++n < 3) throw dropped(); return new Response(JSON.stringify({ content: Buffer.from("hello").toString("base64"), sha: "s1" }), { status: 200 }); };
    const r = await getFileBytes({ provider: "github", apiBase: "https://api.example", path: "o/r", tokenEnv: "T_TEST" }, "main", "a.md", { fetchImpl });
    assert.equal(r.data.toString(), "hello"); assert.equal(n, 3);
  });
  it("gives the real reason instead of 'fetch failed'", async () => {
    process.env.GIT_RETRIES = "2";
    const fetchImpl = async () => { throw dropped(); };
    await assert.rejects(() => getFileBytes({ provider: "github", apiBase: "https://api.example", path: "o/r", tokenEnv: "T_TEST" }, "main", "a.md", { fetchImpl }), /ECONNRESET.*after 2 tries/);
    assert.match(netReason(Object.assign(new TypeError("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } })), /TLS certificate/);
    assert.match(netReason(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })), /resolve/);
  });
});

describe("SOP sync: partial failures and unchanged files", () => {
  beforeEach(() => _resetSopLibrary());
  const repoOf = { parseRepoUrl: () => ({ provider: "github", configured: true, webUrl: "https://github.com/o/r" }), defaultBranch: async () => "main" };
  it("a file that cannot be read keeps its previous version, the rest syncs, nothing is removed", async () => {
    const files = { "sops/a.md": md("SOP-A"), "sops/b.md": md("SOP-B") };
    let fail = false, downloads = 0;
    const git = { ...repoOf, listFilesWithSha: async () => Object.keys(files).map((p) => ({ path: p, sha: `${p}-${files[p].length}` })),
      getFileBytes: async (r, ref, p) => { downloads++; if (fail && p === "sops/b.md") throw new Error("github GET /contents: ECONNRESET (after 3 tries)"); return { data: files[p], sha: "x" }; } };
    assert.equal((await syncSource({ id: "g", kind: "git", repo: "u" }, { git })).added, 2);
    // Next sync, nothing changed: no downloads at all.
    downloads = 0;
    const same = await syncSource({ id: "g", kind: "git", repo: "u" }, { git });
    assert.equal(downloads, 0); assert.equal(same.unchanged, 2);
    // a.md changes, b.md fails to download.
    files["sops/a.md"] = md("SOP-A", "changed"); files["sops/b.md"] = md("SOP-B", "changed too"); fail = true;
    const out = await syncSource({ id: "g", kind: "git", repo: "u" }, { git });
    assert.equal(out.added, 1); assert.equal(out.failed, 1); assert.equal(out.removed, 0);
    assert.ok(await getDocument("SOP-B"), "kept its previous version");
    assert.equal((await listDocuments()).length, 2);
  });
  it("Add source, Sync now and the timer share one running sync", async () => {
    let lists = 0;
    const git = { ...repoOf, listFilesWithSha: async () => { lists++; await new Promise((r) => setTimeout(r, 30)); return [{ path: "a.md", sha: "1" }]; }, getFileBytes: async () => ({ data: md("SOP-A"), sha: "1" }) };
    const [x, y] = await Promise.all([syncSource({ id: "g", kind: "git", repo: "u" }, { git }), syncSource({ id: "g", kind: "git", repo: "u" }, { git })]);
    assert.equal(lists, 1); assert.equal(x, y);
  });
});
