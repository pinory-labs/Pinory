import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rmdir, statfs } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { managedStorageLocation } from "../project-storage-location.ts";

const execute = promisify(execFile);
const btrfsMagic = 0x9123683e;
const privateMode = 0o700;

export type ProjectStorageLocation = {
  workspace: string;
  privateFiles: string;
};
export type NativeProjectStorageUsage = {
  usedBytes: bigint;
  limitBytes?: bigint;
};

/**
 * Trusted Linux control plane. Each project has one subvolume and two ordinary
 * children. Only the workspace child is available to the author environment;
 * private files can be served independently without a second disk allowance.
 *
 * Do not publish a workspace until preparation succeeds. Deployments using
 * this layout must restrict untrusted writers to the supervised boundary.
 */
export class BtrfsProjectStorage {
  private readonly root: string;
  private readonly preparations = new Map<string, Promise<ProjectStorageLocation>>();
  private readonly usageSamples = new Map<string, { until: number; result: Promise<NativeProjectStorageUsage> }>();

  constructor(root: string) { this.root = resolve(root); }

  async initialize() {
    await mkdir(this.root, { recursive: true, mode: privateMode });
    await this.checkPool();
    await this.qgroups(this.root);
  }
  /** Explicit activation only: prove the service can apply a hard limit before selling capacity. */
  async verifyQuotaControl() {
    await this.initialize();
    const dir = await mkdtemp(resolve(this.root, ".quota-check-"));
    const volume = resolve(dir, "probe");
    try {
      await this.btrfs(["subvolume", "create", volume]);
      try { await this.applyLimit(volume, 1024 ** 2); }
      finally { await this.btrfs(["subvolume", "delete", volume]); }
    } finally { await rmdir(dir); }
  }

  location(projectId: string): ProjectStorageLocation {
    const { workspace, privateFiles } = managedStorageLocation(this.root, projectId);
    return { workspace, privateFiles };
  }

