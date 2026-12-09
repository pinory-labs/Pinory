import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveRuntimeInstallation } from "../../../../resources/extension-runtime/runtime-environment.mjs";
import type { RuntimeEnvironmentDeclaration } from "../../../../resources/extension-runtime/runtime-manager.mjs";
import type { SandboxMount } from "./types.ts";
import type { ExtensionDependencyStorage } from "./filesystem-capabilities.ts";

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
