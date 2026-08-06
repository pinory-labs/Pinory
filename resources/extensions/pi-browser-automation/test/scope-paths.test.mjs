import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const pluginRoot = resolve(import.meta.dirname, "..");

test("project and global accounts are explicit while browser runtime is installation-scoped", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-scope-"));
  const agentDir = join(root, "userdata", ".pi");
  const projectDir = join(root, "project");
  const runtimeDir = join(root, "runtime");
  const script = `
    import { paths } from ${JSON.stringify(new URL("../lib/paths.mjs", import.meta.url).href)};
    import { getAccount, saveAccount } from ${JSON.stringify(new URL("../lib/storage.mjs", import.meta.url).href)};
    saveAccount({ accountId: "default", mode: "chrome" });
    saveAccount({ accountId: "default", mode: "fingerprint", fingerprintSeed: 7 }, "global");
    process.stdout.write(JSON.stringify({
      paths,
      project: getAccount("default"),
      global: getAccount("default", "global")
    }));
  `;
  try {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, PIAGENTUI_AGENT_DIR: agentDir, PIAGENTUI_PROJECT_DIR: projectDir, PIAGENTUI_RUNTIME_DIR: runtimeDir }
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.paths.dataRoot, join(projectDir, ".pi", "data", "pi-browser-automation"));
    assert.equal(result.paths.globalDataRoot, join(agentDir, "data", "pi-browser-automation"));
    assert.equal(result.paths.fingerprintDir, join(runtimeDir, "browsers", "fingerprint-chromium"));
    assert.equal(result.project.mode, "chrome");
    assert.equal(result.project.accountScope, "project");
    assert.equal(result.global.mode, "fingerprint");
    assert.equal(result.global.accountScope, "global");
    assert.equal(JSON.parse(readFileSync(result.paths.accountsFile, "utf8")).accounts.default.mode, "chrome");
    assert.equal(JSON.parse(readFileSync(result.paths.globalAccountsFile, "utf8")).accounts.default.mode, "fingerprint");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
