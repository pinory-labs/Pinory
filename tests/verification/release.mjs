// Build a disposable release without overwriting the user's running build/dist.
import { cpSync, mkdirSync, readdirSync, existsSync, symlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { build } from "esbuild";
import { build as buildUi } from "vite";
import { compressedWorkspaceAssets, hostUiBuildOptions, hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { buildAppUi } from "../../scripts/build-app-ui.mjs";
import { buildPluginPanels } from "../../scripts/build-plugin-panels.mjs";

export async function verificationRelease(directory) {
  const source = resolve(import.meta.dirname, "../..");
  mkdirSync(directory, { recursive: true });
  for (const item of ["resources", "package.json"]) cpSync(join(source, item), join(directory, item), {
    recursive: true, filter: file => !["vendor", "node_modules", ".pi"].includes(basename(file))
  });
  symlinkSync(join(source, "node_modules"), join(directory, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await buildPluginPanels(join(directory, "resources/extensions"));
  const options = { bundle: true, platform: "node", target: "node22", format: "esm", packages: "external", logLevel: "warning" };
  const entries = Object.fromEntries([
    ["server/server", "app/server/server.ts"], ["server/control-plane", "app/core/control-plane/index.ts"],
    ["server/background-store", "app/core/extension-background-store-worker.ts"],
    ["server/native-filesystem-worker", "app/core/security/native-filesystem-worker.ts"],
    ["server/transcript-worker", "app/server/transcript-worker.ts"],
    ["server/project-extension-worker", "app/core/extension-project-worker-entry.ts"],
    ["server/readiness-check", "scripts/wait-pinory-server.mjs"],
    ...["directory-guard", "mcp-bridge", "app-interaction", "resource-management", "collaboration", "media-references", "model-capabilities", "turn-plan"].map(name => [`pi-extensions/${name}/index`, `app/core/pi-extensions/${name}/index.ts`])
  ].map(([name, file]) => [name, join(source, file)]));
  await build({ ...options, entryPoints: entries, outdir: join(directory, "build") });
  await build({ ...options, entryPoints: { "security-worker": join(source, "app/core/security/worker-entry.ts"), "file-protocol-service": join(source, 'app/core/system/file-protocol-service.ts') },
    splitting: true, outExtension: { ".js": ".mjs" }, chunkNames: "worker-[name]-[hash]", outdir: join(directory, "build/server") });
  await buildUi({ configFile: false, root: source, plugins: [...hostUiPlugins(), compressedWorkspaceAssets], logLevel: "warn",
    build: { ...hostUiBuildOptions(source), outDir: join(directory, "dist"), emptyOutDir: true } });
  for (const entry of readdirSync(join(source, 'resources/apps'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const ui=join(source,'resources/apps',entry.name,'ui'), config=join(ui,'vite.config.ts');
    if (existsSync(config)) await buildAppUi(join(source, "resources/apps", entry.name), {
      outDir: join(directory, "resources/apps", entry.name, "ui/dist"),
    });
  }
  cpSync(join(source,'app/core/security/windows-job'),join(directory,'build/security/windows-job'),{recursive:true});
  return directory;
}
