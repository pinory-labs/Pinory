import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ExtensionRuntimeBundle } from "./extension-runtime-bundle.mjs";
import { extensionRuntimeEntries } from "../app/core/extension-runtime-entries.ts";
import { buildAppUi } from "./build-app-ui.mjs";
import { ensureRuntimeLayout, resolveRuntimeLayout } from "../resources/extension-runtime/runtime-environment.mjs";
import { extensionPackageLockIssues } from "./check-bundled-extension-locks.mjs";
import { prepareDisplayCatalog } from "../app/core/extension-display-catalog.ts";
import { assertManifestToolInputs } from "../resources/extension-runtime/tool-input-contract.ts";
import { dependencyArchive } from "../resources/extension-runtime/linux-release.ts";
import { isPrivatePackagePath } from "../app/core/platform/package-codec.ts";
import { DeliveryTarget } from "../app/core/platform/delivery-target.ts";

const inside = (parent, path) => {
  const rel = relative(parent, path);
  return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

/** Build to a sibling, so a failed build or download never publishes a partial package. */
export async function packageApp(sourceDirectory, outputDirectory, { withDependencies = false, installLocal = false, skipUiBuild = false, target } = {}) {
  if (installLocal && withDependencies || target !== undefined && !withDependencies)
    throw new Error("Use a delivery target only with --with-dependencies, not for a local installation");
  const source = realpathSync(resolve(sourceDirectory));
  const output = resolve(outputDirectory);
  // Resolve the nearest existing ancestor as well, so symlinked output parents cannot overlap source.
  let ancestor = output;
  while (!existsSync(ancestor)) {
    if (dirname(ancestor) === ancestor) throw new Error("App output drive does not exist");
    ancestor = dirname(ancestor);
  }
  const physicalOutput = resolve(realpathSync(ancestor), relative(ancestor, output));
  if (inside(source, physicalOutput) || inside(physicalOutput, source)) throw new Error("App source and output must not overlap");
  if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory() || readdirSync(output).length)) throw new Error("App output must be a new or empty directory");
  const manifests = ["app.json", "plugin.json"].filter(file => existsSync(join(source, file)));
  if (manifests.length !== 1) throw new Error("Expected one app.json or plugin.json");
  const entry = manifests[0];
  const delivery = withDependencies ? new DeliveryTarget(entry.split(".")[0], entry, target ?? `${process.platform}-${process.arch}`) : undefined;
  mkdirSync(dirname(output), { recursive: true });
  const stage = mkdtempSync(join(dirname(output), ".pinory-build-"));
  try {
    await buildPackage(source, stage, entry, { delivery, installLocal, skipUiBuild });
    // Only remove a pre-existing empty directory; never replace its contents.
    if (existsSync(output)) {
      if (lstatSync(output).isSymbolicLink()) throw new Error("Invalid App output directory");
      rmdirSync(output);
    }
    renameSync(stage, output);
    return output;
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function buildPackage(source, output, manifestFile, { delivery, installLocal, skipUiBuild }) {
  const manifest = JSON.parse(readFileSync(join(source, manifestFile), "utf8"));
  assertManifestToolInputs(manifest);
  const packageJson = existsSync(join(source, "package.json")) ? JSON.parse(readFileSync(join(source, "package.json"), "utf8")) : {};
  const lockIssues = extensionPackageLockIssues(source, "App package");
  if (lockIssues.length) throw new Error("App dependency lock is invalid: " + lockIssues.join("; "));
  const layout = resolveRuntimeLayout(resolve(import.meta.dirname, ".."));
  ensureRuntimeLayout(layout);
  const uiStage = mkdtempSync(join(layout.runtimeHome, "Temp", "app-build-"));
  let uiOutput;
  try {
  const localPath = entry => {
    if (typeof entry !== "string" || !entry || isAbsolute(entry)) throw new Error("Invalid App entry");
    const declared = resolve(source, entry);
    if (!inside(source, declared)) throw new Error("App entry escapes its package: " + entry);
    if (uiOutput && inside(uiOutput.source, declared)) {
      const built = realpathSync(resolve(uiOutput.built, relative(uiOutput.source, declared)));
      if (!inside(uiOutput.built, built)) throw new Error("App build asset escapes its output: " + entry);
      return built;
    }
    const path = realpathSync(declared);
    if (!inside(source, path)) throw new Error("App entry escapes its package: " + entry);
    return path;
  };
  if (!skipUiBuild) await buildAppUi(source, {
    outDir: uiStage, onOutput: directory => { uiOutput = { source: directory, built: uiStage }; },
  });
  if (existsSync(join(source, "pinory-locales"))) cpSync(join(source, "pinory-locales"), join(output, "pinory-locales"), { recursive: true });

  const entries = new Map();
  const rewriteRuntime = entry => {
    if (!/\.(?:[cm]?[jt]s)$/.test(entry)) throw new Error("JavaScript host entries require a JS/TS module; other backends use serverApis.process or MCP stdio command");
    const path = localPath(entry);
    if (!entries.has(path)) entries.set(path, `entry-${entries.size}`);
    return `./runtime-dist/${entries.get(path)}.mjs`;
  };
  const runtimeEntries = extensionRuntimeEntries(source, manifest.runtimeEntries);
  if (runtimeEntries.length) manifest.runtimeEntries = runtimeEntries.map(rewriteRuntime);
  for (const item of [...Object.values(manifest.serverApis ?? {}), ...Object.values(manifest.projectServices ?? {})]) if (!item.process && !item.api) item.entry = rewriteRuntime(item.entry);
  for (const server of Object.values(manifest.mcp?.servers ?? {})) if (server.entry) server.entry = rewriteRuntime(server.entry);
  if (manifest.configPanel?.rpcEntry) manifest.configPanel.rpcEntry = rewriteRuntime(manifest.configPanel.rpcEntry);
  if (manifest.secretProvider?.entry) manifest.secretProvider.entry = rewriteRuntime(manifest.secretProvider.entry);
  if (manifest.browserProvider?.entry) manifest.browserProvider.entry = rewriteRuntime(manifest.browserProvider.entry);
  const runtime = new ExtensionRuntimeBundle(source, output, manifest, packageJson);
  if (entries.size) {
    mkdirSync(join(output, "runtime-dist"));
    await runtime.emit(entries);
  }
  // Copy each declared HTML asset directory, preserving local scripts, styles and media.
  const assetRoots = new Map();
  for (const item of [...(manifest.apps ?? []).flatMap(app => app.preview ? [app, app.preview] : [app]), ...(manifest.uiPanels ?? []), ...(manifest.configPanel ? [manifest.configPanel] : [])]) {
    const path = localPath(item.entry);
    const directory = dirname(path);
    assetRoots.set(directory, relative(source, dirname(resolve(source, item.entry))));
  }
  for (const entry of manifest.skills ?? []) assetRoots.set(localPath(entry), relative(source, resolve(source, entry)));
  const distributable = local => {
    const name = local.replaceAll("\\", "/");
    return !isPrivatePackagePath(name) && !dependencyArchive(name) && !["package-lock.json", "package.json", "THIRD-PARTY-NOTICES.txt"].includes(name);
  };
  for (const [directory, destination] of assetRoots) cpSync(directory, join(output, destination), { recursive: true, dereference: true,
    filter: path => {
      if (!distributable(join(destination, relative(directory, path)))) return false;
      if (!inside(directory, realpathSync(path))) throw new Error("App asset escapes its declared directory: " + path);
      return basename(path) !== "runtime-dist";
    } });
  // Non-JavaScript servers, native platform binaries, locks and dynamic assets are explicit.
  // This is distribution metadata only; Core does not interpret backend languages or file globs.
  if (manifest.files !== undefined && (!Array.isArray(manifest.files) || manifest.files.some(entry => typeof entry !== "string"))) throw new Error("App files must be an array of package-relative paths");
  for (const entry of manifest.files ?? []) {
    const path = localPath(entry);
    const destination = relative(source, resolve(source, entry));
    if (!destination || isPrivatePackagePath(destination.replaceAll("\\", "/"))) throw new Error("Invalid distributed App file: " + entry);
    cpSync(path, join(output, destination), { recursive: true, dereference: true, filter: candidate => {
      if (!distributable(join(destination, relative(path, candidate)))) return false;
      const physical = realpathSync(candidate);
      if (!inside(source, physical)) throw new Error("Distributed App file escapes package: " + candidate);
      return !/\.py[co]$/.test(candidate);
    } });
  }
  writeFileSync(join(output, manifestFile), JSON.stringify(manifest, null, 2) + "\n");
  prepareDisplayCatalog(output, manifest);
  if (entries.size || Object.keys(packageJson).length) writeFileSync(join(output, "package.json"), JSON.stringify({ ...runtime.metadata,
    ...(entries.size ? { type: "module" } : {}) }, null, 2) + "\n");
  if (runtime.lock) writeFileSync(join(output, "package-lock.json"), JSON.stringify(runtime.lock, null, 2) + "\n");
  runtime.writeNotices();
  for (const server of [...Object.values(manifest.mcp?.servers ?? {}).filter(item => item.transport === "stdio"),
    ...Object.values(manifest.serverApis ?? {}).filter(item => item.process).map(item => item.process)]) {
    const required = [server.entry, server.command?.startsWith(".") ? server.command : undefined, ...Object.values(server.environment?.dependencies?.lockFiles ?? {}),
      ...(["node", "node.exe", "python", "python3", "python.exe"].includes(server.command) ? (server.args ?? []).filter(arg => arg.startsWith(".") && !arg.startsWith("..")) : [])].filter(Boolean);
    for (const entry of required) if (!entry.includes("{platform}") && !entry.includes("{arch}") && !entry.includes("{exe}") && !existsSync(resolve(output, entry))) throw new Error("App backend resource is missing from output; include it in files: " + entry);
  }
  if (installLocal) runtime.copyDependencies();
  if (delivery) {
    const { coverage } = await delivery.inspect(output);
    if (coverage.missing.length) {
      await runtime.seedArchives(coverage);
      await delivery.complete(output, coverage);
      await delivery.inspect(output, true);
    }
  }
  } finally { rmSync(uiStage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, output, ...flags] = process.argv.slice(2);
  const targets = flags.filter(flag => flag.startsWith("--target="));
  if (!source || !output || targets.length > 1 || flags.some(flag => !["--with-dependencies", "--skip-ui-build", ...targets].includes(flag)))
    throw new Error("Usage: node scripts/package-app.mjs <source> <new-output> [--with-dependencies [--target=linux-x64]] [--skip-ui-build]");
  console.log(await packageApp(source, output, { withDependencies: flags.includes("--with-dependencies"),
    target: targets[0]?.slice("--target=".length), skipUiBuild: flags.includes("--skip-ui-build") }));
}
