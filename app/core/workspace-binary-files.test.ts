import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chmod, mkdtemp, mkdir, readdir, realpath, rename, rm, stat, symlink, link, writeFile, readFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkspaceBinaryFiles } from "./workspace-binary-files.ts";
import { linuxBinaryStorageAvailable } from "./security/anchored-files.ts";
import { localBinaryStorage } from "./security/local-binary-storage.ts";
import { nativeBinaryExecutable } from "./security/native-binary-storage.ts";
import { sharedRootIdentity } from "./workspace-access.ts";
import { setProjectStoragePolicyProvider } from "./project-storage-policy.ts";
import { appFileStagingLocation } from "./project-storage-location.ts";

const options = { skip: !linuxBinaryStorageAvailable() && "Native anchored adapter is available on Linux" };
async function workspace(t: TestContext) {
  const base = await realpath(tmpdir());
  const projectDir = await mkdtemp(join(base, "pinory-binary-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const access = (path: string, signal = new AbortController().signal, verify = () => {}) =>
    ({ projectDir, path: join(projectDir, path), signal, authorize: async () => verify });
  const home = await mkdtemp(join(base, "pinory-private-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { access, projectDir, files: new WorkspaceBinaryFiles(home), stage: join(home, ...appFileStagingLocation(projectDir, home).parts) };
}
async function* data(count: number, fill: number) {
  const block = Buffer.alloc(64 * 1024, fill);
  for (let left = count; left > 0; left -= block.length) yield block.subarray(0, Math.min(left, block.length));
}

test("large binary reads, ranges, versioned overwrite, and exclusive Save As", options, async t => {
  const { access, projectDir, files, stage } = await workspace(t);
  const size = 32 * 1024 * 1024;
  const opened = await files.save(access("document.pptx"), { body: data(size, 17), contentLength: size });
  const originalVersion = await files.read(access("document.pptx"), async file => {
    let read = 0;
    for await (const chunk of file.chunks()) { assert.ok(chunk.length <= 128 * 1024); assert.equal(chunk[0], 17); read += chunk.length; }
    assert.equal(file.size, size);
    assert.equal(read, size);
    assert.equal(file.version, opened.version);
    return file.version;
  });
  assert.deepEqual(await files.inspectDestination(access("document.pptx")), { exists: true, version: originalVersion });
  assert.deepEqual(await files.inspectDestination(access("not-created.pptx")), { exists: false });
  const saved = await files.save(access("document.pptx"), { body: data(size, 91), expectedVersion: originalVersion });
  assert.notEqual(saved.version, originalVersion);
  await files.read(access("document.pptx"), async file => {
    const chunks: Buffer[] = [];
    for await (const chunk of file.chunks({ start: size - 16, end: size - 1 })) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), Buffer.alloc(16, 91));
    assert.equal(file.version, saved.version);
  });
  await assert.rejects(files.save(access("document.pptx"), { body: data(1, 0), expectedVersion: originalVersion }), { code: "FILE_VERSION_CONFLICT" });
  await assert.rejects(files.save(access("document.pptx"), { body: data(1, 0) }), { code: "FILE_VERSION_CONFLICT" });
  await chmod(join(projectDir, "document.pptx"), 0o644);
  const sharedModeVersion = await files.read(access("document.pptx"), async file => file.version);
  await assert.rejects(files.save(access("document.pptx"), { body: data(1, 0), expectedVersion: sharedModeVersion }), { code: "FILE_STORAGE_UNSUPPORTED" });
  await assert.rejects(files.inspectDestination(access("document.pptx")), { code: "FILE_STORAGE_UNSUPPORTED" });
  assert.equal((await stat(join(projectDir, "document.pptx"))).mode & 0o777, 0o644);
  await chmod(stage, 0o705);
  await files.save(access("permissions-repaired.txt"), { body: data(4, 13) });
  assert.equal((await stat(stage)).mode & 0o777, 0o700);
  await files.save(access("copy.pptx"), { body: data(size, 91) });
  assert.equal((await stat(join(projectDir, "copy.pptx"))).size, size);
  assert.deepEqual(await readdir(stage), []);
});

test("rejected destinations, revoked authority and cancellation leave originals and stages intact", options, async t => {
  const { access, projectDir, files, stage } = await workspace(t);
  await mkdir(join(projectDir, "folder"));
  await writeFile(join(projectDir, "outside.txt"), "original");
  await symlink(projectDir, join(projectDir, "alias"));
  await link(join(projectDir, "outside.txt"), join(projectDir, "hard.txt"));
  await assert.rejects(files.read(access("hard.txt"), async () => {}), { code: "FILE_STORAGE_UNSUPPORTED" });
  await assert.rejects(files.save(access("alias/outside.txt"), { body: data(1, 0) }), { code: "FILE_VERSION_CONFLICT" });
  await assert.rejects(files.save(access(".pi/settings.json"), { body: data(1, 0) }), { code: "FILE_STORAGE_UNSUPPORTED" });

  await mkdir(stage, { recursive: true });
  await chmod(stage, 0o700);
  const orphan = join(stage, "stage-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
  await writeFile(orphan, "previous stopped writer");
  await utimes(orphan, 0, 0);
  const controller = new AbortController();
  const aborted = (async function* () { yield Buffer.alloc(64); controller.abort(); })();
  await assert.rejects(files.save(access("cancelled.txt", controller.signal), { body: aborted }), /abort/i);
  let allowed = true;
  const revoked = (async function* () { yield Buffer.alloc(64); allowed = false; })();
  await assert.rejects(files.save(access("revoked.txt", undefined, () => { if (!allowed) throw new Error("revoked"); }), { body: revoked }), /revoked/);
  const swap = (async function* () {
    yield Buffer.alloc(64);
    await rename(join(projectDir, "folder"), join(projectDir, "renamed"));
    await symlink(projectDir, join(projectDir, "folder"));
  })();
  await assert.rejects(files.save(access("folder/swap.txt"), { body: swap }), { code: "FILE_VERSION_CONFLICT" });
  assert.equal(await readFile(join(projectDir, "outside.txt"), "utf8"), "original");
  assert.deepEqual(await readdir(join(projectDir, "renamed")), []);
  assert.deepEqual(await readdir(stage), []);
});

test("simultaneous writes of the same version do not hold the commit lock during upload", options, async t => {
  const { access, files, stage, projectDir } = await workspace(t);
  const { version } = await files.save(access("document"), { body: data(5, 3) });
  let entered!: () => void, continueSlow!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const proceed = new Promise<void>(resolve => { continueSlow = resolve; });
  t.after(continueSlow);
  const slow = (async function* () { entered(); await proceed; yield Buffer.from("slow"); })();
  const first = files.save(access("document"), { body: slow, expectedVersion: version });
  const rejection = assert.rejects(first, { code: "FILE_VERSION_CONFLICT" });
  await reached;
  assert.ok((await readdir(stage)).length > 0);
  assert.deepEqual(await readdir(projectDir), ["document"], "even an already mounted project tree contains no pending upload");
  try { await files.save(access("document"), { body: data(11, 5), expectedVersion: version }); }
  finally { continueSlow(); }
  await rejection;
  assert.deepEqual(await readdir(stage), []);
});

test("project quota uses received bytes; modifying a file during read prevents successful completion", options, async t => {
  const { access, files, projectDir, stage } = await workspace(t);
  const source = join(projectDir, "original");
  await writeFile(source, Buffer.alloc(256 * 1024));
  setProjectStoragePolicyProvider({ policy: () => ({ maxUploadBytes: 16 }) });
  try {
    await assert.rejects(files.save(access("oversized"), { body: data(17, 5) }), { status: 413 });
    assert.deepEqual(await readdir(stage), []);
  } finally { setProjectStoragePolicyProvider(undefined); }
  await assert.rejects(files.read(access("original"), async file => {
    for await (const chunk of file.chunks()) {
      assert.ok(chunk.length > 0);
      await writeFile(source, Buffer.alloc(256 * 1024, 5));
    }
  }), { code: "FILE_VERSION_CONFLICT" });
});

test("shared downloads bind the registered directory, not a replacement at the same path", options, async t => {
  const { access, files, projectDir } = await workspace(t);
  const folder = join(projectDir, "share");
  const source = join(folder, "nested");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "name"), "authorized original");
  const identity = sharedRootIdentity(await stat(folder));
  const request = { ...access("share/nested/name"),
    anchor: { path: folder, matches: (entry: Parameters<typeof sharedRootIdentity>[0]) => sharedRootIdentity(entry) === identity } };
  await files.read(request, async file => {
    for await (const block of file.chunks()) assert.equal(block.toString(), "authorized original");
  });
  await rename(folder, join(projectDir, "old"));
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "name"), "replacement");
  await assert.rejects(files.read(request, async () => assert.fail("must not read replacement")), { code: "FILE_VERSION_CONFLICT" });
});

