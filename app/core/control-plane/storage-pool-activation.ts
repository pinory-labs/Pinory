import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rename, statfs, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { BtrfsProjectStorage } from "./btrfs-project-storage.ts";
import { inspectDirectoryQuota, poolFormat, verifyDirectoryQuota, type PoolFormat } from "./native-project-storage.ts";

const run = promisify(execFile);
const options = { timeout: 10_000, maxBuffer: 128 * 1024, env: { ...process.env, LC_ALL: "C" } };
const MiB = 1024 ** 2;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const validBytes = (n: number) => Number.isSafeInteger(n) && n >= MiB && n <= 2 ** 50 && n % 1024 === 0;
type State = "platform" | "filesystem" | "quota-off" | "quota-exempt" | "permissions" | "tools" | "space" | "unavailable" | "checking" | "ready" | "enabled";
type Status = { state: State; pool?: string; bytes?: number; needsQuotaEnable?: boolean };
type Receipt = { pool: string; bytes: number; format?:PoolFormat };
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

/** Only enable() may change filesystem-wide quota accounting. Ordinary heartbeats share a cached read. */
export class StoragePoolActivation {
  private cached?: { until: number; status: Promise<Status> };
  private readonly driver: BtrfsProjectStorage;
  private readonly receipt: string;
  private readonly root: string;
  constructor(root: string) {
    this.root = root;
    this.driver = new BtrfsProjectStorage(root);
    this.receipt = join(root, ".pinory-quota.json");
  }
  status(): Promise<Status> {
    if (!this.cached || this.cached.until <= Date.now())
      this.cached = { until: Date.now() + 300_000, status: this.inspect() };
    return this.cached.status;
  }
  private async inspect(): Promise<Status> {
    if (process.platform !== "linux") return { state: "platform" };
    try {
      const path = await lstat(this.root).then(() => this.root, e => { if (!missing(e)) throw e; return dirname(this.root); });
      const [fs, dir, canonical] = await Promise.all([statfs(path, { bigint: true }), lstat(path), realpath(path)]);
      const format=poolFormat(fs.type);
      if (!format) return { state: "filesystem" };
      if (!dir.isDirectory() || dir.uid !== process.getuid?.() || canonical !== path || (dir.mode & 0o022))
        return { state: "permissions" };
      const processStatus=await readFile("/proc/self/status","utf8");
      const caps = /^CapEff:\s*([a-f\d]+)/im.exec(processStatus);
      if (!caps || !(BigInt("0x" + caps[1]) & (1n << 21n))) return { state: "permissions" };
      const pool = (await run("findmnt", ["-n", "-o", "UUID", "-T", path], options)).stdout.trim();
      if (!uuid.test(pool)) return { state: "unavailable" };
      const saved: Receipt | null = await readFile(this.receipt, "utf8").then(JSON.parse, e => { if (!missing(e)) throw e; return null; });
      if (saved && (saved.pool !== pool || (saved.format ?? "btrfs") !== format || !validBytes(saved.bytes))) return { state: "unavailable" };
      const configured = format==="btrfs" && process.env.PINORY_PROJECT_STORAGE === "btrfs" ? Number(process.env.PINORY_PROJECT_STORAGE_POOL_BYTES) : undefined;
      if (configured !== undefined && !validBytes(configured)) return { state: "unavailable" };
      const fixed = saved?.bytes ?? configured;
      const free = Number(fs.bavail * fs.bsize);
      const bytes = fixed ?? Math.min(2 ** 50, Math.floor((free - Math.max(256 * MiB, free * .05)) / MiB) * MiB);
      if (!validBytes(bytes)) return { state: "space" };
      if(format!=="btrfs") {
        const bounds=/^CapBnd:\s*([a-f\d]+)/im.exec(processStatus);
        if(!bounds || ((BigInt("0x"+bounds[1]) | BigInt("0x"+caps[1])) & (1n<<24n))) return {state:"quota-exempt"};
        if(!await inspectDirectoryQuota(path,pool)) return {state:"quota-off"};
        return {state:saved?"enabled":"ready",pool,bytes};
      }
      // Read only the containing subvolume's qgroup. Never force a sync or a full rescan on a heartbeat.
      try {
        const { stdout, stderr } = await run("btrfs", ["qgroup", "show", "--raw", "-rf", path], options);
        if (stderr.trim()) return { state: /rescan.*(?:progress|running)/i.test(stderr) ? "checking" : "unavailable", pool };
        if (!/^\s*0\/\d+\s+\d+\s+\d+/m.test(stdout)) return { state: "unavailable" };
        if (fixed && path !== this.root) await this.driver.initialize();
        return { state: fixed ? "enabled" : "ready", pool, bytes };
      } catch (e) {
        const reason = (e as {stderr?: string}).stderr ?? "";
        if (/quota[s]? (?:is |are )?not enabled/i.test(reason)) return { state: "ready", pool, bytes, needsQuotaEnable:true };
        if (missing(e)) return { state: "tools" };
        if (/permission denied|operation not permitted/i.test(reason)) return { state: "permissions" };
        throw e;
      }
    } catch (e) { return { state: missing(e) ? "tools" : "unavailable" }; }
  }
  async enable(expectedPool: string, requestedBytes: number): Promise<Status> {
    this.cached = undefined;
    const prior = await this.inspect();
    if (prior.pool !== expectedPool || (prior.state !== "ready" && prior.state !== "enabled")) return prior;
    if (prior.state === "enabled") return prior;
    if (!validBytes(requestedBytes) || requestedBytes > prior.bytes!) return { state: "space" };
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const checked = await this.inspect();
      if (checked.state !== "ready" || checked.pool !== expectedPool) return checked;
      if (checked.needsQuotaEnable) await run("btrfs", ["quota", "enable", this.root], options);
      const after = await this.inspect();
      if (after.pool !== expectedPool || after.state !== "ready" && after.state !== "enabled") return after;
      const format=poolFormat((await statfs(this.root,{bigint:true})).type);
      if(format==="btrfs") await this.driver.verifyQuotaControl();
      else if(format==="ext4"||format==="xfs") await verifyDirectoryQuota(this.root,expectedPool);
      else return {state:"filesystem"};
      const temp = join(this.root, `.quota-${randomUUID()}.tmp`);
      await writeFile(temp, JSON.stringify({ pool: expectedPool, bytes: requestedBytes, format }), { flag: "wx", mode: 0o600, flush: true });
      await rename(temp, this.receipt);
      return await this.status();
    } catch { return { state: "unavailable" }; }
    finally { this.cached = undefined; }
  }
}
