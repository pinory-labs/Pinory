import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createSupervisorSeccompProgram } from "../security/sandbox/supervisor-seccomp.ts";
import { BtrfsProjectStorage } from "./btrfs-project-storage.ts";
import { appHomeDir } from "../paths.ts";
import { streamProjectFile } from "../project-file-upload.ts";
import { projectStorageFailure } from "../project-storage-policy.ts";

const pool = process.env.PINORY_TEST_BTRFS_POOL;
const servicePool = process.env.PINORY_TEST_DIRECTORY_POOL || pool;
const MiB = 1024 * 1024;

test("retirement verifies the filesystem and original subvolume; a lost reply is replayable",{
  skip:process.platform!=="linux"||!pool,
},async()=>{
  const root=mkdtempSync(join(pool!,"retirement-")),storage=new BtrfsProjectStorage(root),id=randomUUID();
  const {workspace}=await storage.prepare(id,10*MiB),receipt=await storage.retirementIdentity(id);
  const path=join(workspace,".."),moved=join(root,"relocated");
  await assert.rejects(storage.retire(id,{...receipt,pool:randomUUID()}),/未挂载/);
  await rename(path,moved);
  await assert.rejects(storage.retire(id,receipt),/仍存在/);
  await rename(moved,path);
  await storage.retire(id,receipt);
  await assert.rejects(stat(workspace),{code:"ENOENT"});
  await storage.retire(id,receipt);
});

test("Btrfs uses one physical pool and one hard quota for workspace and private files", {
  skip: process.platform !== "linux" || !pool ? "Requires an explicitly provisioned disposable Btrfs test mount" : false,
}, async () => {
  const root = mkdtempSync(join(pool!, "storage-integration-"));
  const storage = new BtrfsProjectStorage(root);
  const projectIDs = [randomUUID(), randomUUID(), randomUUID()];
  const projects = await Promise.all(projectIDs.map(id => storage.prepare(id, 10 * MiB)));
  for (const project of projects) {
    writeFileSync(join(project.workspace, "document"), randomBytes(MiB), { flush: true });
    assert.equal(statSync(project.privateFiles).mode & 0o777, 0o700);
  }
  // Observe committed accounting in the fixture. Production reads deliberately
  // do not force a transaction commit for a usage display.
  const commit = spawnSync("btrfs", ["filesystem", "sync", root], { encoding: "utf8" });
  assert.equal(commit.status, 0, commit.stderr);
  for (const id of projectIDs) {
    const usage = await storage.usage(id);
    assert.equal(usage.limitBytes, 10n * BigInt(MiB));
    assert.ok(usage.usedBytes >= BigInt(MiB) && usage.usedBytes < 2n * BigInt(MiB), `recorded ${usage.usedBytes} bytes`);
  }
  const [first, other] = projects;
  const document = join(first.workspace, "document");
  const inode = (await stat(document)).ino;
  writeFileSync(join(first.privateFiles, "used"), randomBytes(7 * MiB), { flush: true });
  const extra = join(first.workspace, "extra");
  const writeExcess = () => spawnSync("dd", ["if=/dev/urandom", `of=${extra}`, "bs=1M", "count=3", "conv=fsync"], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C" },
  });
  const rejected = writeExcess();
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Disk quota exceeded/);
  const uploaded = join(first.workspace, "uploaded");
  await assert.rejects(streamProjectFile(first.workspace, uploaded, Readable.from([randomBytes(3 * MiB)])),
    error => projectStorageFailure(error) === "quota");
  assert.ok(!(await readdir(first.workspace)).some(name => name === "uploaded" || name.startsWith(".pinory-upload-")));
  assert.equal((await storage.resize(projectIDs[0], 20 * MiB)).limitBytes, 20n * BigInt(MiB));
  writeFileSync(extra, randomBytes(3 * MiB), { flush: true });
  assert.equal((await stat(document)).ino, inode);
  assert.equal((await storage.usage(projectIDs[1])).limitBytes, 10n * BigInt(MiB));
  writeFileSync(join(other.privateFiles, "independent"), randomBytes(MiB), { flush: true });

  // Existing ordinary project directories are never silently replaced.
  const unprepared = randomUUID();
  await mkdir(join(root, unprepared));
  await assert.rejects(storage.prepare(unprepared, 10 * MiB), /独立子卷/);

  // Check the actual kernel filter rather than looking for opcodes. A regular
  // copy still works; subvolume administration is host-only.
  const filter = join(root, "workload.bpf");
  writeFileSync(filter, createSupervisorSeccompProgram(process.arch));
  const filtered = (cmd: string, ...args: string[]) => {
    const fd = openSync(filter, "r");
    try {
      return spawnSync("bwrap", ["--bind", "/", "/", "--seccomp", "3", "--", cmd, ...args], {
        stdio: ["ignore", "pipe", "pipe", fd], encoding: "utf8",
      });
    } finally { closeSync(fd); }
  };
  const copy = filtered("cp", "--reflink=always", document, join(first.workspace, "clone"));
  assert.equal(copy.status, 0, copy.stderr || copy.error?.message);
  const blocked = filtered("btrfs", "subvolume", "create", join(first.workspace, "nested"));
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /Operation not permitted/i);
  await assert.rejects(stat(join(first.workspace, "nested")), { code: "ENOENT" });
  // Reducing the limit must not erase either class of existing data.
  await storage.resize(projectIDs[0], 2 * MiB);
  assert.equal((await stat(extra)).size, 3 * MiB);
  assert.equal((await stat(join(first.privateFiles, "used"))).size, 7 * MiB);
  const belowUsage = spawnSync("dd", ["if=/dev/urandom", `of=${join(first.workspace, "new")}`, "bs=1M", "count=1"],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  assert.notEqual(belowUsage.status, 0);
  assert.match(belowUsage.stderr, /Disk quota exceeded/);
});

