import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { extensionAssetContentType } from "../extension-assets.ts";
import { packageInstallDirectory } from "../../../resources/extension-runtime/dependency-layout.mjs";

const excluded = new Set(["node_modules", ".git", ".pi", packageInstallDirectory]);

/** An immutable URL describes a released set of bytes, not a mutable directory. */
export class AppAssetVersion {
  readonly revision: string;
  readonly weight: number;
  private readonly root: string;
  private readonly files = new Map<string, string>();

  constructor(packagePath: string) {
    this.root = realpathSync(packagePath);
    const revision = createHash("sha256");
    let count = 0, weight = 256;
    let buffer: Buffer | undefined;
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
        if (excluded.has(entry.name)) continue;
        const path = join(directory, entry.name);
        if (++count > 20_000) throw new Error("Extension package contains too many assets");
        if (entry.isDirectory()) { visit(path); continue; }
        const key = relative(this.root, path);
        if (!entry.isFile() || !extensionAssetContentType(path)) {
          const stat = lstatSync(path);
          revision.update(JSON.stringify([key, stat.size, stat.mtimeMs]));
          continue;
        }
        const fd = openSync(path, "r");
        const hash = createHash("sha256");
        try {
          buffer ??= Buffer.allocUnsafe(128 * 1024);
          for (let size; (size = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, size));
        } finally { closeSync(fd); }
        const digest = hash.digest("hex");
        this.files.set(key, digest);
        weight += 224 + key.length * 2;
        revision.update(JSON.stringify([key, digest]));
      }
    };
    visit(this.root);
    this.revision = revision.digest("hex");
    this.weight = weight;
  }

  read(path: string): Buffer {
    const digest = this.files.get(relative(this.root, path));
    if (!digest) throw new Error("App asset not present in this version");
    const bytes = readFileSync(path);
    if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("App asset changed");
    return bytes;
  }
}