test("unsupported host platforms do not authorize, consume a body, or write an original", { skip: Boolean(localBinaryStorage()) }, async t => {
  const { access, files, projectDir } = await workspace(t);
  const original = join(projectDir, "original");
  await writeFile(original, "untouched");
  const body = (async function* () { assert.fail("must not consume an upload"); })();
  const target = { ...access("original"), authorize: async () => assert.fail("must not authorize unsupported writes") };
  await assert.rejects(files.inspectDestination(target), { status: 501, code: "FILE_STORAGE_UNSUPPORTED" });
  await assert.rejects(files.save(target, { body }), { status: 501, code: "FILE_STORAGE_UNSUPPORTED" });
  assert.equal(await readFile(original, "utf8"), "untouched");
  assert.deepEqual(await readdir(projectDir), ["original"]);
});

const native = { skip: !nativeBinaryExecutable() && "Build the Windows/macOS native transfer helper first" };

test("native storage streams 24 MiB, reads ranges and replaces only a matching original", native, async t => {
  const { access, files, stage, projectDir } = await workspace(t);
  const target = access("document.pptx");
  assert.deepEqual(await files.inspectDestination(target), { exists: false });
  const size = 24 * 1024 * 1024;
  const receipt = await files.save(target, { body: data(size, 91), contentLength: size });
  assert.equal(receipt.bytes, size);
  await files.read(target, async file => {
    assert.equal(file.version, receipt.version);
    assert.equal(file.size, size);
    let count = 0;
    for await (const block of file.chunks()) { assert.ok(block.length <= 128 * 1024); count += block.length; }
    assert.equal(count, size);
    for await (const block of file.chunks({ start: size - 31, end: size - 1 })) assert.deepEqual(block, Buffer.alloc(31, 91));
  });
  assert.deepEqual(await files.inspectDestination(target), { exists: true, version: receipt.version });
  const saved = await files.save(target, { body: data(size, 42), contentLength: size, expectedVersion: receipt.version });
  assert.notEqual(saved.version, receipt.version);
  await files.read(target, async file => {
    assert.equal(file.version, saved.version);
    for await (const block of file.chunks({ start: size - 31, end: size - 1 })) assert.deepEqual(block, Buffer.alloc(31, 42));
  });
  const body = async function* () { assert.fail("must not consume an upload that cannot publish"); };
  await assert.rejects(files.save(target, { body: body(), expectedVersion: receipt.version }), { code: "FILE_VERSION_CONFLICT" });
  await assert.rejects(files.save(target, { body: body() }), { code: "FILE_VERSION_CONFLICT" });
  const empty = access("empty.txt");
  const emptyVersion = await files.save(empty, { body: data(0, 0) });
  assert.deepEqual(await files.inspectDestination(empty), { exists: true, version: emptyVersion.version });
  await files.save(empty, { body: data(1, 1), expectedVersion: emptyVersion.version });
  assert.equal((await stat(join(projectDir, "document.pptx"))).size, size);
  assert.deepEqual(await readdir(stage), []);
});

