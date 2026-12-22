import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { ZipFile } from "yazl";
import type { DistributionManifest } from "../../../resources/extension-runtime/package-contract.ts";
import { workspaceThemeDocuments } from "../../../resources/extension-runtime/workspace-theme.ts";
import type { WorkspaceThemePackage } from "../../../resources/extension-runtime/workspace-theme-archive.ts";

export function themeDigest(pkg: WorkspaceThemePackage) {
  const hash = createHash('sha256').update(JSON.stringify(pkg.theme));
  for (const [path, bytes] of pkg.assets) hash.update(JSON.stringify([path, bytes.byteLength])).update(bytes);
  return hash.digest('hex');
}

export function writeWorkspaceThemeZip(pkg: WorkspaceThemePackage, manifest?: DistributionManifest) {
  const documents = workspaceThemeDocuments(pkg.theme);
  const zip = new ZipFile();
  const stream = zip.outputStream as Readable;
  zip.on("error", error => stream.destroy(error));
  const options = { mtime: new Date("2000-01-01"), mode: 0o100644 };
  let files = documents.size, expandedBytes = 0;
  if (manifest) {
    if (manifest.kind !== "theme" || manifest.extensionId !== pkg.theme.id) throw new Error("无效的工作区主题发布清单");
    const bytes = Buffer.from(JSON.stringify(manifest));
    zip.addBuffer(bytes, "pinory-package.json", options);
    expandedBytes += bytes.length;
    files++;
  }
  for (const [path, text] of documents) {
    const bytes = Buffer.from(text);
    zip.addBuffer(bytes, path, options);
    expandedBytes += bytes.length;
  }
  for (const [path, bytes] of pkg.assets) {
    zip.addBuffer(Buffer.from(bytes), path, { ...options, compress: !path.endsWith(".png") });
    files++;
    expandedBytes += bytes.byteLength;
  }
  zip.end();
  return { stream, files, expandedBytes };
}
