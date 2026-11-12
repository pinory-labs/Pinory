import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { extensionDataEnvironment, extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";

test("project and global accounts are explicit while browser runtime is installation-scoped", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-scope-"));
  const agentDir = join(root, "userdata", ".pi");
  const projectDir = join(root, "project");
  const runtimeDir = join(root, "runtime");
  const script = `
    import { paths } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/paths.mjs", import.meta.url).href)};
    import { getAccount, saveAccount } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/storage.mjs", import.meta.url).href)};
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
      env: { ...process.env, PINORY_AGENT_DIR: agentDir, PINORY_PROJECT_DIR: projectDir, PINORY_RUNTIME_DIR: runtimeDir }
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.paths.dataRoot, extensionDataPath(projectDir, "pinory-browser", "app"));
    assert.equal(result.paths.globalDataRoot, extensionDataPath(dirname(agentDir), "pinory-browser", "app"));
    assert.equal(result.paths.workflowInputsDir, join(result.paths.dataRoot, "workflow-inputs"));
    assert.equal(result.paths.panelsDir, join(result.paths.dataRoot, "ui-panels"));
    assert.equal(result.paths.browsersDir, join(runtimeDir, "browsers"));
    assert.equal(result.paths.fingerprintInstallLock, join(runtimeDir, "browsers", "fingerprint-install.lock"));
    assert.equal(result.paths.fingerprintDir, join(runtimeDir, "browsers", "fingerprint-chromium", "150.0.7871.186", `${process.platform}-${process.arch}`));
    assert.equal(result.project.mode, "chrome");
    assert.equal(result.project.accountScope, "project");
    assert.equal(result.global.mode, "fingerprint");
    assert.equal(result.global.accountScope, "global");
    assert.equal(JSON.parse(readFileSync(result.paths.accountsFile, "utf8")).accounts.default.mode, "chrome");
    assert.equal(JSON.parse(readFileSync(result.paths.globalAccountsFile, "utf8")).accounts.default.mode, "fingerprint");
    assert.deepEqual(readdirSync(join(projectDir, ".pi", "data")), ["app.pinory-browser"]);
    assert.deepEqual(readdirSync(join(agentDir, "data")), ["app.pinory-browser"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("managed Chromium discovery only selects registered executables below its runtime directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-managed-chromium-"));
  try {
    const previous = { project: process.env.PINORY_PROJECT_DIR, runtime: process.env.PINORY_RUNTIME_DIR };
    process.env.PINORY_PROJECT_DIR = join(root, "project"); process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
    const directory = join(root, "runtime", "browsers", "chromium", "157.0.8103.50", `${process.platform}-${process.arch}`);
    const executable = join(directory, process.platform === "win32" ? "chrome.exe" : "chrome");
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, "", { encoding: "utf8" });
    writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "chromium", version: "157.0.8103.50", platform: process.platform, arch: process.arch, executable: process.platform === "win32" ? "chrome.exe" : "chrome" }));
    const { discoverManagedChromium } = await import("../../resources/apps/pinory-browser/lib/managed-chromium.mjs");
    const { withBrowserContext } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
    try {
      assert.equal(withBrowserContext({ projectDir: process.env.PINORY_PROJECT_DIR }, () => discoverManagedChromium()), executable);
      rmSync(directory, { recursive: true });
      assert.equal(withBrowserContext({ projectDir: process.env.PINORY_PROJECT_DIR }, () => discoverManagedChromium()), null);
    } finally {
      if (previous.project === undefined) delete process.env.PINORY_PROJECT_DIR; else process.env.PINORY_PROJECT_DIR = previous.project;
      if (previous.runtime === undefined) delete process.env.PINORY_RUNTIME_DIR; else process.env.PINORY_RUNTIME_DIR = previous.runtime;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent project contexts persist independently and rebuild global paths from the supplied owner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-context-"));
  const previousEnvironment = Object.fromEntries(["PINORY_PROJECT_DIR", "PINORY_AGENT_DIR", "PINORY_RUNTIME_DIR"].map(key => [key, process.env[key]]));
  process.env.PINORY_PROJECT_DIR = join(root, "default-project");
  process.env.PINORY_AGENT_DIR = join(root, "default-owner", ".pi");
  process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
  const { paths, browserPathsFor, withBrowserContext } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
  const { saveAccount, saveWorkflowRun } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
  const originalRoot = paths.dataRoot;
  try {
    await Promise.all(["project", "project-two"].map(name => {
      const projectDir = join(root, name), agentDir = join(root, `${name}-owner`, ".pi");
      return withBrowserContext({ projectDir, agentDir }, async () => {
        await Promise.resolve();
        saveAccount({ accountId: name, mode: "chrome" });
        saveAccount({ accountId: name, mode: "chrome" }, "global");
        saveWorkflowRun({ runId: "0".repeat(32), workflow: name, status: "completed" });
        assert.equal(paths.globalSkillsDir, join(agentDir, "skills"));
        assert.equal(paths.projectSkillsDir, join(projectDir, ".pi", "skills"));
        assert.equal(paths.dataRoot, extensionDataPath(projectDir, "pinory-browser", "app"));
      });
    }));
    for (const name of ["project", "project-two"]) {
      const projectDir = join(root, name), agentDir = join(root, `${name}-owner`, ".pi");
      const scoped = browserPathsFor(projectDir, agentDir);
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(scoped.accountsFile, "utf8")).accounts), [name]);
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(scoped.globalAccountsFile, "utf8")).accounts), [name]);
      assert.equal(JSON.parse(readFileSync(join(scoped.workflowRunsDir, `${"0".repeat(32)}.json`), "utf8")).workflow, name);
      assert.equal(existsSync(join(projectDir, ".pi", "data", "pinory-browser")), false);
    }
    assert.equal(paths.dataRoot, originalRoot);
  } finally {
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("standalone paths use explicit user roots instead of the package source location", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-standalone-"));
  try {
    const runtimeDir = join(root, "portable");
    const env = { ...process.env, PINORY_HOME: root, PINORY_PROJECT_DIR: root, PINORY_RUNTIME_DIR: runtimeDir };
    delete env.PINORY_AGENT_DIR;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { paths } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/paths.mjs", import.meta.url).href)};
      process.stdout.write(JSON.stringify(paths));
    `], { encoding: "utf8", env, cwd: root });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.agentRoot, join(root, ".pi"));
    assert.equal(result.dataRoot, extensionDataPath(root, "pinory-browser", "app"));
    assert.equal(result.globalDataRoot, result.dataRoot);
    assert.equal(result.runtimeRoot, runtimeDir);
    assert.deepEqual(readdirSync(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("browser paths require an explicit project root instead of falling back to cwd", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-no-project-"));
  const env = { ...process.env };
  delete env.PINORY_PROJECT_DIR;
  delete env.PINORY_HOME;
  delete env.PINORY_RUNTIME_DIR;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { paths } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/paths.mjs", import.meta.url).href)};
    process.stdout.write(paths.runtimeRoot);
  `], { encoding: "utf8", env, cwd: root });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /PINORY_PROJECT_DIR is required/);
  assert.deepEqual(readdirSync(root), []);
  rmSync(root, { recursive: true, force: true });
});

test("injected data context preserves unavailable global data and rejects another project or identity", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-browser-injected-"));
  const projectDir = join(root, "project");
  const dataDir = extensionDataPath(projectDir, "pinory-browser", "app");
  try {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { paths, browserPathsFor } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/paths.mjs", import.meta.url).href)};
      import { saveAccount } from ${JSON.stringify(new URL("../../resources/apps/pinory-browser/lib/storage.mjs", import.meta.url).href)};
      import { getExtensionDataDirectories } from ${JSON.stringify(new URL("../../resources/extension-runtime/extension-context.ts", import.meta.url).href)};
      saveAccount({accountId:'project',mode:'chrome'});
      assert.equal(paths.globalDataRoot,undefined);
      assert.throws(()=>saveAccount({accountId:'global',mode:'chrome'},'global'),/global.*unavailable/i);
      assert.throws(()=>browserPathsFor(${JSON.stringify(join(root, "other"))}),/another extension or project/);
      assert.throws(()=>getExtensionDataDirectories('other',process.env.PINORY_PROJECT_DIR),/another extension or project/);
      assert.throws(()=>getExtensionDataDirectories('pinory-browser',process.env.PINORY_PROJECT_DIR,'plugin'),/another extension or project/);
    `], { encoding: "utf8", env: { ...process.env, PINORY_PROJECT_DIR: projectDir, PINORY_AGENT_DIR: join(root, "userdata", ".pi"), PINORY_RUNTIME_DIR: join(root, "runtime"),
      ...extensionDataEnvironment("pinory-browser", "app", { project: dataDir, default: dataDir }) } });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dataDir, "accounts.json"), "utf8")).accounts), ["project"]);
    assert.equal(existsSync(join(root, "userdata", ".pi", "data")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
