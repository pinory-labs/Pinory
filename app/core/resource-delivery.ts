import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renameManagedDirectory } from "../../resources/extension-runtime/runtime-manager.mjs";
import { dependencyArchive } from "../../resources/extension-runtime/linux-release.ts";
import type { PackageContents } from "./platform/package-codec.ts";
import { DeliveryTarget } from "./platform/delivery-target.ts";
import { sourceSettings } from "./platform/download-sources.ts";
import { resolveProjectExecutionTarget } from "./platform/execution.ts";
import { requireLocalSpace } from "./offline-import.ts";
import { pathInside } from "./security/resources.ts";
import type { ResourceImportPreview } from "./resource-import.ts";

export async function exportDelivery(options: {
  projectDir: string; preview: ResourceImportPreview; destination: string; contents: PackageContents;
  target?: string; signal?: AbortSignal; checkRead(path: string): void; authorizeDownload(): Promise<void>;
}) {
  const { projectDir, preview, destination, contents, signal } = options;
  const root = preview.sourcePath;
  if (preview.sourceType !== "directory" || pathInside(root, destination))
    throw new Error("Use a package directory and a separate new destination.");
  let target = options.target;
  if (!target) {
    const runner = await resolveProjectExecutionTarget(projectDir, undefined, true);
    target = `${runner.platform}-${runner.architecture}`;
  }
  const entry = preview.kind === "skill" ? "SKILL.md" :
    preview.manifestFormat === "openclaw" ? "openclaw.plugin.json" : `${preview.kind}.json`;
  const delivery = new DeliveryTarget(preview.kind, entry, target);
  const { inventory: source, coverage } = await delivery.inspect(root, false, signal);
  const keep = new Set(contents === "bundled" ? coverage.bundled : []);
  const files = source.entries.filter(e => !dependencyArchive(e.name) || keep.has(e.name));
  await requireLocalSpace(projectDir, destination, files.reduce((total, e) => total + e.size, 0), true);
  if (contents === "bundled" && coverage.missing.length) await options.authorizeDownload();
  signal?.throwIfAborted();
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, ".pinory-delivery-"));
  let committed = false;
  try {
    for (const file of files) {
      signal?.throwIfAborted();
      options.checkRead(file.path);
      const current = await lstat(file.path);
      if (!current.isFile() || current.dev !== file.dev || current.ino !== file.ino || !pathInside(root, file.path))
        throw new Error("Package changed during export. Retry with the completed package.");
      const output = join(stage, file.name);
      await mkdir(dirname(output), { recursive: true });
      await copyFile(file.path, output, constants.COPYFILE_EXCL);
    }
    if (contents === "bundled" && coverage.missing.length) {
      await delivery.complete(stage, coverage, sourceSettings().effective, signal);
    }
    // Recheck the independent tree without consulting the author's installed environment.
    const { inventory: result, coverage: verified } = await delivery.inspect(stage, contents === "bundled", signal);
    signal?.throwIfAborted();
    if (!pathInside(projectDir, destination) || await lstat(destination).then(() => true, error => {
      if (error.code !== "ENOENT") throw error;
      return false;
    })) throw new Error("Choose a new destination inside the project.");
    await renameManagedDirectory(stage, destination);
    committed = true;
    return { sourcePath: destination, contents, target, files: result.files, bytes: result.bytes,
      dependencyBytes: result.dependencyBytes, omitted: source.omitted, missing: verified.missing,
      runtimes: verified.runtimes, dependenciesComplete: verified.missing.length === 0 };
  } finally {
    if (!committed && pathInside(parent, stage) && pathInside(projectDir, stage))
      await rm(stage, { recursive: true, force: true });
  }
}
