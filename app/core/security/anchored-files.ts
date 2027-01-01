import { accessSync, constants, fstatSync, lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { mkdir, open, readFile, statfs, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { BinaryFileError, staleBinaryFile, unsupportedBinaryPlatform, unsupportedBinaryStorage, type DirectoryAnchor } from "./binary-storage.ts";

const directoryFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const fileFlags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
// Do not admit unverified network or userspace mounts to the blocking commit step.
const supportedTypes = new Set([0xef53, 0x58465342, 0x9123683e, 0x794c7630, 0x01021994]); // ext, XFS, Btrfs, overlay, tmpfs
export const linuxBinaryStorageAvailable = () => process.platform === "linux" && !!constants.O_NOFOLLOW && !!constants.O_DIRECTORY;
const procPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
const sameObject = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

async function fileMountId(handle: FileHandle) {
  const info = await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8");
  const id = /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
  if (!id) throw unsupportedBinaryStorage();
  return id;
}

export class AnchoredDirectory {
  readonly path: string;
  private readonly handle: FileHandle;
  private constructor(path: string, handle: FileHandle) { this.path = path; this.handle = handle; }

  static async open(path: string, signal: AbortSignal, purpose: "document" | "download" = "document", anchor?: DirectoryAnchor) {
    if (!linuxBinaryStorageAvailable()) throw unsupportedBinaryPlatform();
    if (!isAbsolute(path)) throw unsupportedBinaryStorage();
    const directory = resolve(path);
    let handle = await open("/", directoryFlags);
    try {
      const containing = directory.split("/").filter(Boolean);
      let opened = "/", anchorMount: string | undefined;
      for (let index = 0; ; index++) {
        signal.throwIfAborted();
        if (anchor?.path === opened) {
          if (!anchor.matches(fstatSync(handle.fd))) throw staleBinaryFile();
          anchorMount = await fileMountId(handle);
        }
        const name = containing[index];
        if (!name) break;
        const child = await open(join(procPath(handle), name), directoryFlags);
        const previous = handle;
        handle = child;
        await previous.close();
        opened = join(opened, name);
      }
      if (anchor && !anchorMount) throw staleBinaryFile();
      if (anchorMount && await fileMountId(handle) !== anchorMount) throw unsupportedBinaryStorage();
      // Browser downloads only read a pinned descriptor; they do not require
      // the filesystem's atomic replacement and staging guarantees.
      if (purpose === "document" && !supportedTypes.has((await statfs(procPath(handle))).type >>> 0)) throw unsupportedBinaryStorage();
      return new AnchoredDirectory(directory, handle);
    } catch (error) {
      await handle.close();
      if (["ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw staleBinaryFile();
      throw error;
    }
  }

  entry(name: string) {
    if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) throw new Error("Invalid anchored filename");
    return join(procPath(this.handle), name);
  }

  async child(name: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const entry = this.entry(name);
    let child: AnchoredDirectory | undefined;
    try {
      child = new AnchoredDirectory(join(this.path, name), await open(entry, directoryFlags));
      await child.ensurePrivate();
      return child;
    } catch (error) {
      await child?.close().catch(() => {});
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try { await mkdir(entry, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    child = new AnchoredDirectory(join(this.path, name), await open(entry, directoryFlags));
    try {
      await child.ensurePrivate();
      return child;
    } catch (error) {
      await child.close();
      throw error;
    }
  }

  static async openPrivateStage(root: string, parts: readonly string[], signal: AbortSignal) {
    let current = await AnchoredDirectory.open(root, signal);
    try {
      current.assertCurrent();
      for (const name of parts) {
        const previous = current;
        current = await previous.child(name, signal);
        await previous.close();
      }
      return current;
    } catch (error) { await current.close(); throw error; }
  }

  /**
   * A stage may have been created by an older host, a copied project, or a
   * deployment with a permissive umask. It is safe to repair it only after the
   * descriptor has been opened with O_NOFOLLOW and ownership has been checked.
   * Never leave group/other bits enabled on a directory that stores App drafts.
   */
  private async ensurePrivate() {
    const owner = BigInt(process.getuid!());
    let info = this.statDirectory();
    if (info.uid !== owner) throw unsupportedBinaryStorage();
    if ((info.mode & 0o777n) !== 0o700n) {
      try { await this.handle.chmod(0o700); }
      catch { throw unsupportedBinaryStorage(); }
      info = this.statDirectory();
    }
    if (info.uid !== owner || (info.mode & 0o777n) !== 0o700n) throw unsupportedBinaryStorage();
  }

  async openFile(name: string, flags = constants.O_RDONLY, mode?: number) {
    return open(this.entry(name), flags | fileFlags, mode);
  }

  stat(name: string) { return lstatSync(this.entry(name), { bigint: true, throwIfNoEntry: false }); }
  requireWritable(name: string) { accessSync(this.entry(name), constants.W_OK); }
  statDirectory() { return fstatSync(this.handle.fd, { bigint: true }); }
  mountId() { return fileMountId(this.handle); }
  async containsFileMount(file: FileHandle) { return await fileMountId(file) === await this.mountId(); }
  contentsPath() { return procPath(this.handle); }
  close() { return this.handle.close(); }

  assertCurrent() {
    try {
      if (realpathSync(procPath(this.handle)) !== this.path || realpathSync(this.path) !== this.path
        || !sameObject(lstatSync(this.path, { bigint: true }), this.statDirectory())) throw staleBinaryFile();
    } catch (error) {
      if (error instanceof BinaryFileError) throw error;
      throw staleBinaryFile();
    }
  }
}

export function binaryFileVersion(stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw unsupportedBinaryStorage();
  return "bin1-" + createHash("sha256").update(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`).digest("hex");
}
