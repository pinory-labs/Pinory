import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, link, symlink, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { scanProjectStorage } from "./project-storage-scan.ts";
import { storageInstallations } from "./project-storage-packages.ts";
import { ProjectStorageReports, storageObservationSchema, storageReportTotals } from "./control-plane/project-storage-reports.ts";
import { extensionDataStorageIdentity } from "./security/sandbox/extension-data-storage.ts";
import { clearProjectPackageDirectory } from "./project-storage-clear.ts";
import { projectPiWriteIssue, packageDataIdentity, packageDataSegment } from "./project-pi-layout.ts";

test("classified file bytes stay inside the project, unique hardlinks and private aggregates only", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-usage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "work"), sibling = join(root, "private"), excluded = [join(workspace, "nested")];
  const slot = extensionDataStorageIdentity("demo","app"), pkg = join(workspace, ".pi/apps/installed-folder");
  for (const [name, length] of Object.entries({ "work/readme": 5, "work/Attachments/photo": 7, "work/.pi/data/app.demo/db": 20,
    "work/.pi/apps/installed-folder/node_modules/bundled": 17, "work/.pi/data/theme.desktop/state.json": 19,
    "work/.pi/data/app.shared/records": 3, "work/.pi/misc/mistake": 7, "work/.pi/pinory/stray.tmp": 3,
    [`work/.pi/dependencies/${slot}/module`]: 31, [`work/.pi/dependencies/${slot}/linux.squashfs`]: 11, "work/.pi/agents/default/sessions/chat.jsonl": 12, "work/.pi/settings.json": 3,
    "work/nested/elsewhere": 99, "private/confidential-name": 21, "outside/elsewhere": 100 })) {
    const file = join(root, name); await mkdir(dirname(file), { recursive: true }); await writeFile(file, Buffer.alloc(length));
  }
  await link(join(workspace, "readme"), join(workspace, "second-link"));
  await symlink(join(root, "outside"), join(workspace, "alias"), process.platform === "win32" ? "junction" : "dir");
  const snapshot = await scanProjectStorage({ workspace, excluded, privateFiles: sibling, installations: [
    { kind: "app", id: "demo", name: "Demo", path: pkg, project: true },
    { kind: "app", id: "shared", name: "Shared", path: join(root,"outside"), project: false }] });
  assert.deepEqual(snapshot.bytes, { files: 12, agents: 12, extensionData: 42, programs: 59, bot: 21, other: 3, unrecognized: 10 });
  assert.deepEqual(snapshot.packages[0], { kind: "app", id: "demo", name: "Demo", programBytes: 17, dataBytes: 20, dependencyBytes: 42, sharedProgram: false });
  assert.equal(snapshot.packages.find(p => p.id === "shared")?.programBytes, 0);
  assert.equal(snapshot.unknown.count, 2);
  assert.equal(snapshot.partial, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /confidential-name|elsewhere/);
});

test("historical media and audits stay outside the storage recognition rules", async t => {
  const workspace = await mkdtemp(join(tmpdir(), "pinory-usage-legacy-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const image = `.pi/media-cache/${"a".repeat(24)}.webp`;
  const audit = ".pi/pinory/security/security-audit.jsonl";
  const unknownPaths = [".pi/media-cache", audit, audit + ".1", audit + ".bak", ".pi/tmp/local.webp"];
  const files = { [image]: 10, [audit]: 20, [audit + ".1"]: 30, ".pi/media-cache/unrelated.png": 4, [audit + ".bak"]: 5, [unknownPaths[4]!]: 6 };
  for (const [path, size] of Object.entries(files)) {
    const file = join(workspace, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.alloc(size));
    assert.ok(projectPiWriteIssue(workspace, path));
  }
  const snapshot = await scanProjectStorage({ workspace, excluded: [] });
  assert.equal(snapshot.bytes.other, 0);
  assert.equal(snapshot.bytes.unrecognized, 75);
  assert.deepEqual(snapshot.unknown.examples.sort(), unknownPaths.sort());
  assert.equal(snapshot.unknown.count, 5);
});

test("a linked project .pi is reported without inspecting its contents or hiding ordinary files", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-usage-linked-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "project"), external = join(root, "external");
  await mkdir(workspace); await mkdir(join(external, "apps", "other"), { recursive: true });
  await writeFile(join(workspace, "document"), "hello");
  await symlink(external, join(workspace, ".pi"), process.platform === "win32" ? "junction" : "dir");
  const snapshot = await scanProjectStorage({ workspace, excluded: [], installations: storageInstallations(workspace) });
  assert.deepEqual(snapshot.packages, []); assert.equal(snapshot.bytes.files, 5);
  assert.deepEqual(snapshot.unknown, { count: 1, examples: [".pi"] });
});