test("managed provisioning applies the quota before registration and persists Bot attachments within it", {
  skip: process.platform !== "linux" || !servicePool || appHomeDir !== join(servicePool, "service")
    ? "Requires PINORY_HOME set to the service directory in the disposable test mount" : false,
}, async () => {
  const { ManagedProjectProvisioner, managedProjectStorage, resizeManagedProjectStorage, storagePoolActivation } = await import("../platform/project-provisioner.ts");
  if(process.env.PINORY_TEST_DIRECTORY_POOL){
    const state=await storagePoolActivation.status();
    assert.equal(state.state,"ready",JSON.stringify(state));
    assert.equal((await storagePoolActivation.enable(state.pool!,state.bytes!)).state,"enabled");
  }
  const { closeControlPlane, controlPlane } = await import("./index.ts");
  const { BotRepository } = await import("../bots/repository.ts");
  const { canUseExecutionCwd } = await import("../security/directory-access.ts");
  const projectId = randomUUID(), jobId = randomUUID();
  const job = { id: jobId, projectId, template: "default-v1" as const, claimToken: randomUUID(),
    name: "Metered Project", storageBytes: 10 * MiB };
  const provision = new ManagedProjectProvisioner();
  try {
    await provision.provision(job);
    await provision.provision({ ...job, claimToken: randomUUID() });
    const project = controlPlane().projects.find(projectId)!;
    const { workspace, privateFiles } = managedProjectStorage.location(projectId);
    assert.equal(project.path, workspace);
    assert.equal(project.managedStorage, true);
    assert.throws(() => controlPlane().projects.update(projectId, { executionMode: "host-unrestricted" }), /不能更换/);
    assert.equal((await managedProjectStorage.usage(projectId)).limitBytes, 10n * BigInt(MiB));
    assert.equal((await stat(privateFiles)).mode & 0o777, 0o700);
    assert.equal(canUseExecutionCwd({ roots: [workspace] }, workspace), true);
    assert.equal(canUseExecutionCwd({ roots: [appHomeDir] }, privateFiles), false);
    await assert.rejects(stat(join(workspace, "private.bot-files")), { code: "ENOENT" });
    const plane = controlPlane();
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Metered Bot", "", true);
    const version = { name: "Metered Bot", description: "", instructions: "",
      model: { provider: "fixture", id: "metered", connectionHash: "fixture" } };
    const input = { text: "test", attachments: [{ name: "attachment.bin", content: randomBytes(MiB) }] };
    const run = repo.enqueue(bot, owner, randomUUID(), input, version);
    const storageKey = String(plane.database.sql.prepare("SELECT storage_key FROM bot_run_file_groups WHERE run_id=?").get(run.id)!.storage_key);
    assert.equal(storageKey.split("/")[0], projectId);
    assert.ok(plane.database.botFiles.directory(storageKey).startsWith(privateFiles + "/"));
    assert.equal(repo.retainedFilesRoot(project.path), privateFiles);
    const taken = repo.take(Date.now() + 20_000)!;
    assert.deepEqual(taken.input.attachments, input.attachments);
    repo.complete(taken.id, { text: "Saved", files: [{ name: "result.bin", content: randomBytes(MiB) }] });
    assert.equal(repo.download(bot, owner, run.id, 0)?.content.length, MiB);
    await assert.rejects(streamProjectFile(workspace,join(workspace,"oversize"),Readable.from([randomBytes(11*MiB)])),
      e=>!!projectStorageFailure(e));
    await assert.rejects(stat(join(workspace,"oversize")),{code:"ENOENT"});
    await resizeManagedProjectStorage(projectId, 20 * MiB);
    assert.equal((await managedProjectStorage.usage(projectId)).limitBytes, 20n * BigInt(MiB));
    // Exercise the actual retirement entrypoint without destroying the fixture
    // that still owns a Bot. The sibling project has its own opening identity.
    const sibling=randomUUID(),revision=randomUUID();
    await provision.provision({...job,id:randomUUID(),projectId:sibling});
    await provision.retire(sibling,revision,new AbortController().signal);
    assert.equal(plane.projects.find(sibling),undefined);
    await assert.rejects(stat(managedProjectStorage.location(sibling).workspace),{code:"ENOENT"});
    await provision.retire(sibling,revision,new AbortController().signal);
    assert.ok(plane.projects.find(projectId));
  } finally {
    closeControlPlane();
  }
});
