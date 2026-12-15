import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { agentDir, resourceSkillsDir } from "./paths.ts";
import { extensionInstallations } from "./extension-installations.ts";
import { installedIdentity } from "./installation-identity.ts";
import { packageDataSegment } from "./project-pi-layout.ts";
import type { StoragePackageIdentity } from "../shared/project-storage-usage.ts";

export type PackageInstallation = StoragePackageIdentity & { name: string; path: string; project: boolean };

/** Inventory manifests only. Measuring storage must not load extensions or start services. */
export function installedPackageIdentity(path: string, kind: "app" | "plugin" | "skill") {
  const fallback = lstatSync(path).isDirectory() ? basename(path) : basename(path, extname(path));
  if (kind !== "skill") {
    const manifest = join(path, `${kind}.json`);
    if (existsSync(manifest)) {
      const stat = lstatSync(manifest);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid extension manifest");
      try {
        const raw = JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
        const declared = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallback;
        const id = installedIdentity(path, kind, declared);
        return { id, name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id };
      } catch { /* Disabled or damaged installations still have a directory identity. */ }
    }
  }
  return { id: fallback, name: fallback };
}
export function storageInstallations(project: string): PackageInstallation[] {
  const pi = lstatSync(join(project, ".pi"), { throwIfNoEntry: false });
  // The filesystem scan will report the unexpected entry. Never discover
  // extensions through a replaced .pi or lose the rest of the project's usage.
  if (pi && !pi.isDirectory()) return [];
  const result: PackageInstallation[] = [];
  for (const kind of ["app", "plugin", "skill"] as const) {
    const items = kind === "skill" ? [resourceSkillsDir, join(agentDir, "skills"), join(project, ".pi", "skills")].flatMap((root, i) => {
      if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
      return readdirSync(root, { withFileTypes: true }).filter(e => !e.name.startsWith(".") && (e.isDirectory() || e.isFile() && /\.md$/i.test(e.name)))
        .map(e => ({ path: join(root, e.name), scope: i === 2 ? "project" : "shared" }));
    }) : extensionInstallations(project, agentDir, kind, { skipInvalidRoot: true });
    for (const item of items) {
      try {
        const info = installedPackageIdentity(item.path, kind);
        if (packageDataSegment(kind, info.id)) result.push({ ...info, kind, path: item.path, project: item.scope === "project" });
      } catch { /* An unreadable installation must not prevent accounting for the remaining project. */ }
    }
  }
  return result;
}
