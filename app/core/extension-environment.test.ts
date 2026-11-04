import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { createMappedExtensionEnvironment, prepareExtensionPackageForLinuxWorker } from "./extension-environment.ts";

test("isolated extension environments use container paths and map only caller variables", () => {
  const windows = process.platform === "win32";
  const projectDir = windows ? "F:\\Pinory\\project" : "/pinory/project";
  const extensionData = windows
    ? `${projectDir}\\.pi\\data\\app.zaoan-cashier`
    : `${projectDir}/.pi/data/app.zaoan-cashier`;
  const hostRuntimeHome = windows ? "F:\\Pinory\\userdata\\runtime-home" : "/pinory/userdata/runtime-home";
  const mapper = new ExecutionPathMapper("mapped", [{ source: projectDir, target: "/workspace" }]);
  const runtimeHome = "/workspace/.pi/data/app.zaoan-cashier/runtime-home";
  const env = createMappedExtensionEnvironment({
    root: "/pinory", home: runtimeHome, agent: `${runtimeHome}/.pi`, runtime: "/pinory/runtime",
    runtimeHome, cache: `${runtimeHome}/cache`, state: `${runtimeHome}/.pi/pinory`, logs: `${runtimeHome}/logs`
  }, {
    APPDATA: `${hostRuntimeHome}${windows ? "\\AppData\\Roaming" : "/AppData/Roaming"}`,
    LOCALAPPDATA: `${hostRuntimeHome}${windows ? "\\AppData\\Local" : "/AppData/Local"}`,
    USERPROFILE: hostRuntimeHome,
    TEMP: hostRuntimeHome,
    LANG: "zh_CN.UTF-8",
    APP_DATA_PATH: extensionData
  }, mapper, { platform: "linux", arch: "x64", executable: "/usr/bin/node" });

  assert.equal(env.HOME, runtimeHome);
  assert.equal(env.APPDATA, undefined);
  assert.equal(env.LOCALAPPDATA, undefined);
  assert.equal(env.TEMP, "/tmp");
  assert.equal(env.TMP, "/tmp");
  assert.equal(env.TMPDIR, "/tmp");
  assert.equal(env.LANG, "zh_CN.UTF-8");
  assert.equal(env.APP_DATA_PATH, "/workspace/.pi/data/app.zaoan-cashier");
  assert.throws(() => createMappedExtensionEnvironment({
    root: "/pinory", home: runtimeHome, agent: `${runtimeHome}/.pi`, runtime: "/pinory/runtime",
    runtimeHome, cache: `${runtimeHome}/cache`, state: `${runtimeHome}/.pi/pinory`, logs: `${runtimeHome}/logs`
  }, { APP_DATA_PATH: windows ? "G:\\outside\\private" : "/outside/private" }, mapper,
  { platform: "linux", arch: "x64", executable: "/usr/bin/node" }),
    /not covered by an execution mount/);
});

test("local Windows runtime keeps its managed APPDATA layout", () => {
  const root = "F:\\Pinory";
  const runtimeHome = `${root}\\userdata\\runtime-home`;
  const env = runtimeEnvironment({
    root, home: `${root}\\userdata`, agent: `${root}\\userdata\\.pi`, runtime: `${root}\\runtime`,
    runtimeHome, cache: `${root}\\userdata\\.pi\\cache`, state: `${root}\\userdata\\.pi\\pinory`,
    logs: `${root}\\userdata\\logs`
  }, { APPDATA: "C:\\Users\\user\\AppData\\Roaming" }, { platform: "win32", arch: "x64", executable: "C:\\node\\node.exe" });

  assert.equal(env.APPDATA, `${runtimeHome}\\AppData\\Roaming`);
  assert.equal(env.LOCALAPPDATA, `${runtimeHome}\\AppData\\Local`);
});

test("Linux Worker dependency preparation skips an extra Runner when the package declares no dependencies", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-no-dependencies-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  try {
    const result = await prepareExtensionPackageForLinuxWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization: undefined as never });
    assert.deepEqual(result, { packageRoot });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Linux Worker dependency preparation still requires the package lock before starting a Runner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependencies-without-lock-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", dependencies: { zod: "4.3.6" } }));
  try {
    await assert.rejects(prepareExtensionPackageForLinuxWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization: undefined as never }), /缺少 package-lock\.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
