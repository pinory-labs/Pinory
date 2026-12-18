import { dirname } from "node:path";
import { lstat, statfs } from "node:fs/promises";
import { prepareProjectStorage } from "./project-storage-policy.ts";
import { inspectPackageFiles, validateReleaseDirectory } from "./platform/package-codec.ts";
import { resolveProjectExecutionTarget } from "./platform/execution.ts";
import { resolveRuntimeInstallation } from "../../resources/extension-runtime/runtime-environment.mjs";
import { runtimeDir } from "./paths.ts";
import type { ResourceImportPreview } from "./resource-import.ts";

// Check only the source. A ready environment in the exporting project says
// nothing about whether a new project can install these files offline.
export async function offlineImportReport(projectDir: string, preview: ResourceImportPreview, signal?: AbortSignal) {
  const root = preview.sourceType === "directory" ? preview.sourcePath : dirname(preview.sourcePath);
  const target = await resolveProjectExecutionTarget(projectDir, undefined, true);
  if (!target.architecture) throw new Error("Cannot identify the project runner. Check the container service and retry.");
  const platform = `${target.platform}-${target.architecture}`;
  if (preview.sourceType === "file" && preview.kind === "plugin") {
    return { target: platform, bytes: (await lstat(preview.sourcePath)).size, dependencyBytes: 0,
      missing: [], missingRuntimes: [], ready: true };
  }
  const files = await inspectPackageFiles(root, signal, "bundled", "local");
  const entry = preview.kind === "skill" ? "SKILL.md" : preview.manifestFormat === "openclaw" ? "openclaw.plugin.json" : `${preview.kind}.json`;
  const [coverage] = await validateReleaseDirectory(root, {
    kind: preview.kind, entry, requirements: { environments: [
      { modes: [target.mode], platforms: [target.platform], architectures: [target.architecture] }
    ] }
  }, new Set(files.entries.map(file => file.name)), signal, platform);
  if (!coverage) throw new Error("Missing offline target: " + platform);
  const missingRuntimes = coverage.runtimes.filter(spec => {
    const [name, version] = spec.split("@");
    return !resolveRuntimeInstallation(runtimeDir, name!, target.platform, target.architecture!, version);
  });
  return { target: platform, bytes: files.bytes, dependencyBytes: files.dependencyBytes, missing: coverage.missing,
    missingRuntimes, ready: !coverage.missing.length && !missingRuntimes.length };
}

export async function requireLocalSpace(projectDir: string, destination: string, bytes: number, project: boolean) {
  const policy = project ? await prepareProjectStorage(projectDir) : undefined;
  if (policy?.maxProjectBytes !== undefined && bytes > policy.maxProjectBytes)
    throw Object.assign(new Error("Package exceeds the project quota. Free space or increase the quota."), { code: "EDQUOT" });
  let path = destination;
  for (;;) {
    try {
      const fs = await statfs(path);
      if (fs.bavail * fs.bsize < bytes) throw Object.assign(new Error(`Installation requires at least ${bytes} free bytes.`), { code: "ENOSPC" });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || path === dirname(path)) throw error;
      path = dirname(path);
    }
  }
}
