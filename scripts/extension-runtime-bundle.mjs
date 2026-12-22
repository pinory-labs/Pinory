import { build } from "esbuild";
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxPythonRequirements, registryNodeInputs, wheelForTarget } from "../resources/extension-runtime/linux-release.ts";
import { reuseNpmArchives } from "./npm-archive-cache.mjs";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const groups = ["dependencies", "optionalDependencies", "peerDependencies"];
const packageName = path => path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/");

/** Resolve npm's nested and hoisted edges without selecting the build machine's OS. */
function closure(packages, roots) {
  const seen = new Set();
  function visit(parent, name, optional) {
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw new Error(`Invalid dependency name: ${name}`);
    let scope = parent;
    for (;;) {
      const key = (scope ? `${scope}/` : "") + `node_modules/${name}`;
      if (Object.hasOwn(packages, key)) {
        if (seen.has(key)) return;
        seen.add(key);
        const record = packages[key];
        for (const group of groups) for (const child of Object.keys(record[group] ?? {}))
          visit(key, child, group === "optionalDependencies" || record.peerDependenciesMeta?.[child]?.optional);
        return;
      }
      if (!scope) break;
      scope = scope.slice(0, Math.max(0, scope.lastIndexOf("/node_modules/")));
    }
    if (!optional) throw new Error(`Missing runtime lock entry: ${name}`);
  }
  const root = packages[""];
  for (const name of roots) visit("", name, Object.hasOwn(root.optionalDependencies ?? {}, name) ||
    !Object.hasOwn(root.dependencies ?? {}, name) && root.peerDependenciesMeta?.[name]?.optional === true);
  return seen;
}