test("native storage rejects links, exclusive publish races and authority changes without leaving stages", native, async t => {
  const { access, files, stage, projectDir } = await workspace(t);
  const directory = join(projectDir, "real");
  await mkdir(directory);
  await writeFile(join(directory, "original"), "untouched");
  await symlink(directory, join(projectDir, "alias"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(files.read(access("alias/original"), async () => assert.fail("must not read through a directory link")), { code: "FILE_VERSION_CONFLICT" });
  await link(join(directory, "original"), join(directory, "hard"));
  await assert.rejects(files.read(access("real/hard"), async () => assert.fail("must not read hard link")), { code: "FILE_STORAGE_UNSUPPORTED" });
  const race = (async function* () {
    yield Buffer.from("uploaded");
    await writeFile(join(projectDir, "conflict"), "first writer");
  })();
  await assert.rejects(files.save(access("conflict"), { body: race }), { code: "FILE_VERSION_CONFLICT" });
  assert.equal(await readFile(join(projectDir, "conflict"), "utf8"), "first writer");
  let allowed = true;
  const revoked = (async function* () { yield Buffer.from("staged"); allowed = false; })();
  await assert.rejects(files.save(access("revoked", undefined, () => { if (!allowed) throw new Error("revoked"); }), { body: revoked }), /revoked/);
  const controller = new AbortController();
  const aborted = (async function* () { yield Buffer.from("staged"); controller.abort(); })();
  await assert.rejects(files.save(access("cancelled", controller.signal), { body: aborted }), /abort/i);
  assert.equal(await readFile(join(directory, "original"), "utf8"), "untouched");
  assert.deepEqual(await readdir(stage), []);
  const abandoned = join(stage, "stage-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
  await writeFile(abandoned, "abandoned");
  await utimes(abandoned, 0, 0);
  await files.save(access("recovered"), { body: data(1, 1) });
  assert.deepEqual(await readdir(stage), []);
});

test("native overwrite rechecks the original after staging and preserves it on cancellation", native, async t => {
  const { access, files, stage, projectDir } = await workspace(t);
  const target = access("original.txt");
  const original = join(projectDir, "original.txt");
  const first = await files.save(target, { body: data(16, 1) });
  const concurrent = async function* () {
    yield Buffer.from("staged draft");
    await writeFile(original, "external update");
  };
  await assert.rejects(files.save(target, { body: concurrent(), expectedVersion: first.version }), { code: "FILE_VERSION_CONFLICT" });
  assert.equal(await readFile(original, "utf8"), "external update");
  const latest = await files.read(target, async file => file.version);
  let allowed = true;
  const revoked = async function* () { yield Buffer.from("staged draft"); allowed = false; };
  await assert.rejects(files.save(access("original.txt", undefined, () => { if (!allowed) throw new Error("revoked"); }),
    { body: revoked(), expectedVersion: latest }), /revoked/);
  assert.equal(await readFile(original, "utf8"), "external update");
  assert.deepEqual(await readdir(stage), []);
});

test("Windows does not drop alternate data streams to make an overwrite succeed", {
  skip: process.platform !== "win32" || native.skip,
}, async t => {
  const { access, files, projectDir } = await workspace(t);
  const path = join(projectDir, "document.txt");
  await writeFile(path, "original");
  await writeFile(path + ":metadata", "metadata");
  const target = access("document.txt");
  const version = await files.read(target, async file => file.version);
  const body = async function* () { assert.fail("must not consume an unsupported overwrite"); };
  await assert.rejects(files.save(target, { body: body(), expectedVersion: version }), { code: "FILE_STORAGE_UNSUPPORTED" });
  assert.equal(await readFile(path, "utf8"), "original");
  assert.equal(await readFile(path + ":metadata", "utf8"), "metadata");
});
