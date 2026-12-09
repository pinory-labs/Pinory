/** Used inside the trusted Supervisor and by Core when validating task mounts. */
export function validRuntimeInstallerCacheMount(mount: { target: string; access: string; installerCache?: { key: string } }): boolean {
  return !mount.installerCache || mount.access === "read" && /^[a-f0-9]{64}$/.test(mount.installerCache.key)
    && /^\/pinory\/runtime\/node\/[0-9][A-Za-z0-9_.-]*\/linux-(?:x64|arm64)\/lib\/node_modules\/npm$/.test(mount.target);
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
