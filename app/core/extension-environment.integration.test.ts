import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { extensionExecutionRequest, prepareExtensionCommand, prepareExtensionPackageForWorker } from "./extension-environment.ts";
import { containerNodeRuntime, containerSourcePath, resolveContainerRuntime } from "./security/sandbox/docker.ts";
import { projectContainerName } from "./security/sandbox/project-containers.ts";
import { runContainerCommand } from "./security/sandbox/container-command.ts";
import { agentDir, globalSettingsFile, runtimeDir } from "./paths.ts";
import { extensionDependencyStorage } from "./security/sandbox/filesystem-capabilities.ts";
import { findExtensionResource } from "./extension-index.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { ExecutionRunner, getRunnerCapabilities } from "./security/runner.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { callExtensionModuleJson, disposeExtensionModules, extensionModuleStatus } from "./extension-module-host.ts";

const image = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (image) process.env.PINORY_CONTAINER_IMAGE = image;
const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);

test("native Node Worker resolves the managed lock when the App ships no node_modules", { timeout: 45000 }, async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-native-app-dependencies-"));
  const id = "native-prepared-fixture", packagePath = join(project, ".pi", "apps", id);
  const entry = join(packagePath, "read.mjs");
  try {
    mkdirSync(join(packagePath, "vendor"), { recursive: true });
    writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const manifest = { name: id, version: "1.0.0", type: "module", dependencies: { "pinory-native-value": "file:vendor" } };
    writeFileSync(join(packagePath, "package.json"), JSON.stringify(manifest));
    writeFileSync(join(packagePath, "package-lock.json"), JSON.stringify({ name: id, version: manifest.version, lockfileVersion: 3,
      packages: { "": manifest, "node_modules/pinory-native-value": { resolved: "vendor", link: true },
        vendor: { name: "pinory-native-value", version: "1.0.0" } } }));
    writeFileSync(join(packagePath, "vendor", "package.json"), JSON.stringify({ name: "pinory-native-value", version: "1.0.0", main: "index.cjs" }));
    writeFileSync(join(packagePath, "vendor", "index.cjs"), "module.exports = 'native-locked-module';");
    writeFileSync(join(packagePath, "app.json"), JSON.stringify({ id, name: "Native fixture",
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } },
      apps: [{ id: "main", label: "Fixture", entry: "ui.html", uiSource: "entry", instanceScope: "project", server: "main",
        resourceUri: "ui://fixture/main.html" }] }));
    writeFileSync(join(packagePath, "ui.html"), "<main>Fixture</main>");
    writeFileSync(entry, 'import value from "pinory-native-value"; export const read = () => ({value, uri: import.meta.url});');
    const result = await callExtensionModuleJson({ projectDir: project, packagePath, extensionId: id, extensionKind: "app",
      entry, handler: "read", mode: "json", context: { projectDir: project } }, {}) as { value: string; uri: string };
    assert.equal(result.value, "native-locked-module");
    assert.match(result.uri, /\/dependencies\/[a-f0-9]{32}\/(?:win|macos|linux)-[^/]+\/node\/package\/read\.mjs$/);
    assert.equal(existsSync(join(packagePath, "node_modules")), false);
  } finally {
    await disposeExtensionModules(packagePath, project);
    await flushSecurityAuditLogs();
    clearSecurityRuntime(project);
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("isolated Node Workers use prepared dependencies instead of a bundled host node_modules", {
  skip: !image || !available ? "Set PINORY_TEST_SUPERVISOR_IMAGE and configure a container runtime" : false,
  timeout: 180_000
}, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-worker-dependencies-"));
  mkdirSync(dirname(globalSettingsFile), { recursive: true });
  if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
  writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
  const projectSettingsFile = join(project, ".pi", "settings.json");
  mkdirSync(dirname(projectSettingsFile), { recursive: true });
  if (!existsSync(projectSettingsFile)) writeFileSync(projectSettingsFile, "{}");
  t.after(async () => {
    try {
      await disposeExtensionModules(undefined, project);
      await projectContainers.removeProject(project);
    } finally {
      clearSecurityRuntime(project);
      rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  try {
    const nativeInstallerCache = extensionDependencyStorage(runtimeDir) === "private-linux-volume";
    let cachedInstaller: unknown;
    const inspectInstallerCache = async () => {
      const code = "const fs=require('node:fs'),root='/pinory/extension-data/.installers/npm';"
        + "process.stdout.write(JSON.stringify(fs.readdirSync(root).sort().map(key=>({key,mtime:fs.statSync(root+'/'+key+'/.pinory-installer-ready').mtimeMs}))));";
      const result = await runContainerCommand(resolveContainerRuntime()!, ["exec", projectContainerName(project), containerNodeRuntime().target, "-e", code], 10000);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout);
      return JSON.parse(result.stdout);
    };
    for (const kind of ["app", "plugin"] as const) {
      const packagePath = join(project, ".pi", kind === "app" ? "apps" : "extensions", "prepared-fixture");
      mkdirSync(join(packagePath, "vendor"), { recursive: true });
      mkdirSync(join(packagePath, "node_modules/local-value"), { recursive: true });
      const manifest = { name: "prepared-fixture", version: "1.0.0", type: "module", dependencies: { "local-value": "file:vendor" } };
      writeFileSync(join(packagePath, "package.json"), JSON.stringify(manifest));
      writeFileSync(join(packagePath, "package-lock.json"), JSON.stringify({ name: manifest.name, version: manifest.version, lockfileVersion: 3,
        packages: { "": manifest, "node_modules/local-value": { resolved: "vendor", link: true }, vendor: { name: "local-value", version: "1.0.0" } } }));
      writeFileSync(join(packagePath, "vendor/package.json"), JSON.stringify({ name: "local-value", version: "1.0.0", main: "index.cjs" }));
      writeFileSync(join(packagePath, "vendor/index.cjs"), "module.exports = 'target-dependency';");
      writeFileSync(join(packagePath, "node_modules/local-value/package.json"), JSON.stringify({ name: "local-value", main: "index.cjs" }));
      writeFileSync(join(packagePath, "node_modules/local-value/index.cjs"), "throw new Error('host dependency must not load in isolation');");
      writeFileSync(join(packagePath, `${kind}.json`), JSON.stringify({ id: manifest.name, name: "Prepared fixture",
        ...(kind === "app" ? {
          mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } },
          apps: [{ id: "main", label: "Fixture", entry: "ui.html", uiSource: "entry", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }],
        } : {}) }));
      writeFileSync(join(packagePath, "ui.html"), "<main>fixture</main>");
      if (kind === "plugin") {
        const settingsFile = join(project, ".pi/settings.json");
        const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
        writeFileSync(settingsFile, JSON.stringify({ ...settings, plugins: { entries: { [manifest.name]: { enabled: true } } } }));
      }
      const entry = join(packagePath, "runtime.mjs");
      const resource = findExtensionResource({ cwd: project, agentDir, kind, id: manifest.name, includeDisabled: true });
      assert.ok(resource?.enabled && !resource.error, resource?.error ?? "fixture unavailable");
      const call = () => callExtensionModuleJson({ projectDir: project, packagePath, extensionId: manifest.name, extensionKind: kind,
        entry, handler: "read", mode: "json", context: { projectDir: project } }, {}) as Promise<any>;
      for (const revision of ["first", "updated"]) {
        writeFileSync(entry, `import value from 'local-value';export function read(){return {value,revision:${JSON.stringify(revision)}};}`);
        const start = performance.now();
        assert.deepEqual(await call(), { value: "target-dependency", revision });
        if (nativeInstallerCache && revision === "first") {
          const current = await inspectInstallerCache();
          assert.equal(current.length, 1, "a project keeps one installer for its selected runtime");
          if (cachedInstaller) assert.deepEqual(current, cachedInstaller, "another extension reuses npm after the project container was stopped");
          else cachedInstaller = current;
        }
        await disposeExtensionModules(packagePath, project);
        t.diagnostic(JSON.stringify({ kind, revision, coldMs: Math.round(performance.now() - start) }));
      }
      assert.deepEqual(await call(), { value: "target-dependency", revision: "updated" });
      const startup = extensionModuleStatus(packagePath, project).instances[0]?.startup;
      assert.ok(startup?.preparationStages?.some(item => item.stage === "prepared-artifact-reuse"), "cold Worker reuses preparation, not a running process");
      await disposeExtensionModules(packagePath, project);
      writeFileSync(join(packagePath, "child.cjs"), "process.stdout.write(JSON.stringify({platform:process.platform,value:'package-child'}));");
      writeFileSync(entry, `import {join} from 'node:path';import value from 'local-value';
        export async function read({context}){const child=await context.pinory.security.runCommand({executable:'node',
          arguments:[join(context.packageDir,'child.cjs')],environment:{language:'node'},constraints:{timeoutMs:15000}});
          if(child.code!==0)throw Error(child.stderr);return {value,child:JSON.parse(child.stdout)};}`);
      assert.deepEqual(await call(), { value: "target-dependency", child: { platform: "linux", value: "package-child" } },
        "prepared Node Workers launch their own package assets through the child command boundary");
      await disposeExtensionModules(packagePath, project);
      writeFileSync(entry, "import {unlinkSync} from 'node:fs';import {join} from 'node:path';import value from 'local-value';"
        + "export function read(){return {value,revision:'updated'};}"
        + "export function invalidateReceipt({context}){try{unlinkSync(join(context.packageDir,'.pinory-package-ready'));"
        + "return {removed:true};}catch(error){return {removed:false,code:error.code};}}");
      const protectedReceipt = await callExtensionModuleJson({ projectDir: project, packagePath,
        extensionId: manifest.name, extensionKind: kind, entry, handler: "invalidateReceipt", mode: "json",
        context: { projectDir: project } }, {}) as { removed: boolean; code?: string };
      assert.equal(protectedReceipt.removed, false, "the actual extension Worker cannot invalidate its prepared package");
      assert.ok(["EACCES", "EROFS", "EPERM"].includes(protectedReceipt.code ?? ""),
        "the real package path must be protected, not missing");
      await disposeExtensionModules(packagePath, project);
      const authorizeExtension = createExtensionAuthorizer({ cwd: project, agentDir, extensionId: manifest.name,
        extensionKind: kind, expectedPath: packagePath });
      const authorization = await authorizeExtension({ projectDir: project, source: kind, capability: "command-execute",
        extensionId: manifest.name, extensionKind: kind, command: "node <prepared-fixture>", constraints: { cwd: project, network: "deny" } });
      const prepared = await prepareExtensionPackageForWorker({ projectDir: project, packageRoot: packagePath,
        extensionId: manifest.name, extensionKind: kind, authorization });
      const receipt = containerSourcePath(prepared.packageRoot, project) + "/.pinory-package-ready";
      // Raw docker exec is trusted host-side fault injection outside the
      // extension's private namespace. Use the preparation owner, not the
      // Supervisor's default identity, and do not relax production permissions.
      const removed = await runContainerCommand(resolveContainerRuntime()!, ["exec", "--user", "65532:65532", projectContainerName(project),
        "/bin/rm", "--", receipt], 10000);
      assert.equal(removed.code, 0, removed.stderr);
      assert.deepEqual(await call(), { value: "target-dependency", revision: "updated" }, "missing receipts are repaired before business code executes");
      const recovered = extensionModuleStatus(packagePath, project).instances[0]?.startup;
      assert.ok(recovered?.preparationStages?.some(item => item.stage === "runner-attempt-1"));
      await disposeExtensionModules(packagePath, project);
      if (kind === "app") await projectContainers.stopProject(project);
    }
    if (nativeInstallerCache) {
      await projectContainers.replaceProjectEnvironment(project);
      const packagePath = join(project, ".pi/apps/prepared-fixture");
      assert.deepEqual(await callExtensionModuleJson({ projectDir: project, packagePath, extensionId: "prepared-fixture", extensionKind: "app",
        entry: join(packagePath, "runtime.mjs"), handler: "read", mode: "json", context: { projectDir: project } }, {}),
        { value: "target-dependency", revision: "updated" });
      assert.deepEqual(await inspectInstallerCache(), cachedInstaller, "replacing the container preserves its installer volume");
      await disposeExtensionModules(packagePath, project);
    }
  } catch (error) { t.diagnostic(String(error)); throw error; }
});