// A runtime which can look up modules or sibling resources cannot be relocated
// based solely on esbuild's static imports. Keep the author's lock in that case.
const lateBinding = /\b(?:__dirname|__filename|createRequire|require|eval|Function|process\.dlopen)\b|\bimport\s*(?:\.\s*meta|\(\s*[^'"\s])/;
const ordinaryLicense = /^(MIT|ISC|BSD-[23]-Clause|Apache-2\.0|0BSD)$/;
const pluginRoot = resolve(import.meta.dirname, "../resources/extensions");
const builtinSchemas = ["typebox", "zod/v4"];

export class ExtensionRuntimeBundle {
  constructor(source, output, manifest, metadata) {
    this.source = source;
    this.output = output;
    this.services = [...Object.values(manifest.serverApis ?? {}), ...Object.values(manifest.mcp?.servers ?? {}),
      ...Object.values(manifest.projectServices ?? {})];
    this.notices = [];
    const file = join(source, "package-lock.json");
    this.lock = existsSync(file) ? read(file) : undefined;
    this.canEmbed = this.lock?.lockfileVersion === 3 && !manifest.files?.length &&
      !this.services.some(item => item.process || item.command || item.environment) && !existsSync(join(source, "pinory.runtime.json"));
    // Runtime entry points are built before distribution. Never install the build toolchain.
    this.metadata = { ...metadata };
    delete this.metadata.devDependencies;
    if ([2,3].includes(this.lock?.lockfileVersion) && this.lock.packages?.[""]) {
      const roots = groups.flatMap(group => Object.keys(metadata[group] ?? {}));
      const explicitLock = existsSync(join(source, "pinory.runtime.json")) || this.services.some(item => Object.values((item.process ?? item).environment?.dependencies?.lockFiles ?? {})
        .some(path => path === "package-lock.json" || path === "./package-lock.json"));
      if (!roots.length && !explicitLock) this.lock = undefined;
      else {
        const packages = this.lock.packages;
        const kept = closure(packages, roots);
        delete packages[""].devDependencies;
        // npm v2 duplicates the tree under dependencies; publish only the canonical packages graph.
        if (this.lock.lockfileVersion === 2) {
          delete this.lock.dependencies;
          this.lock.lockfileVersion = 3;
        }
        this.lock.packages = { "": packages[""], ...Object.fromEntries([...kept].map(key => [key, packages[key]])) };
      }
    }
  }

  // Only seed locked candidates. DeliveryTarget verifies the final bytes, including cache hits.
  async seedArchives({ target, locks }) {
    const [platform, arch] = target.split("-");
    const seed = name => {
      const origin = join(this.source, name);
      if (!existsSync(origin)) return;
      const stat = lstatSync(origin);
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024 || realpathSync(origin) !== origin)
        throw new Error(`Invalid dependency archive: ${name}`);
      const dest = join(this.output, name);
      if (existsSync(dest)) return;
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(origin, dest, constants.COPYFILE_EXCL);
    };
    for (const { language, lock, version } of locks) {
      const file = join(this.output, lock);
      if (language === "node") {
        const assets = registryNodeInputs(this.metadata, read(file), arch, platform);
        if (!assets.size) continue;
        const directory = join(this.output, "vendor", "npm");
        mkdirSync(directory, { recursive: true });
        for (const asset of assets.values()) seed(asset.path);
        await reuseNpmArchives(assets.values(), directory);
      } else {
        const prefix = `vendor/${target}`;
        const folder = join(this.source, prefix);
        if (!existsSync(folder)) continue;
        if (realpathSync(folder) !== folder) throw new Error(`Linked wheel directory: ${prefix}`);
        const wheels = readdirSync(folder).filter(name => /^[\w.+!-]+\.whl$/.test(name) && wheelForTarget(name, platform, arch, version));
        for (const req of linuxPythonRequirements(readFileSync(file, "utf8"))) {
          for (const wheel of wheels) if (wheel.toLowerCase().startsWith(`${req.name}-${req.version}-`)) seed(`${prefix}/${wheel}`);
        }
      }
    }
  }

  // Materialize npm's actual placements for local execution only, never for delivery. Never
  // search an ancestor of the package for a dependency missing from this tree.
  copyDependencies() {
    const roots = groups.flatMap(group => Object.keys(this.metadata[group] ?? {}));
    if (!roots.length) return;
    const packages = this.lock?.packages;
    if (!packages?.[""]) throw new Error("A local installation needs a runtime package-lock.json");
    const optional = new Set([...Object.keys(this.metadata.optionalDependencies ?? {}),
      ...Object.keys(this.metadata.peerDependenciesMeta ?? {}).filter(name=>this.metadata.peerDependenciesMeta[name]?.optional)]);
    const entries = closure(packages, roots);
    for (const name of roots) if (!entries.has(`node_modules/${name}`) && !optional.has(name))
      throw new Error(`Missing runtime lock entry: ${name}`);
    for (const key of entries) {
      const directory = join(this.source, key);
      const record = packages[key];
      if (!existsSync(join(directory, "package.json"))) {
        if (record.optional || optional.has(key.slice("node_modules/".length))) continue;
        throw new Error(`Install dependencies in the extension before local execution: ${key}`);
      }
      if (record.link || realpathSync(directory) !== directory || read(join(directory, "package.json")).version !== record.version)
        throw new Error(`Installed dependency differs from package-lock.json: ${key}`);
      cpSync(directory, join(this.output, key), { recursive: true, dereference: true, filter: path => {
        if (["node_modules", ".git"].includes(basename(path))) return false;
        if (realpathSync(path) !== path) throw new Error(`Linked dependency asset: ${path}`);
        return true;
      } });
    }
  }

  portable(path) {
    const relativePath = relative(this.source, realpathSync(resolve(this.source, path)));
    if (isAbsolute(relativePath) || relativePath.startsWith(".." + sep) || resolve(this.source, relativePath) !== resolve(this.source, path)) return false;
    return !lateBinding.test(readFileSync(resolve(this.source, path), "utf8"));
  }

  async plan(options, inputs, imports) {
    const packages = this.lock?.packages;
    if (!packages || !this.canEmbed || !imports.size ||
        !Object.keys(inputs).every(path => this.portable(path))) return;
    const dependencies = this.metadata.dependencies ?? {};
    const candidates = new Set([...imports].filter(name => Object.hasOwn(dependencies, name) &&
      !Object.hasOwn(this.metadata.optionalDependencies ?? {}, name) && !Object.hasOwn(this.metadata.peerDependencies ?? {}, name)));
    const notices = new Map();
    for (const name of candidates) {
      const graph = closure(packages, [name]);
      if (!graph.size) { candidates.delete(name); continue; }
      for (const key of graph) {
        const record = packages[key];
        const path = join(this.source, key);
        if (record.link || record.hasInstallScript || record.os || record.cpu || record.libc ||
            record.optionalDependencies || record.peerDependencies || !existsSync(join(path, "package.json"))) {
          candidates.delete(name); break;
        }
        if (realpathSync(path) !== path) { candidates.delete(name); break; }
        const installed = read(join(path, "package.json"));
        const files = readdirSync(path);
        const licenses = files.filter(file => /^(?:licen[cs]e|notice|copying)(?:\.(?:md|txt))?$/i.test(file));
        if (installed.version !== record.version || installed.name !== packageName(key.split("node_modules/").at(-1)) ||
            installed.bin || installed.os || installed.cpu || installed.libc || installed.type !== "module" ||
            ["preinstall","install","postinstall"].some(name => installed.scripts?.[name]) || !ordinaryLicense.test(installed.license) ||
            !licenses.length || files.some(file => file.endsWith(".node") || file === "binding.gyp")) {
          candidates.delete(name); break;
        }
        if (!licenses.every(file => realpathSync(join(path,file)) === join(path,file))) { candidates.delete(name); break; }
        notices.set(key, licenses.map(file => readFileSync(join(path, file), "utf8")).join("\n"));
      }
    }
    const names = groups.flatMap(group => Object.keys(this.metadata[group] ?? {}));
    // If a retained dependency uses the same package, preserve its identity.
    let kept;
    do {
      kept = closure(packages, names.filter(name => !candidates.has(name)));
      const before = candidates.size;
      for (const name of candidates) if ([...closure(packages, [name])].some(key => kept.has(key))) candidates.delete(name);
      if (before === candidates.size) break;
    } while (candidates.size);
    if (!candidates.size) return;
    const embedded = closure(packages, candidates);
    const result = await build({ ...options, external: names.filter(name => !candidates.has(name)), logLevel: "silent" })
      .catch(() => undefined);
    if (!result || result.warnings.length) return;
    if (Object.values(result.metafile.outputs).some(file => file.imports.some(item =>
      item.external && !isBuiltin(item.path) && !item.path.startsWith(".") && !names.some(name => !candidates.has(name) && name === packageName(item.path))))) return;
    for (const [path, source] of Object.entries(result.metafile.inputs)) {
      if (Object.hasOwn(inputs, path)) continue;
      const key = path.replaceAll("\\", "/");
      const owner = key.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
      if (!owner || !embedded.has(owner) || !this.portable(path) ||
          source.imports.some(item => item.external || item.kind === "require-call" || item.kind === "dynamic-import")) return;
    }
    const next = structuredClone(this.metadata);
    const root = structuredClone(packages[""]);
    for (const target of [next, root]) {
      delete target.devDependencies;
      for (const name of candidates) delete target.dependencies[name];
      if (!Object.keys(target.dependencies).length) delete target.dependencies;
    }
    this.metadata = next;
    this.lock = kept.size || names.some(name => !candidates.has(name)) ? {
      ...this.lock, packages: { "": root, ...Object.fromEntries([...kept].map(key => [key, packages[key]])) },
    } : undefined;
    for (const key of [...embedded].sort())
      this.notices.push(`${key} ${packages[key].version}\n${notices.get(key)}`);
    return result;
  }

  async emit(entries) {
    // Only built-in Pi plugins share the repository's pinned schema builders.
    // Standalone exports must contain the used code, never a host lookup.
    const schemas = dirname(this.source) === pluginRoot
      ? builtinSchemas.filter(id => !groups.some(group => Object.hasOwn(this.metadata[group] ?? {}, packageName(id))))
      : [];
    const alias = Object.fromEntries(schemas.map(id => [id, fileURLToPath(import.meta.resolve(id))]));
    const options = {
      absWorkingDir: this.source, entryPoints: Object.fromEntries([...entries].map(([path, name]) => [name, path])),
      outdir: join(this.output, "runtime-dist"), outExtension: { ".js": ".mjs" },
      bundle: true, splitting: true, format: "esm", platform: "node", target: "node22", metafile: true, write: false,
      alias,
    };
    const original = await build({ ...options, packages: "external" });
    const imports = new Set();
    for (const file of Object.values(original.metafile.outputs)) for (const item of file.imports) {
      if (!item.external || isBuiltin(item.path) || item.path.startsWith(".")) continue;
      const name = packageName(item.path);
      if (!groups.some(group => Object.hasOwn(this.metadata[group] ?? {}, name)))
        throw new Error(`Declare extension runtime dependencies in package.json: ${name}`);
      imports.add(name);
    }
    const result = await this.plan(options, original.metafile.inputs, imports) ?? original;
    for (const [id, entry] of Object.entries(alias)) {
      if (!Object.keys(result.metafile.inputs).some(path => resolve(this.source, path) === entry)) continue;
      const name = packageName(id);
      let root = dirname(entry);
      while (!existsSync(join(root, "package.json")) || read(join(root, "package.json")).name !== name) {
        if (dirname(root) === root) throw new Error(`Missing package metadata: ${name}`);
        root = dirname(root);
      }
      const license = readdirSync(root).find(file => /^license(?:\.(txt|md))?$/i.test(file));
      if (!license) throw new Error(`Missing license: ${name}`);
      this.notices.push(`${name} ${read(join(root,"package.json")).version}\n${readFileSync(join(root, license),"utf8")}`);
    }
    for (const file of result.outputFiles) writeFileSync(file.path, file.contents);
  }

  writeNotices() {
    const file = "THIRD-PARTY-NOTICES.txt";
    const original = join(this.source, file);
    if (existsSync(original)) {
      if (realpathSync(original) !== original) throw new Error(`Linked extension notice: ${file}`);
      this.notices.unshift(readFileSync(original, "utf8"));
    }
    if (this.notices.length) writeFileSync(join(this.output, file), this.notices.join("\n\n"));
  }
}