test("quota is independent of breakdown; cache survives restart, coalesces reads and preserves stale data after failure", async t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE projects(id TEXT PRIMARY KEY,path_key TEXT); INSERT INTO projects VALUES('a','/a'),('b','/b'); ${storageObservationSchema}`);
  const a = { id: "a", pathKey: "/a" }, b = { id: "b", pathKey: "/b" };
  let now = Date.now(), runs = 0, release!: () => void, fail = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const measure = async () => { runs++; await gate; if (fail) throw new Error("fixture"); return { measuredAt: now, partial: false,
    packages: [], unknown: {count:0,examples:[]}, bytes: { files: 4, programs: 0, agents: 0, other: 0, bot: 8, extensionData: 0, unrecognized: 0 } }; };
  const start = () => new ProjectStorageReports(db, measure, () => now);
  let service = start();
  const quota = async () => ({ usedBytes: 16n, limitBytes: 1024n });
  db.prepare("INSERT INTO project_storage_observations VALUES(?,?,?,?,0)").run("a","/a",JSON.stringify({packages:[],bytes:{files:1,attachments:20}}),now);
  const first = await service.read(a, "open", quota);
  assert.equal(first.usedBytes, 16); assert.equal(first.limitBytes, 1024); assert.equal(first.updating, true);
  assert.equal(first.breakdown, undefined);
  await Promise.all([service.read(a, "open"), service.read(a, "refresh"), service.read(b, "open")]);
  assert.equal(runs, 1); release();
  assert.equal((await service.read(a, "wait")).usedBytes, 12);
  assert.equal((await service.read(b, "wait")).limitBytes, undefined); assert.equal(runs, 2);
  assert.deepEqual([...storageReportTotals(db)].sort(), [["a", { usedBytes: 12, measuredAt: now }], ["b", { usedBytes: 12, measuredAt: now }]]);
  db.exec("SAVEPOINT observation; UPDATE projects SET path_key='/moved' WHERE id='a'; UPDATE project_storage_observations SET snapshot=json_set(snapshot,'$.breakdown.partial',json('true')) WHERE project_id='b'");
  assert.equal(storageReportTotals(db).size, 0);
  assert.equal(runs, 2);
  db.exec("ROLLBACK TO observation; RELEASE observation");
  service = start();
  assert.equal((await service.read(a, "refresh")).updating, false);
  assert.equal((await service.read(a, "open", async () => ({ usedBytes: 15n }))).limitBytes, undefined);
  const unavailable = await service.read(a, "open", async () => { throw Error(); });
  assert.equal(unavailable.nativeUnavailable, true); assert.equal(unavailable.usedBytes, 12);
  now += 5 * 60_000; await service.read(a, "open"); assert.equal(runs, 2);
  await service.read(a, "refresh"); await service.read(a, "wait"); assert.equal(runs, 3);
  now += 6 * 60 * 60_000; fail = true;
  assert.equal((await service.read(a, "open")).usedBytes, 12);
  const last = await service.read(a, "wait"); assert.equal(last.failed, true); assert.equal(last.usedBytes, 12);
  await service.read(a, "open"); assert.equal(runs, 4);
  db.exec("DELETE FROM projects WHERE id='a'");
  assert.equal(db.prepare("SELECT project_id FROM project_storage_observations WHERE project_id='a'").get(), undefined);
});

test("clearing selects only a package subtree; links, protected descendants and made-up components cannot redirect it", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-clear-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project"), owner = { kind: "app" as const, id: "demo" };
  const data = join(project, ".pi/data/app.demo"), deps = join(project, ".pi/dependencies",extensionDataStorageIdentity("demo","app"));
  const code = join(project,".pi/apps/demo"), outside = join(root,"external");
  for (const dir of [data,deps,code,outside]) { await mkdir(dir,{recursive:true}); await writeFile(join(dir,"x"),"ok"); }
  const clear = (part: "data" | "dependencies", protectedRoots: string[] = []) => clearProjectPackageDirectory(project,owner,part,protectedRoots,() => {});
  await assert.rejects(clear("data",[join(data,"subproject")]));
  await clear("dependencies"); await assert.rejects(stat(deps),{code:"ENOENT"}); await stat(join(data,"x")); await stat(join(code,"x"));
  await symlink(outside,join(data,"link"),process.platform === "win32" ? "junction" : "dir");
  await clear("data"); await stat(join(outside,"x")); await stat(join(code,"x"));
  await symlink(outside,data,process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(clear("data")); await stat(join(outside,"x"));
  assert.equal(packageDataSegment("app","other:demo"),undefined);
  assert.equal(packageDataIdentity("skill.%2e%2e%2Fescape"),undefined);
  assert.deepEqual(packageDataIdentity(packageDataSegment("skill","数据分析")!),{kind:"skill",id:"数据分析"});
  assert.ok(projectPiWriteIssue(project, ".pi/invented/x")); assert.ok(projectPiWriteIssue(project, ".pi/data/app.made-up/record"));
  assert.ok(projectPiWriteIssue(project,".pi/settings.json/x")); assert.equal(projectPiWriteIssue(project,"work/file"), undefined);
});

test("project theme authoring is limited to a manifest and declared asset directory shapes", async t => {
  const project = await mkdtemp(join(tmpdir(), "pinory-theme-authoring-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  assert.equal(projectPiWriteIssue(project, ".pi/themes", "directory"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop", "directory"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/theme.json", "file"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/locales/de.json", "file"), undefined);
  assert.ok(projectPiWriteIssue(project, ".pi/themes/my-desktop/locales/de.js", "file"));
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/assets", "directory"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/assets/wallpapers", "directory"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/assets/wallpapers/blue.png", "file"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/styles", "directory"), undefined);
  assert.equal(projectPiWriteIssue(project, ".pi/themes/my-desktop/styles/desktop.css", "file"), undefined);
  assert.ok(projectPiWriteIssue(project, ".pi/themes/my-desktop/package.json", "file"));
  assert.ok(projectPiWriteIssue(project, ".pi/themes/my-desktop/assets/blue.jpg", "file"));
});

test("a scan started before cleanup cannot republish its former totals", async t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,path_key TEXT); INSERT INTO projects VALUES('a','/a'); ${storageObservationSchema}`);
  let finish!: () => void, scans = 0;
  const service = new ProjectStorageReports(db, async () => {
    const size = ++scans === 1 ? 77 : 3;
    if (scans === 1) await new Promise<void>(r => {finish = r;});
    return {bytes:{files:size,programs:0,agents:0,other:0,bot:0,extensionData:0,unrecognized:0}, measuredAt:Date.now(),partial:false,packages:[],unknown:{count:0,examples:[]}};
  });
  const a = {id:"a",pathKey:"/a"};
  await service.read(a,"open"); service.invalidate(a); await service.read(a,"open"); finish();
  assert.equal((await service.read(a,"wait")).usedBytes,3); assert.equal(scans,2);
});
