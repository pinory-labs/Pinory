import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-concurrency-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const storageUrl = new URL("../../resources/apps/pinory-browser/lib/storage.mjs", import.meta.url).href;
const { readAccounts } = await import(`${storageUrl}?parent=${Date.now()}`);
const { paths } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
const { acquireDirectoryLock, confirmNamespaceRemoved } = await import(`../../resources/apps/pinory-browser/lib/file-lock.mjs?lock=${Date.now()}`);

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
  const lockPath = join(paths.locksDir, "test.lock");
  const first = acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 });
  try {
    assert.throws(() => acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 }), /is locked/);
  } finally {
    first.release();
  }
  const second = acquireDirectoryLock(lockPath, { label: "test lock", timeoutMs: 100 });
  second.release();
});

test("a contender cannot erase the next owner after observing a released lock", () => {
  const lockPath = join(paths.locksDir, "release-race.lock");
  mkdirSync(lockPath, { recursive: true });
  const exists = fs.existsSync;
  let crossed = false;
  fs.existsSync = path => {
    if (path !== lockPath || crossed) return exists(path);
    crossed = true;
    // Freeze the precise interleaving: A releases, B observes absence, C
    // acquires before B resumes. B must retry, never remove C's directory.
    rmSync(lockPath, { recursive: true });
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ token: "next-owner", ownerPid: process.pid }));
    return false;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => acquireDirectoryLock(lockPath, { timeoutMs: 100 }), /is locked/);
    assert.equal(crossed, true);
    assert.equal(JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")).token, "next-owner");
  } finally {
    fs.existsSync = exists;
    syncBuiltinESMExports();
    rmSync(lockPath, { recursive: true, force: true });
  }
});

test("foreign namespace ownership is never decided using a reused local PID", () => {
  const lockPath = join(paths.locksDir, "namespace.lock");
  mkdirSync(lockPath, { recursive: true });
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ token: "old-namespace", ownerHostname: "removed-container", ownerPid: process.pid, browserPid: process.pid }));
  assert.throws(() => acquireDirectoryLock(lockPath, { timeoutMs: 100 }), /is locked/);
  confirmNamespaceRemoved("removed-container");
  const recovered = acquireDirectoryLock(lockPath, { timeoutMs: 100 });
  assert.notEqual(recovered.owner.token, "old-namespace");
  recovered.release();
});

function runChild(source) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      env: { ...process.env, PINORY_AGENT_DIR: join(root, "userdata", ".pi"), PINORY_PROJECT_DIR: root, PINORY_RUNTIME_DIR: join(root, "runtime") },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("exit", (code) => code === 0 ? resolvePromise() : rejectPromise(new Error(stderr || `child exited ${code}`)));
  });
}
