import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";

const root = mkdtempSync(join(tmpdir(), "pi-browser-runtime-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const dataRoot = extensionDataPath(root, "pinory-browser", "app");
const runtimesFile = join(dataRoot, "runtimes.json");
const recoveredProfile = join(dataRoot, "profiles", "recovered");
const recoveredLock = join(dataRoot, "locks", "profiles", "recovered.lock");
mkdirSync(recoveredProfile, { recursive: true });
mkdirSync(recoveredLock, { recursive: true });
writeFileSync(join(recoveredLock, "owner.json"), JSON.stringify({
  token: "old-owner",
  ownerPid: 999999,
  ownerHostname: hostname(),
  browserPid: process.pid,
  session: "recoverable",
  profileDir: recoveredProfile
}));
writeFileSync(runtimesFile, JSON.stringify({
  version: 1,
  runtimes: {
    legacy: { session: "legacy", pid: process.pid, executable: "chrome.exe" },
    owned: { session: "owned", pid: 999999, ownerPid: process.pid, browserPidVerified: false, executable: "chrome.exe" },
    recoverable: {
      session: "recoverable",
      mode: "fingerprint",
      interactionMode: "humanized",
      cdpUrl: "http://127.0.0.1:65534",
      pid: process.pid,
      ownerPid: 999999,
      ownerHostname: hostname(),
      ownedTargets: ["first-tab"],
      browserPidVerified: true,
      profileDir: recoveredProfile,
      startedAt: new Date().toISOString()
    }
  }
}));
const { BrowserManager } = await import(`../../resources/apps/pinory-browser/lib/browser-manager.mjs?runtime=${Date.now()}`);
const registry = JSON.parse(readFileSync(runtimesFile, "utf8"));
registry.runtimes.second = { ...registry.runtimes.recoverable, session: "second", ownedTargets: ["second-tab"] };
writeFileSync(runtimesFile, JSON.stringify(registry));

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("runtime pruning rejects legacy PID reuse and adopts a live managed browser", () => {
  const manager = new BrowserManager();
  assert.deepEqual(manager.environment().persistedRuntimes.map((runtime) => runtime.session).sort(), ["owned", "recoverable", "second"]);
  assert.equal(manager.profiles.size, 1);
  assert.equal(manager.get("recoverable").browser, manager.get("second").browser);
  assert.deepEqual([...manager.get("second").ownedTargets], ["second-tab"]);
  const recovered = manager.environment().activeSessions.find((runtime) => runtime.session === "recoverable");
  assert.equal(recovered?.recovered, true);
  assert.equal(recovered?.ownerPid, process.pid);
  const owner = JSON.parse(readFileSync(join(recoveredLock, "owner.json"), "utf8"));
  assert.equal(owner.ownerPid, process.pid);
  assert.equal(owner.browserPid, process.pid);
});
