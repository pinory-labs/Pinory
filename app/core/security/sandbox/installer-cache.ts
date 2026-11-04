import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveRuntimeInstallation } from "../../../../resources/extension-runtime/runtime-environment.mjs";
import type { RuntimeEnvironmentDeclaration } from "../../../../resources/extension-runtime/runtime-manager.mjs";
import type { SandboxMount } from "./types.ts";
import type { ExtensionDependencyStorage } from "./filesystem-capabilities.ts";

export function validRuntimeInstallerCacheMount(mount: { target: string; access: string; installerCache?: { key: string } }): boolean {
  return !mount.installerCache || mount.access === "read" && /^[a-f0-9]{64}$/.test(mount.installerCache.key)
    && /^\/pinory\/runtime\/node\/[0-9][A-Za-z0-9_.-]*\/linux-(?:x64|arm64)\/lib\/node_modules\/npm$/.test(mount.target);
}

/** Only host-selected preparation mounts may acquire this metadata. */
export function planNodeInstallerCacheMounts(runtimeRoot: string, environment: RuntimeEnvironmentDeclaration | undefined, storage: ExtensionDependencyStorage): SandboxMount[] {
  if (storage === "extension-data") return [];
  const declarations = [environment, ...Object.values(environment?.subprocesses ?? {})];
  const mounts = new Map<string, SandboxMount>();
  for (const declaration of declarations) {
    if (declaration?.language !== "node" || !declaration.dependencies || declaration.executable) continue;
    const runtime = resolveRuntimeInstallation(runtimeRoot, "node", "linux", process.arch, declaration.version);
    if (!runtime) continue; // The normal runtime-installation flow will prepare it first.
    const source = join(runtime.directory, "lib/node_modules/npm");
    const manifest = join(source, "package.json"), cli = join(source, "bin/npm-cli.js");
    if (!existsSync(manifest) || !existsSync(cli)) continue;
    const identity = [runtime.manifest, runtime.version, process.arch, source, readFileSync(manifest, "utf8"),
      ...[runtime.executable, manifest, cli].map(path => { const stat = statSync(path); return [stat.size, stat.mtimeMs, stat.ctimeMs]; })];
    const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    const target = `/pinory/runtime/node/${runtime.version}/linux-${process.arch}/lib/node_modules/npm`;
    mounts.set(target, { source, target, installerCache: { key } });
  }
  return [...mounts.values()];
}

/** Runs outside bwrap. Cached sources are exposed only by a read-only bind. */
export async function prepareSupervisorInstallerCaches(
  mounts: Array<{ source: string; target: string; access: "read" | "write"; installerCache?: { key: string } }>,
  filesystem: Pick<typeof import("node:fs"), "existsSync" | "readFileSync" | "mkdirSync" | "writeFileSync" | "cpSync" | "renameSync" | "rmSync">,
  withLock: <T>(target: string, action: () => Promise<T>) => Promise<T>,
  root = "/pinory/extension-data/.installers"
): Promise<void> {
  for (const mount of mounts) {
    const cache = mount.installerCache;
    if (!cache) continue;
    if (!validRuntimeInstallerCacheMount(mount))
      throw new Error("Invalid runtime installer cache mount");
    const target = root + "/npm/" + cache.key;
    const ready = () => {
      try { return filesystem.readFileSync(target + "/.pinory-installer-ready", "utf8") === cache.key
        && filesystem.existsSync(target + "/bin/npm-cli.js") && filesystem.existsSync(target + "/package.json"); } catch { return false; }
    };
    if (!ready()) await withLock(target, async () => {
      if (ready()) return;
      const stage = target + ".partial";
      try {
        filesystem.rmSync(stage, { recursive: true, force: true });
        filesystem.cpSync(mount.source, stage, { recursive: true, dereference: true });
        if (!filesystem.existsSync(stage + "/bin/npm-cli.js") || !filesystem.existsSync(stage + "/package.json"))
          throw new Error("Incomplete npm installer source");
        filesystem.writeFileSync(stage + "/.pinory-installer-ready", cache.key);
        filesystem.rmSync(target, { recursive: true, force: true });
        filesystem.renameSync(stage, target);
      } finally { filesystem.rmSync(stage, { recursive: true, force: true }); }
    });
    mount.source = target;
  }
}
