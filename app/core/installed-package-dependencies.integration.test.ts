import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { resolveRuntimeLayout, resolveRuntimeInstallation } from "../../resources/extension-runtime/runtime-environment.mjs";
import { prepareExtensionEnvironment } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packageInstallDirectory } from "../../resources/extension-runtime/dependency-layout.mjs";

const testHome = mkdtempSync(join(tmpdir(), "pinory-install-test-home-"));
process.env.PINORY_HOME = testHome;
const { extensionDependencyPath } = await import("./security/sandbox/extension-data-storage.ts");
const { importManagedResource, setExtensionLifecycleCoordinator } = await import("./extension-lifecycle-coordinator.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { flushSecurityAuditLogs } = await import("./security/audit.ts");
const { closeControlPlane } = await import("./control-plane/index.ts");
const { projectRoot, runtimeDir } = await import("./paths.ts");
after(async () => { await flushSecurityAuditLogs(); closeControlPlane(); rmSync(testHome, { recursive: true, force: true, maxRetries: 8 }); });

for (const language of ["node", "python"] as const) test(`native installs keep the locked ${language} artifact private to each project`, async t => {
  const runtime = resolveRuntimeInstallation(runtimeDir, language, process.platform, process.arch);
  if (!runtime) return t.skip(`No managed ${language} for this test platform`);
  const root = mkdtempSync(join(tmpdir(), "pinory-install-owner-"));
  t.after(async () => { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true, maxRetries: 8 }); });
  const projectDir = join(root, "project"), sourcePath = join(root, "source"), id = "dependency-fixture";
  for (const dir of [sourcePath, projectDir]) mkdirSync(dir);
  writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const kind = language === "node" ? "app" : "skill";
  const options = { projectDir, sourcePath, kind, scope: kind === "app" ? "global" : "project", overwrite: true, offline: true } as const;
  const lock = language === "node" ? "package-lock.json" : "requirements.txt";
  const script = language === "node" ? "demo.mjs" : "demo.py";
  const environment = { language, dependencies: { lockFiles: { default: lock } } };
  if (kind === "app") {
    writeFileSync(join(sourcePath, "ui.html"), "<html></html>");
    writeFileSync(join(sourcePath, "app.json"), JSON.stringify({ id, name: "Dependency fixture",
      apps: [{ id: "main", label: "Main", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }],
      mcp: { servers: { main: { transport: "stdio", command: "node", args: [script], environment, protocolVersion: "2026-07-28" } } } }));
  } else {
    writeFileSync(join(sourcePath, "SKILL.md"), `---\nname: ${id}\n---\nFixture\n`);
    writeFileSync(join(sourcePath, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: { [script]: environment } }));
  }
  writeFileSync(join(sourcePath, script), language === "node" ? "import ms from 'ms'; console.log(ms('1s'))" : "from example import value\nprint(value)");
  const forged = join(sourcePath, packageInstallDirectory);
  mkdirSync(forged); writeFileSync(join(forged, "forged"), "not trusted");
  let corrupt: () => void;
  if (language === "node") {
    const base = join(root, "npm-fixture");
    mkdirSync(base);
    writeFileSync(join(base, "package.json"), JSON.stringify({ name: "ms", version: "1.0.0", main: "index.cjs" }));
    writeFileSync(join(base, "index.cjs"), "module.exports = () => 1000");
    const npm = join(dirname(runtime.executable), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
    const pack = spawnSync(runtime.executable, [npm, "pack", "--offline", "--ignore-scripts", "--cache", join(root, "npm-cache")], { cwd: base, encoding: "utf8" });
    assert.equal(pack.status, 0, pack.stderr);
    const bytes = readFileSync(join(base, "ms-1.0.0.tgz")), hash = createHash("sha512").update(bytes).digest();
    const item = { version: "1.0.0", integrity: "sha512-" + hash.toString("base64"), resolved: "https://registry.invalid/ms.tgz" };
    const digest = hash.toString("hex");
    const asset = join("vendor", "npm", digest + ".tgz");
    const pkg = { name: id, version: "1.0.0", dependencies: { ms: item.version } };
    writeFileSync(join(sourcePath, "package.json"), JSON.stringify(pkg));
    writeFileSync(join(sourcePath, lock), JSON.stringify({ lockfileVersion: 3, packages: { "": pkg, "node_modules/ms": item } }));
    mkdirSync(dirname(join(sourcePath, asset)), { recursive: true });
    writeFileSync(join(sourcePath, asset), bytes);
    corrupt = () => writeFileSync(join(sourcePath, asset), "incorrect");
  } else {
    const vendor = join(sourcePath, "vendor", `${process.platform}-${process.arch}`);
    mkdirSync(vendor, { recursive: true });
    const wheel = join(vendor, "example-1.0-py3-none-any.whl"), zip = new ZipFile();
    const files = { "example/__init__.py": "value = 1000", "example-1.0.dist-info/METADATA": "Metadata-Version: 2.1\nName: example\nVersion: 1.0\n",
      "example-1.0.dist-info/WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n" };
    for (const [key, contents] of Object.entries(files)) zip.addBuffer(Buffer.from(contents), key);
    zip.addBuffer(Buffer.from([...Object.keys(files), "example-1.0.dist-info/RECORD"].map(key => key + ",,").join("\n")), "example-1.0.dist-info/RECORD");
    const written = pipeline(zip.outputStream, createWriteStream(wheel)); zip.end(); await written;
    writeFileSync(join(sourcePath, lock), "example==1.0 --hash=sha256:" + createHash("sha256").update(readFileSync(wheel)).digest("hex"));
    corrupt = () => writeFileSync(wheel, "incorrect");
  }
  setExtensionLifecycleCoordinator({ async stop() {}, async refresh() {}, async restore() {}, async refreshResourceCatalog() {} });
  const { preview: { targetPath } } = await importManagedResource(options);
  const store = extensionDependencyPath(projectDir,id,kind), before = statSync(store).mtimeMs;
  assert.ok(!existsSync(join(targetPath, packageInstallDirectory)));
  const runFromProject = async (dependencyRoot: string, install = false) => {
    const plan = await prepareExtensionEnvironment({ command: language, environment, packageRoot: targetPath,
      dependencyRoot, args: [join(targetPath, script)], layout: resolveRuntimeLayout(projectRoot), allowDependencyMutation: install,
      allowDependencyInstall: install, download: async () => { throw new Error("Unexpected download"); } });
    const bodyPath = language === "node" ? plan.cwd : plan.executable;
    assert.ok(!relative(resolve(dependencyRoot), resolve(bodyPath)).startsWith(".."), bodyPath);
    const ran = spawnSync(plan.executable, plan.args, { cwd: plan.cwd, env: plan.env, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr); assert.equal(ran.stdout.trim(), "1000");
    assert.ok(!readdirSync(dependencyRoot,{recursive:true}).some(name=>String(name).split(/[\\/]/).includes(".install")));
  };
  await runFromProject(store);
  const second = extensionDependencyPath(join(root, "unrelated-project"),id,kind);
  await assert.rejects(runFromProject(second), /not prepared/);
  await runFromProject(second,true);
  assert.equal(statSync(store).mtimeMs, before);
  corrupt();
  await assert.rejects(importManagedResource(options), /SHA-(256|512)/i);
  await assert.rejects(prepareExtensionEnvironment({ command:language, environment, packageRoot:sourcePath,
    dependencyRoot:join(root,"broken"),layout:resolveRuntimeLayout(projectRoot),allowDependencyInstall:true }), /hash|integrity/i);
  assert.equal(readdirSync(dirname(targetPath)).filter(name => name.includes(".backup-")).length, 0);
  await runFromProject(store);
});
