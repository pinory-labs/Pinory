import { copyFile, cp, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const source = import.meta.dirname;
const args = process.argv.slice(2);
const native = args.includes("--native");
const outputArgument = args.find(argument => argument !== "--native");
if (args.some(argument => argument !== "--native" && argument !== outputArgument))
  throw new Error("Usage: node stage.mjs [output-directory] [--native]");
const output = resolve(source, outputArgument ?? "dist");
const relation = relative(source, output);
if (!relation || relation === ".." || relation.startsWith(".." + sep) || isAbsolute(relation))
  throw new Error("Stage the package into a separate directory.");
if (native) {
  const binaries = await readdir(join(source, "bin")).catch(() => []);
  if (!binaries.some(name => /^backend-[\w-]+(?:\.exe)?$/.test(name)))
    throw new Error("Build at least one target binary in bin/ before staging the native package.");
}

await mkdir(output, { recursive: true });
const outputStat = await lstat(output);
if (!outputStat.isDirectory() || outputStat.isSymbolicLink()) throw new Error("Staging output must be a regular directory.");
const existing = await readdir(output);
if (existing.length) throw new Error("Staging output must be empty; choose a new directory.");
const manifest = JSON.parse(await readFile(join(source, "app.json"), "utf8"));
if (native) manifest.serverApis.business.process = { entry: "./bin/backend-{platform}-{arch}{exe}" };
await writeFile(join(output, "app.json"), JSON.stringify(manifest, null, 2) + "\n");
for (const name of ["ui.html", "client.mjs", ...(native ? [] : ["backend.py"]), "icon.svg"])
  await copyFile(join(source, name), join(output, name));
await cp(join(source, "pinory-locales"), join(output, "pinory-locales"), { recursive: true });
if (native) await cp(join(source, "bin"), join(output, "bin"), { recursive: true });
console.log(`Staged package: ${output}`);
