import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { ZipFile } from "yazl";
import { validateDistributionEntry, type DistributionManifest } from "../../../resources/extension-runtime/package-contract.ts";
import type { WorkspaceThemePackage } from "../../../resources/extension-runtime/workspace-theme-archive.ts";

export function themeDigest(pkg: WorkspaceThemePackage) {
  const hash = createHash('sha256').update(JSON.stringify(pkg.theme));
  for (const [path, bytes] of pkg.assets) hash.update(JSON.stringify([path, bytes.byteLength])).update(bytes);
  return hash.digest('hex');
}

export function writeWorkspaceThemeZip(pkg: WorkspaceThemePackage, manifest?: DistributionManifest) {
  const definition = JSON.stringify(pkg.theme);
  const zip = new ZipFile();
  const stream = zip.outputStream as Readable;
  zip.on("error", error => stream.destroy(error));
  const options = { mtime: new Date("2000-01-01"), mode: 0o100644 };
  let files = 1, expandedBytes = Buffer.byteLength(definition);
  if (manifest) {
    if (validateDistributionEntry(manifest, definition) !== "workspace-theme") throw new Error("无效的工作区主题发布清单");
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), "pinory-package.json", options);
    files++;
  }
  zip.addBuffer(Buffer.from(definition), "theme.json", options);
  for (const [path, bytes] of pkg.assets) {
    zip.addBuffer(Buffer.from(bytes), path, { ...options, compress: false });
    files++;
    expandedBytes += bytes.byteLength;
  }
  zip.end();
  return { stream, files, expandedBytes };
}