  /** Call on creation or a requested change, never on the ordinary write path. */
  async prepare(projectId: string, limitBytes?: number): Promise<ProjectStorageLocation> {
    if (limitBytes !== undefined && (!Number.isSafeInteger(limitBytes) || limitBytes <= 0)) throw new Error("项目存储上限必须是有效的正整数");
    const path = this.subvolume(projectId);
    const previous = this.preparations.get(projectId);
    const task = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      await this.checkPool();
      const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!existing) {
        // Fail before creating anything if this filesystem's quotas are disabled
        // or their accounting needs repair. Never enable/rescan the shared pool.
        await this.qgroups(this.root);
        await this.btrfs(["subvolume", "create", path]);
      }
      if (limitBytes === undefined) await this.projectGroup(path);
      else await this.applyLimit(path, limitBytes);
      const location = this.location(projectId);
      for (const [child, mode] of [[location.workspace, 0o755], [location.privateFiles, privateMode]] as const) {
        await mkdir(child, { recursive: true, mode });
        const status = await lstat(child);
        if (!status.isDirectory() || status.ino === 256 ||
            (mode === privateMode && (status.uid !== process.getuid?.() || (status.mode & 0o077) !== 0)))
          throw new Error("项目存储目录与预期的权限或文件系统边界不一致");
      }
      return location;
    });
    this.preparations.set(projectId, task);
    try { return await task; }
    finally { if (this.preparations.get(projectId) === task) this.preparations.delete(projectId); }
  }

  /** Existing managed projects never create a replacement if a mount is missing. */
  async resize(projectId: string, limitBytes: number): Promise<NativeProjectStorageUsage> {
    if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0) throw new Error("项目存储上限必须是有效的正整数");
    const path = this.subvolume(projectId);
    await this.checkPool();
    const changed = await this.applyLimit(path, limitBytes);
    this.usageSamples.delete(projectId);
    return changed;
  }

  /** A native counter for the control plane; callers should sample on demand. */
  async usage(projectId: string): Promise<NativeProjectStorageUsage> {
    await this.checkPool();
    return (await this.projectGroup(this.subvolume(projectId))).usage;
  }

  forgetObservedUsage(projectId: string) { this.usageSamples.delete(projectId); }
  observedUsage(projectId: string) {
    const cached = this.usageSamples.get(projectId);
    if (cached && cached.until > Date.now()) return cached.result;
    this.usageSamples.delete(projectId);
    if (this.usageSamples.size >= 128) this.usageSamples.delete(this.usageSamples.keys().next().value!);
    const sample = { until: Date.now() + 30_000, result: this.usage(projectId) };
    this.usageSamples.set(projectId, sample);
    return sample.result;
  }

  private subvolume(projectId: string) {
    return managedStorageLocation(this.root, projectId).volume;
  }

  private async poolIdentity() {
    await this.checkPool();
    const {stdout}=await execute("findmnt",["--noheadings","--output","UUID","--target",this.root],{timeout:5000});
    const uuid=stdout.trim();
    if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uuid))throw new Error("无法确认原项目存储池身份");
    return uuid;
  }
  async retirementIdentity(projectId:string) {
    const pool=await this.poolIdentity(),path=this.subvolume(projectId);
    const {id}=await this.projectGroup(path);
    const uuid=/^\s*UUID:\s*([0-9a-f-]{36})\s*$/im.exec(await this.btrfs(["subvolume","show",path]))?.[1];
    if(!uuid)throw new Error("无法确认项目子卷身份");
    return {pool,id:id.slice(2),uuid};
  }
  async retire(projectId:string, receipt:{pool:string;id:string;uuid:string}) {
    if(await this.poolIdentity()!==receipt.pool)throw new Error("原项目存储池未挂载");
    const path=this.subvolume(projectId);
    const exists=await lstat(path).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==="ENOENT")return false;throw e;});
    if(exists) {
      const current=await this.retirementIdentity(projectId);
      if(current.uuid!==receipt.uuid||current.id!==receipt.id)throw new Error("项目子卷已更换，拒绝删除");
      await this.btrfs(["subvolume","delete","--commit-after",path]);
    } else {
      // A rename on the original filesystem is not a deletion.
      const inventory=await this.btrfs(["subvolume","list","-u",this.root]);
      if(inventory.split("\n").some(line=>line.startsWith(`ID ${receipt.id} `)||line.includes(receipt.uuid)))
        throw new Error("原项目子卷仍存在，但位置已改变");
    }
    await this.btrfs(["subvolume","sync",this.root,receipt.id]);
    this.usageSamples.delete(projectId);
  }

  private async checkPool() {
    if (process.platform !== "linux") throw new Error("此宿主不支持 Btrfs 项目存储");
    const [status, canonical, filesystem] = await Promise.all([lstat(this.root), realpath(this.root), statfs(this.root)]);
    if (!status.isDirectory() || canonical !== this.root || filesystem.type !== btrfsMagic ||
        status.uid !== process.getuid?.() || (status.mode & 0o022) !== 0)
      throw new Error("项目存储池必须是宿主管理的 Btrfs 目录");
  }

  private async projectGroup(path: string) {
    const status = await lstat(path);
    if (!status.isDirectory() || status.ino !== 256 ||
        status.uid !== process.getuid?.() || (status.mode & 0o022) !== 0)
      throw new Error("项目存储必须是宿主管理的独立子卷");
    const rootId = (await this.btrfs(["inspect-internal", "rootid", path])).trim();
    if (!/^[1-9]\d*$/.test(rootId) || BigInt(rootId) < 256n) throw new Error("项目存储子卷标识无效");
    const id = `0/${rootId}`;
    return { id, usage: this.parseGroup(await this.qgroups(path), id) };
  }

  private async applyLimit(path: string, limitBytes: number) {
    const group = await this.projectGroup(path), limit = BigInt(limitBytes);
    if (group.usage.limitBytes === limit) return group.usage;
    const growth = limit - (group.usage.limitBytes ?? group.usage.usedBytes);
    if (growth > 0n) {
      const fs = await statfs(path, { bigint: true });
      // Btrfs metadata and host housekeeping need space too. Existing
      // projects remain accessible if unrelated files fill the shared pool.
      const reserve = 256n * 1024n ** 2n;
      if (fs.bavail * fs.bsize < growth + reserve) throw new Error("主机存储池剩余空间不足");
    }
    await this.btrfs(["qgroup", "limit", String(limitBytes), group.id, path]);
    const applied = this.parseGroup(await this.qgroups(path), group.id);
    if (applied.limitBytes !== limit) throw new Error("文件系统未确认项目存储上限");
    return applied;
  }

  private qgroups(path: string) { return this.btrfs(["qgroup", "show", "--raw", "-rf", path]); }

  private parseGroup(output: string, id: string): NativeProjectStorageUsage {
    for (const line of output.split("\n")) {
      const [key, used, , limit] = line.trim().split(/\s+/, 5);
      if (key !== id) continue;
      if (!/^\d+$/.test(used ?? "") || (limit !== "none" && !/^\d+$/.test(limit ?? ""))) break;
      return { usedBytes: BigInt(used), ...(limit !== "none" && { limitBytes: BigInt(limit) }) };
    }
    throw new Error("文件系统未返回可信的项目配额");
  }

  private async btrfs(args: string[]) {
    try {
      const { stdout, stderr } = await execute("btrfs", args, {
        timeout: 10_000, maxBuffer: 128 * 1024, env: { ...process.env, LC_ALL: "C" },
      });
      if (stderr.trim()) throw new Error("文件系统配额状态不可靠");
      return stdout;
    } catch {
      throw new Error("无法操作 Btrfs 项目配额，请检查宿主工具和存储池的配额状态");
    }
  }
}
