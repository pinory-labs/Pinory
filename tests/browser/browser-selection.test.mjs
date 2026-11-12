import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-selection-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { BrowserManager, discoverChrome, discoverFingerprint, discoverSystemChrome } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
const executableName = process.platform === "win32" ? "chrome.exe" : process.platform === "darwin" ? "Chromium" : "chrome";
const { paths } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
const chromiumDir = join(paths.browsersDir, "chromium", "150.0.7871.186", `${process.platform}-${process.arch}`);
const runtimeExecutable = join(chromiumDir, executableName);
function seedChromium() {
  mkdirSync(dirname(runtimeExecutable), { recursive: true });
  writeFileSync(runtimeExecutable, "runtime selection fixture");
  writeFileSync(join(chromiumDir, ".pinory-runtime.json"), JSON.stringify({ language: "chromium", version: chromiumDir.split(/[\\/]/).at(-2),
    platform: process.platform, arch: process.arch, executable: executableName }));
}
const manager = new BrowserManager();

test("missing fingerprint browser and direct installers never download from a normal Worker", async () => {
  if (process.arch === "x64" && ["win32", "linux"].includes(process.platform)) {
    await assert.rejects(manager.launch({ session: "missing-fingerprint", mode: "fingerprint", headed: false }), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
  }
  const { installFingerprintChromium } = await import("../../resources/apps/pinory-browser/lib/fingerprint-installer.mjs");
  const { installManagedChromium } = await import("../../resources/apps/pinory-browser/lib/managed-chromium.mjs");
  await assert.rejects(installFingerprintChromium({ confirm: true }), /host-authorized/);
  await assert.rejects(installManagedChromium(), /host-authorized/);
  assert.equal(manager.sessions.size, 0);
});

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("Chrome discovery and environment prefer the runtime browser over system Chrome", () => {
  seedChromium();
  try {
    assert.equal(discoverChrome(), runtimeExecutable);
    const environment = manager.environment();
    assert.deepEqual(environment.chrome, { available: true, path: runtimeExecutable, source: "runtime" });
    assert.equal(environment.managedChromium.path, runtimeExecutable);
    assert.equal(environment.platformSupport.chrome.available, true);
    assert.equal(environment.systemChrome.path ?? null, discoverSystemChrome());
  } finally {
    rmSync(runtimeExecutable);
  }
});

test("Chrome discovery uses the system browser when runtime Chromium is missing", () => {
  const systemExecutable = discoverSystemChrome();
  assert.equal(discoverChrome(), systemExecutable);
  assert.deepEqual(manager.environment().chrome, systemExecutable
    ? { available: true, path: systemExecutable, source: "system" }
    : { available: false });
});

test("fingerprint discovery resolves an executable nested in its versioned runtime package", async () => {
  if (process.arch !== "x64" || !["win32", "linux"].includes(process.platform)) return;
  const { fingerprintVersion } = await import("../../resources/apps/pinory-browser/lib/fingerprint-build.mjs");
  const directory = join(process.env.PINORY_RUNTIME_DIR, "browsers", "fingerprint-chromium", fingerprintVersion, `${process.platform}-${process.arch}`);
  const executable = join(directory, "package", executableName);
  mkdirSync(join(directory, "package"), { recursive: true });
  writeFileSync(executable, "fingerprint runtime selection fixture");
  assert.equal(discoverFingerprint(), null);
  writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: fingerprintVersion,
    platform: process.platform, arch: process.arch, executable: `package/${executableName}` }));
  try { assert.equal(discoverFingerprint(), executable); }
  finally { rmSync(directory, { recursive: true, force: true }); }
});

test("an explicit invalid browserPath fails instead of falling back to runtime or system", async () => {
  seedChromium();
  try {
    const configuredPath = join(root, "explicit-missing-browser");
    await assert.rejects(manager.launch({
      session: "explicit-path",
      mode: "chrome",
      headed: false,
      transientAccount: { mode: "chrome", browserPath: configuredPath }
    }), { message: `configured browserPath does not exist: ${configuredPath}` });
    assert.equal(manager.sessions.size, 0);
  } finally {
    rmSync(runtimeExecutable);
  }
});
