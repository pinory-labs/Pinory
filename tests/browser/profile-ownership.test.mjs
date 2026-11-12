import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { recoverProfileSingletons, prepareProfileOwnership, setProfileNamespaceInspector } from "../../resources/apps/pinory-browser/lib/profile-ownership.mjs";
import { acquireDirectoryLock } from "../../resources/apps/pinory-browser/lib/file-lock.mjs";

function profile(owner = "old-container-311") {
  const files = new Map([
    [join("profile", "SingletonLock"), owner],
    [join("profile", "SingletonCookie"), "cookie"],
    [join("profile", "SingletonSocket"), "/outside/profile/socket"],
    [join("profile", "Login Data"), "actual-user-data"]
  ]);
  const removed = [];
  return { files, removed, fs: {
    lstatSync(path) { if (!files.has(path)) throw Object.assign(new Error("absent"), { code: "ENOENT" }); return { isSymbolicLink: () => path !== join("profile", "Login Data") }; },
    readlinkSync(path) { return files.get(path); },
    unlinkSync(path) { removed.push(path); files.delete(path); }
  } };
}

for (const state of ["present", "unknown"]) test(`foreign Profile lock is kept when the host reports ${state}`, async () => {
  const f = profile();
  await assert.rejects(recoverProfileSingletons("profile", { fs: f.fs, currentHostname: "new-container", inspect: async () => state }), /in use|verified/);
  assert.equal(f.removed.length, 0);
});

test("a vanished namespace releases only transient singleton links, never profile data or socket targets", async () => {
  const f = profile();
  assert.equal(await recoverProfileSingletons("profile", { fs: f.fs, currentHostname: "new-container", inspect: async () => "absent" }), true);
  assert.equal(f.removed.length, 3);
  assert.deepEqual([...f.files.values()], ["actual-user-data"]);
  assert.ok(f.removed.every(path => !path.startsWith("/outside")));
});

test("a live browser in the current namespace is never unlocked", async () => {
  const f = profile("current-311");
  await assert.rejects(recoverProfileSingletons("profile", { fs: f.fs, currentHostname: "current", alive: () => true }), /in use/);
  assert.equal(f.removed.length, 0);
});

test("a changed singleton owner is rechecked before any unlink", async () => {
  const f = profile();
  await assert.rejects(recoverProfileSingletons("profile", { fs: f.fs, currentHostname: "new", inspect: async () => { f.files.set(join("profile", "SingletonLock"), "replacement-444"); return "absent"; } }), /changed/);
  assert.equal(f.removed.length, 0);
});

for (const state of ["present", "unknown", "absent"]) test(`reused PID from a different execution cannot establish Profile ownership (${state})`, async () => {
  const root = mkdtempSync(join(tmpdir(), "profile-namespace-"));
  const lock = join(root, "profile.lock");
  const namespace = `aaaaaaaaaaaa-${crypto.randomUUID()}`;
  mkdirSync(lock);
  const record = { token: "old", ownerPid: process.pid, browserPid: process.pid, ownerHostname: hostname(), ownerNamespace: namespace, acquiredAt: "2026-11-11T23:47:12Z" };
  writeFileSync(join(lock, "owner.json"), JSON.stringify(record));
  let checks = 0;
  setProfileNamespaceInspector(async (name, observedAt) => { checks++; assert.equal(name, namespace); assert.equal(observedAt, record.acquiredAt); return state; });
  try {
    const previousOwner = await prepareProfileOwnership(lock);
    assert.equal(checks, 1);
    if (state !== "absent") {
      assert.equal(previousOwner, undefined);
      assert.throws(() => acquireDirectoryLock(lock, { timeoutMs: 0 }), { code: "RESOURCE_LOCKED" });
    } else {
      const lease = acquireDirectoryLock(lock, { timeoutMs: 0 });
      const f = profile(`${hostname()}-${process.pid}`);
      assert.equal(await recoverProfileSingletons("profile", { previousOwner, fs: f.fs, alive: () => true }), true);
      assert.deepEqual([...f.files.values()], ["actual-user-data"]);
      lease.release();
    }
  } finally { setProfileNamespaceInspector(undefined); rmSync(root, { recursive: true, force: true }); }
});
