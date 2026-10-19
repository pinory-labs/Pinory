import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-selection-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { BrowserManager, discoverChrome, discoverSystemChrome } = await import("../../resources/extensions/pinory-browser/lib/browser-manager.mjs");
const executableName = process.platform === "win32" ? "chrome.exe" : process.platform === "darwin" ? "Chromium" : "chrome";
const runtimeExecutable = join(process.env.PINORY_RUNTIME_DIR, "browsers", "chromium", "test-build", executableName);
const manager = new BrowserManager();

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("Chrome discovery and environment prefer the runtime browser over system Chrome", () => {
  mkdirSync(dirname(runtimeExecutable), { recursive: true });
  writeFileSync(runtimeExecutable, "runtime selection fixture");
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

test("an explicit invalid browserPath fails instead of falling back to runtime or system", async () => {
  mkdirSync(dirname(runtimeExecutable), { recursive: true });
  writeFileSync(runtimeExecutable, "runtime selection fixture");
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
