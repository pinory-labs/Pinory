import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { build as buildUi, resolveConfig } from "vite";
import { ensureRuntimeLayout, resolveRuntimeLayout } from "../resources/extension-runtime/runtime-environment.mjs";
import { extensionPackageLockIssues } from "./check-bundled-extension-locks.mjs";
import { prepareDisplayCatalog } from "../app/core/extension-display-catalog.ts";

const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));

const inside = (parent, path) => {
  const rel = relative(parent, path);
  return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

/** Build a movable App, without teaching Core where its source dependencies live. */
export async function packageApp(sourceDirectory, outputDirectory, { withDependencies = false, skipUiBuild = false } = {}) {
  const source = realpathSync(resolve(sourceDirectory));
  const output = resolve(outputDirectory);
  // Resolve the nearest existing ancestor as well, so symlinked output parents cannot overlap source.
  let ancestor = output;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const physicalOutput = resolve(realpathSync(ancestor), relative(ancestor, output));
  if (inside(source, physicalOutput) || inside(physicalOutput, source)) throw new Error("App source and output must not overlap");
  if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory() || readdirSync(output).length)) throw new Error("App output must be a new or empty directory");
  const manifest = JSON.parse(readFileSync(join(source, "app.json"), "utf8"));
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
  const configFile = join(source, "ui/vite.config.ts");
  if (!skipUiBuild && existsSync(configFile)) {
    const nodeEnv = process.env.NODE_ENV;
    try {
      const resolved = await resolveConfig({ configFile }, "build");
      uiOutput = { source: resolve(resolved.root, resolved.build.outDir), built: uiStage };
      await buildUi({ configFile, build: { outDir: uiStage, emptyOutDir: true } });
    }
    finally {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
    }
  }
  mkdirSync(output, { recursive: true });
  if (existsSync(join(source, "pinory-locales"))) cpSync(join(source, "pinory-locales"), join(output, "pinory-locales"), { recursive: true });

  const entries = new Map();
  const rewriteRuntime = entry => {
    if (!/\.(?:[cm]?[jt]s)$/.test(entry)) throw new Error("JavaScript host entries require a JS/TS module; other backends use serverApis.process or MCP stdio command");
    const path = localPath(entry);
    if (!entries.has(path)) entries.set(path, `entry-${entries.size}`);
    return `./runtime-dist/${entries.get(path)}.mjs`;
  };
  manifest.runtimeEntries = (manifest.runtimeEntries ?? []).map(rewriteRuntime);
  for (const item of [...Object.values(manifest.serverApis ?? {}), ...Object.values(manifest.projectServices ?? {})]) if (!item.process && !item.api) item.entry = rewriteRuntime(item.entry);
  for (const server of Object.values(manifest.mcp?.servers ?? {})) if (server.entry) server.entry = rewriteRuntime(server.entry);
  if (manifest.configPanel?.rpcEntry) manifest.configPanel.rpcEntry = rewriteRuntime(manifest.configPanel.rpcEntry);
  if (entries.size) {
    const result = await bundle({
      entryPoints: Object.fromEntries([...entries].map(([path, name]) => [name, path])),
      outdir: join(output, "runtime-dist"), outExtension: { ".js": ".mjs" },
      bundle: true, splitting: true, format: "esm", platform: "node", target: "node22",
      packages: "external", metafile: true,
    });
    const undeclared = new Set();
    for (const file of Object.values(result.metafile.outputs)) for (const dependency of file.imports) {
      if (!dependency.external || builtins.has(dependency.path) || dependency.path.startsWith(".")) continue;
      const name = dependency.path.startsWith("@") ? dependency.path.split("/").slice(0, 2).join("/") : dependency.path.split("/")[0];
      if (![packageJson.dependencies, packageJson.optionalDependencies, packageJson.peerDependencies].some(group => Object.hasOwn(group ?? {}, name))) undeclared.add(name);
    }
    if (undeclared.size) throw new Error("Declare App runtime dependencies in package.json: " + [...undeclared].join(", "));
  }
  // Copy each declared HTML asset directory, preserving local scripts, styles and media.
  const assetRoots = new Map();
  for (const item of [...(manifest.apps ?? []).flatMap(app => app.preview ? [app, app.preview] : [app]), ...(manifest.uiPanels ?? []), ...(manifest.configPanel ? [manifest.configPanel] : [])]) {
    const path = localPath(item.entry);
    const directory = dirname(path);
    assetRoots.set(directory, relative(source, dirname(resolve(source, item.entry))));
  }
  for (const entry of manifest.skills ?? []) assetRoots.set(localPath(entry), relative(source, resolve(source, entry)));
  for (const [directory, destination] of assetRoots) cpSync(directory, join(output, destination), { recursive: true, dereference: true,
    filter: path => {
      if (!inside(directory, realpathSync(path))) throw new Error("App asset escapes its declared directory: " + path);
      return !["node_modules", ".git", ".pi", "runtime-dist"].includes(basename(path));
    } });
  // Non-JavaScript servers, native platform binaries, locks and dynamic assets are explicit.
  // This is distribution metadata only; Core does not interpret backend languages or file globs.
  if (manifest.files !== undefined && (!Array.isArray(manifest.files) || manifest.files.some(entry => typeof entry !== "string"))) throw new Error("App files must be an array of package-relative paths");
  for (const entry of manifest.files ?? []) {
    const path = localPath(entry);
    const destination = relative(source, resolve(source, entry));
    if (!destination || destination.split(sep).some(part => [".git", ".pi", "node_modules"].includes(part))) throw new Error("Invalid distributed App file: " + entry);
    cpSync(path, join(output, destination), { recursive: true, dereference: true, filter: candidate => {
      const physical = realpathSync(candidate);
      if (!inside(source, physical)) throw new Error("Distributed App file escapes package: " + candidate);
      return ![".git", ".pi", "__pycache__"].includes(basename(candidate)) && !/\.py[co]$/.test(candidate);
    } });
  }
  for (const server of [...Object.values(manifest.mcp?.servers ?? {}).filter(item => item.transport === "stdio"),
    ...Object.values(manifest.serverApis ?? {}).filter(item => item.process).map(item => item.process)]) {
    const required = [server.entry, server.command?.startsWith(".") ? server.command : undefined, ...Object.values(server.environment?.dependencies?.lockFiles ?? {}),
      ...(["node", "node.exe", "python", "python3", "python.exe"].includes(server.command) ? (server.args ?? []).filter(arg => arg.startsWith(".") && !arg.startsWith("..")) : [])].filter(Boolean);
    for (const entry of required) if (!entry.includes("{platform}") && !entry.includes("{arch}") && !entry.includes("{exe}") && !existsSync(resolve(output, entry))) throw new Error("App backend resource is missing from output; include it in files: " + entry);
  }
  writeFileSync(join(output, "app.json"), JSON.stringify(manifest, null, 2) + "\n");
  prepareDisplayCatalog(output, manifest);
  if (entries.size || Object.keys(packageJson).length) writeFileSync(join(output, "package.json"), JSON.stringify({ ...packageJson,
    ...(entries.size ? { type: "module" } : {}) }, null, 2) + "\n");
  if (existsSync(join(source, "package-lock.json"))) copyFileSync(join(source, "package-lock.json"), join(output, "package-lock.json"));
  if (withDependencies) copyDependencies(source, output, packageJson);
  return output;
  } finally { rmSync(uiStage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

function findPackage(owner, name) {
  const require = createRequire(join(owner, "package.json"));
  // Package lookup must also work for import-only exports, without evaluating code.
  for (const modules of require.resolve.paths(name) ?? []) {
    const candidate = join(modules, name, "package.json");
    if (existsSync(candidate)) {
      const directory = realpathSync(dirname(candidate));
      return { directory, manifest: JSON.parse(readFileSync(candidate, "utf8")) };
    }
  }
  let file;
  try { file = require.resolve(name + "/package.json"); }
  catch { file = require.resolve(name); }
  let directory = dirname(realpathSync(file));
  for (;;) {
    const candidate = join(directory, "package.json");
    if (existsSync(candidate)) {
      const manifest = JSON.parse(readFileSync(candidate, "utf8"));
      if (manifest.name === name) return { directory, manifest };
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error("Cannot resolve dependency " + name);
    directory = parent;
  }
}

function copyDependencies(source, output, manifest) {
  const rootPackages = new Map();
  const copied = new Set();
  function visit(ownerSource, ownerOutput, metadata, ancestors = new Map()) {
    const names = new Set([...Object.keys(metadata.dependencies ?? {}), ...Object.keys(metadata.optionalDependencies ?? {}), ...Object.keys(metadata.peerDependencies ?? {})]);
    const children = [];
    const visible = new Map(ancestors);
    for (const name of names) {
      let dependency;
      try { dependency = findPackage(ownerSource, name); }
      catch (error) {
        if (Object.hasOwn(metadata.optionalDependencies ?? {}, name) || metadata.peerDependenciesMeta?.[name]?.optional) continue;
        throw error;
      }
      const { directory } = dependency;
      if (ancestors.get(name)?.source === directory) continue;
      const hoisted = rootPackages.get(name);
      if (!ancestors.has(name) && hoisted?.source === directory) continue;
      const destination = !hoisted ? join(output, "node_modules", name) : join(ownerOutput, "node_modules", name);
      const placement = { source: directory, destination };
      if (!hoisted) rootPackages.set(name, placement);
      // Plan all siblings before descending so nearest-version shadowing is preserved.
      if (destination.startsWith(join(ownerOutput, "node_modules") + sep)) visible.set(name, placement);
      children.push({ ...dependency, destination });
    }
    for (const { directory, manifest: child, destination } of children) {
      if (copied.has(destination)) continue;
      cpSync(directory, destination, { recursive: true, dereference: true,
        filter: path => !["node_modules", ".git"].includes(basename(path)) });
      copied.add(destination);
      visit(directory, destination, child, visible);
    }
  }
  visit(source, output, manifest);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, output, ...flags] = process.argv.slice(2);
  if (!source || !output || flags.some(flag => !["--with-dependencies", "--skip-ui-build"].includes(flag))) throw new Error("Usage: node scripts/package-app.mjs <source> <new-output> [--with-dependencies] [--skip-ui-build]");
  console.log(await packageApp(source, output, { withDependencies: flags.includes("--with-dependencies"), skipUiBuild: flags.includes("--skip-ui-build") }));
}
