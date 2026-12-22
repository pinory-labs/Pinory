import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { planInstall } from "../../../resources/extension-runtime/dependency-install.mjs";
import type { SourcePolicy } from "../../../resources/extension-runtime/download-sources.mjs";
import type { DependencyManifest, DependencyCoverage } from "../../../resources/extension-runtime/linux-release.ts";
import { fetchRuntimeDistribution } from "../../../resources/extension-runtime/runtime-manager.mjs";
import { inspectPackageFiles, validateReleaseDirectory } from "./package-codec.ts";

/** A distribution targets the recipient, not necessarily the build machine. */
export class DeliveryTarget {
  readonly target: string;
  readonly manifest: DependencyManifest;
  constructor(kind: string, entry: string, target: string) {
    if (!/^(linux|win32|darwin)-(x64|arm64|arm|ia32|riscv64)$/.test(target))
      throw new Error("Specify the delivery target, for example linux-x64.");
    this.target = target;
    const [platform, arch] = target.split("-") as [string, string];
    this.manifest = { kind, entry, requirements: { environments: [
      { modes: ["host-unrestricted"], platforms: [platform], architectures: [arch] }
    ] } };
  }

  async inspect(root: string, bundled = false, signal?: AbortSignal) {
    const inventory = await inspectPackageFiles(root, signal, "bundled", "local");
    const names = new Set(inventory.entries.map(e => e.name));
    const [coverage] = await validateReleaseDirectory(root, this.manifest, names, signal, this.target);
    if (!coverage) throw new Error("No declared delivery target: " + this.target);
    if (bundled && coverage.missing.length) throw new Error("Incomplete offline package: " + coverage.missing.join(", "));
    return { inventory, coverage };
  }

  async complete(stage: string, coverage: DependencyCoverage, policy?: SourcePolicy, signal?: AbortSignal) {
    if (coverage.target !== this.target) throw new Error("Dependency target changed during delivery");
    const [platform, arch] = this.target.split("-");
    for (const { language, lock, version } of coverage.locks) {
      signal?.throwIfAborted();
      const directory = join(stage, "vendor", language === "node" ? "npm" : this.target);
      await mkdir(directory, { recursive: true });
      const plan = await planInstall({ packageRoot: stage, language, lockBytes: await readFile(join(stage, lock)),
        runtime: { version }, pythonWheelhouse: language === "python" ? directory : undefined, platform, arch, policy });
      await plan.download(directory, (url, init = {}) => {
        const signals = [AbortSignal.timeout(180000)];
        if (signal) signals.push(signal);
        if (init.signal) signals.push(init.signal);
        return fetchRuntimeDistribution(url, { ...init, signal: AbortSignal.any(signals) });
      });
    }
  }
}
