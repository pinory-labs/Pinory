// Run in a disposable Linux container with --network none, the SDK and the
// packaged Files App mounted read-only, and an empty writable /tmp.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareExtensionEnvironment, executeProcess } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
const packageRoot = resolve(process.argv[2]), root = await mkdtemp("/tmp/pinory-offline-");
const calls = [];
const options = { packageRoot, isolated: true, dependencyRoot: join(root, "deps"), command: "node",
  environment: { language: "node", executable: process.execPath, dependencies: { lockFiles: { default: "package-lock.json" } } },
  layout: resolveRuntimeLayout(root), env: { HOME: root, PATH: process.env.PATH },
  async run(exe, args, settings) {
    if (args.includes("ci")) { assert.ok(args.includes("--offline")); calls.push("ci"); }
    return executeProcess(exe, args, settings);
  } };
await assert.rejects(prepareExtensionEnvironment(options), e => e.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" && e.networkRequired === false);
const started = performance.now();
const ready = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
const elapsed = performance.now() - started;
// Same relative SDK location that the supervisor supplies when mounting a worker.
const sdk = resolve(ready.packageRoot, "../../extension-runtime");
await mkdir(dirname(sdk), { recursive: true });
await symlink(resolve(packageRoot, "../../extension-runtime"), sdk);
const manifest = JSON.parse(await readFile(join(packageRoot, "app.json"), "utf8"));
for (const { entry, handler } of Object.values(manifest.serverApis)) {
  const module = await import(pathToFileURL(join(ready.packageRoot, entry)));
  assert.equal(typeof module[handler], "function");
}
const next = await prepareExtensionEnvironment(options);
assert.equal(next.packageRoot, ready.packageRoot);
assert.deepEqual(calls, ["ci"]);
console.log(`${manifest.id}: offline cold preparation ${Math.round(elapsed)} ms; handler loaded, warm installation count 0`);