test("Node dependencies survive source updates and switching host/isolated/host execution", {
  skip: !image || !available ? "Set PINORY_TEST_SUPERVISOR_IMAGE and configure a container runtime" : false,
  timeout: 360_000
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependency-reuse-"));
  const pkg = join(root, ".pi", "skills", "dependency-reuse");
  mkdirSync(join(pkg, "vendor"), { recursive: true });
  mkdirSync(dirname(globalSettingsFile), { recursive: true });
  if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
  const manifest = { name: "dependency-reuse", version: "1.0.0", type: "module", dependencies: { "local-value": "file:vendor" } };
  writeFileSync(join(pkg, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(pkg, "package-lock.json"), JSON.stringify({ name: manifest.name, version: manifest.version, lockfileVersion: 3,
    packages: { "": manifest, "node_modules/local-value": { resolved: "vendor", link: true }, vendor: { name: "local-value", version: "1.0.0" } } }));
  writeFileSync(join(pkg, "vendor", "package.json"), JSON.stringify({ name: "local-value", version: "1.0.0", main: "index.cjs" }));
  writeFileSync(join(pkg, "vendor", "index.cjs"), 'module.exports = "local-dependency";');
  const source = (value: string) => 'import value from "local-value"; process.stdout.write(JSON.stringify({value,source:'
    + JSON.stringify(value) + ',cwd:process.cwd(),platform:process.platform,project:process.env.PINORY_PROJECT_DIR}));';
  const roots = new Map<string, string>();
  try {
    let index = 0;
    for (const executionMode of ["host-unrestricted", "project-isolated", "host-unrestricted"] as const) {
      writeProjectRuntimeSettings(root, { executionMode, approvalMode: "trusted" });
      const runner = new ExecutionRunner(getSecurityRuntime(root).broker);
      const prepare = async (network: "allow" | "deny") => {
        // Like pi-bash, a Skill retains its Agent authorization and receives
        // its own dependency/data allocation during preparation.
        const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
          command: "node <dependency-reuse-fixture>", constraints: { cwd: root, network, timeoutMs: 180_000 } });
        return prepareExtensionCommand({ projectDir: root, extensionId: "dependency-reuse", extensionKind: "skill",
          packageRoot: pkg, command: "node", args: [join(pkg, "run.mjs")], environment: { language: "node", dependencies: {
            lockFiles: { default: "package-lock.json" } } }, authorization });
      };
      const execute = async (plan: Awaited<ReturnType<typeof prepare>>, expectedSource: string) => {
        const result = await runner.run(extensionExecutionRequest(plan));
        assert.equal(result.code, 0, result.stderr);
        const value = JSON.parse(result.stdout);
        assert.equal(value.value, "local-dependency"); assert.equal(value.source, expectedSource);
        assert.equal(value.platform, executionMode === "project-isolated" ? "linux" : process.platform);
        assert.equal(value.project, executionMode === "project-isolated" ? "/workspace" : root);
        assert.equal(value.cwd, executionMode === "project-isolated" ? "/workspace" : root,
          "prepared dependencies must not change the project-relative file base");
      };
      const before = "before-" + index, after = "after-" + index++;
      writeFileSync(join(pkg, "run.mjs"), source(before));
      const coldStart = performance.now();
      const first = await prepare("allow");
      assert.ok(first.cwd.startsWith(root), "working directories retain their logical host project path, never a container backing-store path");
      t.diagnostic(executionMode + ": initial dependency preparation completed");
      const coldMs = performance.now() - coldStart;
      await execute(first, before);
      t.diagnostic(executionMode + ": initial source execution completed");
      const oldRoot = roots.get(executionMode);
      if (oldRoot) assert.equal(first.preparedDependencyModulesRoot, oldRoot);
      roots.set(executionMode, first.preparedDependencyModulesRoot!);
      writeFileSync(join(pkg, "run.mjs"), source(after));
      if (index === 1) {
        const active = await runner.start({ ...extensionExecutionRequest(first), arguments: ["-e", "process.stdin.resume()"] });
        try { await assert.rejects(prepare("allow"), /依赖正在使用/); }
        finally { await active.terminate(); }
      }
      const updateStart = performance.now();
      const updated = await prepare(executionMode === "project-isolated" ? "deny" : "allow");
      t.diagnostic(executionMode + ": source-only preparation completed");
      const sourceUpdateMs = performance.now() - updateStart;
      assert.equal(updated.preparedDependencyModulesRoot, first.preparedDependencyModulesRoot);
      assert.equal(updated.cwd, first.cwd);
      assert.notEqual(updated.preparedPackageFingerprint, first.preparedPackageFingerprint);
      await execute(updated, after);
      await assert.rejects(runner.run(extensionExecutionRequest(first)), { code: "PREPARED_ARTIFACT_UNAVAILABLE" });
      t.diagnostic(JSON.stringify({ executionMode, preparationMs: Math.round(coldMs), sourceUpdateMs: Math.round(sourceUpdateMs) }));
    }
    assert.equal(existsSync(join(pkg, "node_modules")), false);
  } finally {
    await projectContainers.removeProject(root);
    await flushSecurityAuditLogs();
    clearSecurityRuntime(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
