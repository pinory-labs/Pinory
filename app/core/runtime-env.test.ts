import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import test from "node:test";
import { cacheDir, runtimeBashDir, runtimeHomeDir, runtimeNodeDir, runtimePythonDir } from "./paths.ts";
import { createPinoryEnvironment, prependPathEntries } from "./runtime-env.ts";

test("selected runtime paths take precedence without duplicating inherited entries", () => {
  const runtimeNodeBin = "runtime-node-bin";
  const hostGitCmdDir = "host-git-cmd";
  const systemDir = "system-bin";
  const result = prependPathEntries(
    [hostGitCmdDir, systemDir, runtimeNodeBin].join(delimiter),
    [runtimeNodeBin]
  ).split(delimiter);

  assert.deepEqual(result, [
    runtimeNodeBin,
    hostGitCmdDir,
    systemDir
  ]);
});

test("Agent commands keep the explicitly selected Pinory Node ahead of the runtime default", () => {
  const explicitNode = process.execPath;
  const environment = createPinoryEnvironment({ PINORY_NODE: explicitNode, PATH: "" });
  assert.equal(environment.PATH!.split(delimiter)[0], dirname(explicitNode));
});

test("Windows PATH keeps the host Git installation and does not add the Bash runtime", { skip: process.platform !== "win32" }, () => {
  const systemDir = join(process.env.SystemRoot!, "System32");
  const hostGitCmdDir = join(tmpdir(), "host-git", "cmd");
  const hostGitUsrDir = join(tmpdir(), "host-git", "usr", "bin");
  const environment = createPinoryEnvironment({ PATH: [
    hostGitCmdDir,
    hostGitUsrDir,
    systemDir,
  ].join(delimiter) });
  const entries = environment.PATH!.split(delimiter);
  assert.equal(entries.includes(hostGitCmdDir), true);
  assert.equal(entries.includes(hostGitUsrDir), true);
  assert.equal(entries.some(entry => entry.toLowerCase() === join(runtimeBashDir, "usr", "bin").toLowerCase()), false);
  assert.ok(entries.includes(systemDir));
  const repeated = createPinoryEnvironment({ PATH: environment.PATH });
  assert.equal(repeated.PATH, environment.PATH);
});

test("Windows batches keep native commands and the host Git path while Python uses its dispatcher", { skip: process.platform !== "win32" }, () => {
  const systemDir = join(process.env.SystemRoot!, "System32");
  const hostGitCmdDir = join(tmpdir(), "host-git", "cmd");
  const environment = createPinoryEnvironment({ PATH: [
    hostGitCmdDir, process.env.PATH
  ].join(delimiter) });
  for (const name of ["bash", "expand", "find", "hostname", "reset", "sort", "tar", "timeout", "whoami"]) {
    const expected = join(systemDir, `${name}.exe`);
    if (!existsSync(expected)) continue;
    const found = spawnSync(join(systemDir, "where.exe"), [name], { env: environment, encoding: "utf8", windowsHide: true });
    assert.equal(found.status, 0, found.stderr);
    assert.equal(found.stdout.trim().split(/\r?\n/)[0].toLowerCase(), expected.toLowerCase(), name);
  }
  assert.ok(environment.PATH!.split(delimiter).includes(hostGitCmdDir));
  assert.equal(environment.PATH!.split(delimiter).some(entry => entry.toLowerCase().includes("\\runtime\\git\\")), false);
  for (const [name, directory] of [["node", runtimeNodeDir]]) {
    if (!existsSync(join(directory, `${name}.exe`))) continue;
    const found = spawnSync(join(systemDir, "where.exe"), [name], { env: environment, encoding: "utf8", windowsHide: true });
    assert.equal(found.status, 0, found.stderr);
    assert.equal(found.stdout.trim().split(/\r?\n/)[0].toLowerCase(), join(directory, `${name}.exe`).toLowerCase(), name);
  }
  if (existsSync(join(runtimePythonDir, "python.exe"))) {
    const python = spawnSync(join(systemDir, "cmd.exe"), ["/d", "/c", "python --version"], { env: environment, encoding: "utf8", windowsHide: true });
    assert.equal(python.status, 0, python.stderr);
    assert.equal(python.stdout.trim(), `Python ${basename(dirname(runtimePythonDir))}`);
  }
  const root = mkdtempSync(join(tmpdir(), "pinory-native-batch-"));
  try {
    const batch = join(root, "commands.cmd");
    writeFileSync(batch, '@echo off\r\n(echo a&echo b)|sort /R\r\nif errorlevel 1 exit /b 1\r\necho x|find /I "x"\r\n');
    const result = spawnSync(join(systemDir, "cmd.exe"), ["/d", "/c", batch], { env: environment, encoding: "utf8", windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/).map(line => line.trim()), ["b", "a", "x"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("portable child processes share one cache root while keeping their HOME separate", () => {
  const environment = createPinoryEnvironment({
    HOME: "outside-home",
    USERPROFILE: "outside-profile",
    APPDATA: "outside-appdata",
    LOCALAPPDATA: "outside-localappdata"
  });

  assert.equal(environment.HOME, runtimeHomeDir);
  assert.equal(environment.USERPROFILE, runtimeHomeDir);
  assert.equal(environment.PINORY_CACHE_DIR, cacheDir);
  assert.equal(environment.XDG_CACHE_HOME, join(cacheDir, "xdg"));
  assert.equal(environment.COREPACK_HOME, join(cacheDir, "corepack"));
  assert.equal(environment.NPM_CONFIG_CACHE, join(cacheDir, "npm-cache"));
  assert.equal(environment.NPM_CONFIG_STORE_DIR, join(cacheDir, "pnpm-store"));
  assert.equal(environment.PNPM_STORE_DIR, join(cacheDir, "pnpm-store"));
  assert.equal(environment.PIP_CACHE_DIR, join(cacheDir, "pip-cache"));
  assert.equal(environment.NPM_CONFIG_PREFIX, join(runtimeHomeDir, "npm-global"));
  if (process.platform === "win32") {
    assert.equal(environment.APPDATA, join(runtimeHomeDir, "AppData", "Roaming"));
    assert.equal(environment.LOCALAPPDATA, join(runtimeHomeDir, "AppData", "Local"));
    assert.equal(environment.TEMP, join(runtimeHomeDir, "Temp"));
  }
});
