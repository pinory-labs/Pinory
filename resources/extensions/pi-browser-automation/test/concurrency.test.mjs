import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "pi-browser-concurrency-"));
process.env.PI_BROWSER_AUTOMATION_PI_ROOT = root;
const storageUrl = pathToFileURL(resolve("lib/storage.mjs")).href;
const { readAccounts } = await import(`${storageUrl}?parent=${Date.now()}`);
const { acquireDirectoryLock } = await import(`../lib/file-lock.mjs?lock=${Date.now()}`);

 test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("account registry preserves concurrent child-process writes", async () => {
  const children = Array.from({ length: 8 }, (_, index) => runChild(`
    import { saveAccount } from ${JSON.stringify(storageUrl)};
    saveAccount({ accountId: 'worker-${index}', mode: 'fingerprint', fingerprintSeed: ${index + 1} });
  `));
  await Promise.all(children);
  const registry = readAccounts();
  assert.equal(Object.keys(registry.accounts).filter((id) => id.startsWith("worker-")).length, 8);
  assert.equal(registry.revision, 8);
});

test("directory lock rejects a second live owner", () => {
  const lockPath = join(root, "data", "pi-browser-automation", "locks", "test.lock");
  const first = acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 });
  try {
    assert.throws(() => acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 }), /is locked/);
  } finally {
    first.release();
  }
  const second = acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 });
  second.release();
});

function runChild(source) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      env: { ...process.env, PI_BROWSER_AUTOMATION_PI_ROOT: root },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("exit", (code) => code === 0 ? resolvePromise() : rejectPromise(new Error(stderr || `child exited ${code}`)));
  });
}
