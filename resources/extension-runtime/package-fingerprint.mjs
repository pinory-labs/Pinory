import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { packageInstallDirectory } from "./dependency-layout.mjs";

const ignoredEntries = new Set(["node_modules", ".git", ".pi", "__pycache__"]);

/** Ordinary source edits do not change an npm installation; local dependencies do. */
export async function hashNodeDependencyInputs(root, lockFile) {
  return (await readNodeDependencyInputs(root, lockFile)).fingerprint;
}

/** The consumer can use the same lock bytes that contributed to the fingerprint. */
export async function readNodeDependencyInputs(root, lockFile) {
  const physicalRoot = realpathSync(root);
  const entryPath = entry => {
    if (isAbsolute(entry)) throw new Error("Expected a relative package path: " + entry);
    const path = realpathSync(resolve(root, entry));
    const rel = relative(physicalRoot, path);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
      throw new Error("Path escapes extension package: " + entry);
    return path;
  };
  const manifestBytes = readFileSync(entryPath("package.json"));
  const lockBytes = readFileSync(entryPath(lockFile));
  const manifest = JSON.parse(manifestBytes), lock = JSON.parse(lockBytes);
  const digest = createHash("sha256").update(JSON.stringify({
    manifest: manifestBytes.toString("utf8"), lock: lockBytes.toString("utf8"),
    npmrc: existsSync(join(root, ".npmrc")) ? readFileSync(entryPath(".npmrc"), "utf8") : null
  }));
  const localPaths = new Set();
  const addFile = value => { if (typeof value === "string" && value.startsWith("file:")) localPaths.add(value.slice(5)); };
  for (const field of ["dependencies", "optionalDependencies", "devDependencies"])
    for (const value of Object.values(manifest[field] ?? {})) addFile(value);
  for (const [path, value] of Object.entries(lock.packages ?? {})) {
    if (path && !path.split("/").includes("node_modules")) localPaths.add(path);
    if (value.link && typeof value.resolved === "string") localPaths.add(value.resolved);
    else addFile(value.resolved);
  }
  const visitDependencies = dependencies => {
    for (const value of Object.values(dependencies ?? {})) {
      addFile(value.version); addFile(value.resolved);
      visitDependencies(value.dependencies);
    }
  };
  visitDependencies(lock.dependencies);
  for (const entry of [...localPaths].sort()) {
    if (entry.replaceAll("\\", "/").split("/").includes(packageInstallDirectory)) throw new Error("Dependency references reserved installation data");
    const path = entryPath(entry);
    const hash = statSync(path).isDirectory() ? await hashExtensionPackage(path)
      : createHash("sha256").update(readFileSync(path)).digest("hex");
    digest.update(JSON.stringify([entry.split(sep).join("/"), hash]));
  }
  return { fingerprint: digest.digest("hex"), lockBytes };
}

/** Hash portable package paths and bytes before a Linux Worker reads them through WSL. */
export async function hashExtensionPackage(root) {
  const absoluteRoot = resolve(root);
  const physicalRoot = realpathSync(absoluteRoot);
  const digest = createHash("sha256");
  const visit = async (directory, ancestors) => {
    const physical = realpathSync(directory);
    if (ancestors.has(physical)) throw new Error("Cyclic directory link in extension package: " + directory);
    const branch = new Set([...ancestors, physical]);
    for (const name of readdirSync(directory).sort()) {
      if (ignoredEntries.has(name) || directory === absoluteRoot && name === packageInstallDirectory) continue;
      const entry = join(directory, name);
      const rel = relative(absoluteRoot, entry);
      // Offline tarball identities and integrity already participate via the lock.
      if (rel === join("vendor", "npm")) continue;
      const real = realpathSync(entry);
      const realRel = relative(physicalRoot, real);
      if (realRel === ".." || realRel.startsWith(".." + sep) || isAbsolute(realRel))
        throw new Error("Path escapes extension package: " + rel);
      const stat = statSync(entry);
      if (stat.isDirectory()) {
        await visit(entry, branch);
        continue;
      }
      if (!stat.isFile()) throw new Error("Unsupported extension package entry: " + rel);
      const portableRel = rel.split(sep).join("/");
      const pathBytes = Buffer.from(portableRel, "utf8");
      const header = Buffer.allocUnsafe(16);
      header.writeBigUInt64BE(BigInt(pathBytes.length), 0);
      header.writeBigUInt64BE(BigInt(stat.size), 8);
      digest.update(header).update(pathBytes);
      for await (const chunk of createReadStream(entry)) digest.update(chunk);
    }
  };
  await visit(absoluteRoot, new Set());
  return digest.digest("hex");
}
