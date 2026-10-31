import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { recoverProfileSingletons } from "../../resources/apps/pinory-browser/lib/profile-ownership.mjs";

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
