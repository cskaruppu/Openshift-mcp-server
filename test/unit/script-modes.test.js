import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Shell scripts must stay executable in git (mode 100755), or every checkout
// needs a chmod +x before ./deploy.sh works.
describe("shell scripts are executable in git", () => {
  it("every tracked .sh file has mode 100755", (t) => {
    let out;
    try { out = execFileSync("git", ["ls-files", "-s", "--", "*.sh"], { encoding: "utf8" }); } catch { t.skip("git not available"); return; }
    const bad = out.split("\n").filter(Boolean).filter((l) => !l.startsWith("100755")).map((l) => l.split("\t")[1]);
    assert.deepEqual(bad, [], `Not executable in git — run: git update-index --chmod=+x ${bad.join(" ")}`);
  });
});
