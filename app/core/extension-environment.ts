import { fileMountTarget, packageMountTarget } from "./security/sandbox/mount-identity.ts";
import { sourceSettings } from "./platform/download-sources.ts";
import { runnerArchitecture } from "./platform/execution.ts";
import { extensionSdkMounts } from "./security/sandbox/sdk-mounts.ts";
import { sandboxLayout } from "./security/sandbox/registry.ts";
import { planRuntimeAssetMounts } from "./security/sandbox/runtime-mounts.ts";
import { executionProjectPath } from "./security/sandbox/environment.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { authorizeDependencyInstallation, authorizeRuntimePreparation, sharedRuntimeInstallationAvailable } from "./runtime-installation.ts";
import { isAbsolute, join } from "node:path";
import type { PreparationProgress, RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { nodeDependencyLockHash, packagePath, recoverInterruptedDependencies, resolveDependencyLockFile, runtimeExecutableTarget, runtimeLanguageForCommand, runtimeProxyEnvironment } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeInstallation, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { pathKey } from "./path-utils.ts";
import { projectRoot, resourcesDir, runtimeDir } from "./paths.ts";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import type { ExecutionConstraints } from "./security/types.ts";
import type { RunnerBackend } from "./security/sandbox/types.ts";
import { createExtensionDataDirectories, planExtensionDataAccess } from "./extension-data-context.ts";
import { findExtensionResource } from "./extension-index.ts";
import { extensionDataEnvironment, prepareExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { dependencyStorage, type ExtensionDependencyStore } from "./security/sandbox/dependency-storage.ts";
import { extensionDependencyStorage } from "./security/sandbox/filesystem-capabilities.ts";
import { planNodeInstallerCacheMounts } from "./security/sandbox/installer-cache.ts";
import { hashExtensionPackage, hashNodeDependencyInputs } from "../../resources/extension-runtime/package-fingerprint.mjs";
import { captureDependencyUse, changeExtensionDependencies, isDependencyUseCurrent, pendingDependencyChange, type DependencyUse } from "./extension-dependency-lifecycle.ts";
import { dependencyPlatformKey } from "../../resources/extension-runtime/dependency-layout.mjs";
import { appEnvironmentPrepared, dependencyPreparationFailed, preparationProgressReader, withDependencyPreparation, type DependencyPhase, type PreparationTarget } from "./extension-preparation-events.ts";

type RuntimeResourceKind = "app" | "plugin" | "skill";

const generatedEnvironmentNames = new Set([
  "PATH", "PATHEXT", "COMSPEC", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "PINORY_HOME", "PINORY_RUNTIME_DIR", "PINORY_RUNTIME_HOME", "PINORY_CACHE_DIR", "PINORY_RESOURCES_DIR",
  "PINORY_PROJECT_DIR", "PINORY_AGENT_DIR", "PINORY_EXTENSION_ID", "PINORY_EXTENSION_KIND", "PINORY_DATA_DIRS",
  "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR", "PI_SKIP_VERSION_CHECK", "PI_OFFLINE",
  "COREPACK_HOME", "NPM_CONFIG_CACHE", "NPM_CONFIG_PREFIX", "NPM_CONFIG_STORE_DIR", "PNPM_STORE_DIR", "PIP_CACHE_DIR"
]);

/** Map only caller-provided variables; Pinory-generated paths belong to the target runtime layout. */
export function mapExtensionEnvironmentOverrides(source: Record<string, string>, pathMapper: ExecutionPathMapper): Record<string, string> {
  const mapped: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (generatedEnvironmentNames.has(key.toUpperCase())) continue;
    mapped[key] = isAbsolute(value) ? pathMapper.requirePath(value, "either", "execution") : value;
  }
  return mapped;
}

export function createMappedExtensionEnvironment(layout: Parameters<typeof runtimeEnvironment>[0], source: Record<string, string>,
  pathMapper: ExecutionPathMapper, options: NonNullable<Parameters<typeof runtimeEnvironment>[2]>,
  extensionEnvironment: Record<string, string> = {}): Record<string, string> {
  return {
    ...runtimeEnvironment(layout, { ...mapExtensionEnvironmentOverrides(source, pathMapper), PATH: "/usr/local/bin:/usr/bin:/bin" }, options) as Record<string, string>,
    TEMP: "/tmp", TMP: "/tmp", TMPDIR: "/tmp",
    ...extensionEnvironment
  };
}

export type ExtensionExecutionPlan = Readonly<{
  backend: RunnerBackend;
  executable: string;
  args: readonly string[];
  cwd: string;
  preparedPackageRoot?: string;
  preparedDependencyModulesRoot?: string;
  preparedPackageFingerprint?: string;
  dependencyUses?: readonly DependencyUse[];
  env: Readonly<Record<string, string>>;
  authorization: AuthorizedExecution;
  constraints: Readonly<ExecutionConstraints>;
  readOnlyMounts: readonly { source: string; target: string }[];
  writableMounts: readonly { source: string; target: string }[];
}>;

/** Resolve the platform lock for a managed Node package without guessing dependencies. */
export function nodeExtensionEnvironment(packageRoot: string, platform: string = process.platform, arch: string = process.arch): RuntimeEnvironmentDeclaration {
  const manifest = join(packageRoot, "package.json");
  if (!existsSync(manifest)) return { language: "node" };
  const value = JSON.parse(readFileSync(manifest, "utf8"));
  if (!["dependencies", "optionalDependencies", "peerDependencies"].some(field => Object.keys(value[field] ?? {}).length)) return { language: "node" };
  if (!existsSync(join(packageRoot, "package-lock.json")))
    throw new Error("严格隔离的 Node 扩展声明了依赖，但缺少 package-lock.json；请在扩展包中提供锁文件");
  return { language: "node", dependencies: { lockFiles: { [`${platform}-${arch}`]: "package-lock.json" } } };
}

type PreparedWorkerPackage = { packageRoot: string; dependencyModulesRoot?: string; packageFingerprint?: string;
  dependencyUses?: readonly DependencyUse[]; preparationStages?: Array<{ stage: string; durationMs: number }>; invalidate?: () => void };
// Receipts only: no authorization, environment, connection or process survives
// in this registry. Supervisor verifies the backing files on every Worker launch.
type PreparedWorkerPackageEntry = { ready?: PreparedWorkerPackage; preparing?: Promise<PreparedWorkerPackage> };
const preparedWorkerPackages = new Map<string, PreparedWorkerPackageEntry>();
const MAX_PREPARED_WORKER_PACKAGES = 128;
function preparedPackageInvalidator(key: string, entry: PreparedWorkerPackageEntry) {
  // Keep caller authorization and startup options out of the retained closure.
  return () => { if (preparedWorkerPackages.get(key) === entry) preparedWorkerPackages.delete(key); };
}

/**
 * Reuse a prepared Node package without starting the preparation Runner.
 *
 * This is deliberately a bounded receipt check. It never traverses or imports
 * extension code. Container launches verify the receipt again in the Supervisor.
 */
export function readPreparedNodePackage(options: {
  packageRoot: string; dependencyRoot: string; packageHash: string; dependencyInputsHash: string;
  lockFile: string; runtimeVersion: string; arch: string;
  nativeRuntime?: { platform: string; executable: string };
}): PreparedWorkerPackage | undefined {
  const platform = options.nativeRuntime?.platform ?? "linux";
  const platformKey = dependencyPlatformKey(platform, options.arch);
  const platformRoot = join(options.dependencyRoot, platformKey);
  const nodeRoot = join(options.dependencyRoot, platformKey, "node");
  const packageCopy = join(nodeRoot, "package");
  const modules = join(packageCopy, "node_modules");
  const readyPath = join(nodeRoot, ".ready");
  const packageReadyPath = join(packageCopy, ".pinory-package-ready");
  const expectedExecutable = options.nativeRuntime?.executable ?? runtimeExecutableTarget("node", options.runtimeVersion, "linux", options.arch);
  let expectedLock: string, lockBytes: Buffer;
  try {
    expectedLock = packagePath(options.packageRoot, options.lockFile);
    lockBytes = readFileSync(expectedLock);
  } catch { return; }
  const readFile = (path: string, maxBytes: number) => {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > maxBytes) return;
      return readFileSync(path);
    } catch { return; }
  };
  const readJson = (path: string) => {
    const bytes = readFile(path, 8192);
    if (!bytes) return;
    try { return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>; }
    catch { return; }
  };
  const directory = (path: string) => {
    try {
      const stat = lstatSync(path);
      return stat.isDirectory() && !stat.isSymbolicLink();
    } catch { return false; }
  };
  if (!directory(options.dependencyRoot) || !directory(platformRoot) || !directory(nodeRoot)
    || !directory(packageCopy) || !directory(modules)) return;
  if (options.nativeRuntime && [nodeRoot, join(nodeRoot, "command"), join(nodeRoot, "module")].some(root =>
    existsSync(`${root}.lock`) || existsSync(`${root}.previous`) || existsSync(join(root, ".install")))) return;
  const ready = readJson(readyPath);
  if (!ready || ready.schema !== 1 || typeof ready.lockHash !== "string" || !/^[a-f0-9]{24}$/.test(ready.lockHash)
    || ready.packageHash !== options.packageHash || ready.nodeInputs !== options.dependencyInputsHash
    || !ready.runtime || typeof ready.runtime !== "object"
    || (ready.runtime as Record<string, unknown>).executable !== expectedExecutable
    || (ready.runtime as Record<string, unknown>).version !== options.runtimeVersion) return;
  let packageFingerprint: string, expectedLockHash: string;
  try {
    expectedLockHash = nodeDependencyLockHash(lockBytes, options.dependencyInputsHash,
      { executable: expectedExecutable, version: options.runtimeVersion }, platform, options.arch);
    if (ready.lockHash !== expectedLockHash) return;
    packageFingerprint = createHash("sha256").update(JSON.stringify([expectedLockHash, options.packageHash])).digest("hex");
    if (readFile(packageReadyPath, 128)?.toString("utf8") !== packageFingerprint
      || !readFile(join(packageCopy, "package-lock.json"), 4 * 1024 * 1024)?.equals(lockBytes)) return;
    if (options.nativeRuntime) {
      const inventory = ready.inventory as { root?: unknown; entries?: unknown } | undefined;
      if (!inventory || inventory.root !== join("package", "node_modules") || !Array.isArray(inventory.entries)) return;
      const present = new Set(readdirSync(modules));
      if (!inventory.entries.every(name => typeof name === "string" && present.has(name))) return;
    }
  } catch { return; }
  return { packageRoot: packageCopy, dependencyModulesRoot: modules, packageFingerprint };
}

/** Prepare an extension's dependencies through the same Runner used for execution. */
export async function prepareExtensionPackageForWorker(options: {
  projectDir: string; extensionId: string; extensionKind: RuntimeResourceKind; agentDir?: string; packageRoot: string;
  authorization: AuthorizedExecution; signal?: AbortSignal; environment?: RuntimeEnvironmentDeclaration;
}): Promise<PreparedWorkerPackage> {
  const backend = resolveBackend(options.authorization.result.snapshot.effectiveConstraints.runner ?? "restricted-local",
    options.authorization.result.snapshot.effectiveConstraints, options.projectDir);
  const backendLayout = sandboxLayout(backend);
  const platform = backendLayout.runtimePlatform ?? process.platform;
  if (backendLayout.dependencies === "host" && existsSync(join(options.packageRoot, "node_modules")))
    return { packageRoot: options.packageRoot };
  if (!options.environment && !existsSync(join(options.packageRoot, "package-lock.json"))) {
    nodeExtensionEnvironment(options.packageRoot);
    return { packageRoot: options.packageRoot };
  }
  const arch = await runnerArchitecture(backend === "container");
  const environment = options.environment ?? nodeExtensionEnvironment(options.packageRoot, platform, arch);
  if (!environment.dependencies) return { packageRoot: options.packageRoot };
  const lockFile = resolveDependencyLockFile(environment.dependencies.lockFiles, platform, arch);
  const startedAt = performance.now();
  const [packageHash, dependencyInputsHash] = await Promise.all([hashExtensionPackage(options.packageRoot),
    hashNodeDependencyInputs(options.packageRoot, lockFile)]);
  const fingerprintMs = performance.now() - startedAt;
  const runtime = resolveRuntimeInstallation(runtimeDir, "node", platform, arch, environment.version);
  const executableStat = runtime ? statSync(runtime.executable, { throwIfNoEntry: false }) : undefined;
  const key = backend === "container" && !options.signal ? JSON.stringify([
    pathKey(options.projectDir), pathKey(options.packageRoot), options.extensionKind, options.extensionId, options.agentDir,
    backend, arch, packageHash, dependencyInputsHash, runtime?.executable, runtime?.version,
    executableStat?.size, executableStat?.mtimeMs, executableStat?.ctimeMs
  ]) : undefined;
  const existing = key ? preparedWorkerPackages.get(key) : undefined;
  if (existing && (!existing.ready?.dependencyUses || existing.ready.dependencyUses.every(isDependencyUseCurrent))) {
    preparedWorkerPackages.delete(key!); preparedWorkerPackages.set(key!, existing);
    const result = existing.ready ?? await existing.preparing!;
    return { ...result, preparationStages: [{ stage: "package-fingerprints", durationMs: fingerprintMs },
      { stage: "prepared-artifact-reuse", durationMs: performance.now() - startedAt - fingerprintMs }] };
  }
  const entry: PreparedWorkerPackageEntry = {};
  if (key) {
    preparedWorkerPackages.set(key, entry);
    if (preparedWorkerPackages.size > MAX_PREPARED_WORKER_PACKAGES) preparedWorkerPackages.delete(preparedWorkerPackages.keys().next().value!);
  }
  // The Worker still launches through the Runner. Only skip the separate
  // preparation process for an ordinary Node module with committed dependencies.
  const native = backendLayout.filesystem === "host" && (backend === "local" || backend === "restricted-local");
  const mapped = platform === "linux" && backend === "container" && backendLayout.filesystem === "mapped";
  if ((native || mapped) && options.extensionId && runtime && executableStat?.isFile() &&
    environment.language === "node" && !environment.executable && !environment.distribution &&
    !environment.target && !environment.probeArgs && !Object.keys(environment.subprocesses ?? {}).length) {
    options.signal?.throwIfAborted();
    const dependency = dependencyStorage(options.projectDir, backend).extension(options.extensionId, options.extensionKind);
    const dependencyRoot = dependency.localDirectory();
    if (dependencyRoot) {
      const uses = [captureDependencyUse(dependency.slot()), captureDependencyUse(dependency.slot(dependencyPlatformKey(platform, arch), "node"))];
      if (uses.every(isDependencyUseCurrent)) {
        const reuseStartedAt = performance.now();
        const reused = readPreparedNodePackage({ packageRoot: options.packageRoot, dependencyRoot,
          packageHash, dependencyInputsHash, lockFile, runtimeVersion: runtime.version, arch,
          ...(native ? { nativeRuntime: { platform, executable: runtime.executable } } : {}) });
        if (reused) {
          if (native && options.extensionKind === "app") appEnvironmentPrepared(options.projectDir, options.extensionId, "worker");
          const result = { ...reused, dependencyUses: uses,
            preparationStages: [{ stage: "package-fingerprints", durationMs: fingerprintMs },
              { stage: "disk-prepared-artifact-reuse", durationMs: performance.now() - reuseStartedAt }],
            ...(key ? { invalidate: preparedPackageInvalidator(key, entry) } : {}) };
          entry.ready = result;
          return result;
        }
      }
    }
  }
  const prepare = async (): Promise<PreparedWorkerPackage> => {
    const preparationStages: Array<{ stage: string; durationMs: number }> = [{ stage: "package-fingerprints", durationMs: fingerprintMs }];
    const plan = await prepareExtensionCommand({ ...options, command: "node", args: ["-e", ""], environment, preparationTarget: "worker",
      nodePackageMode: backendLayout.filesystem === "mapped" ? "module" : undefined,
      packageFingerprints: { packageHash, dependencyInputsHash }, onPreparationTiming: (stage, durationMs) => preparationStages.push({ stage, durationMs }) });
    if (key && !/^[a-f0-9]{64}$/.test(plan.preparedPackageFingerprint ?? "")) throw new Error("Prepared Node package is missing its readiness receipt");
    // Import the prepared source generation together with its dependencies;
    // the original host node_modules must not shadow target-platform modules.
    return { packageRoot: plan.preparedPackageRoot ?? options.packageRoot, preparationStages,
      packageFingerprint: plan.preparedPackageFingerprint, dependencyUses: plan.dependencyUses,
      ...(plan.preparedDependencyModulesRoot ? { dependencyModulesRoot: plan.preparedDependencyModulesRoot } : {}),
      ...(key ? { invalidate: preparedPackageInvalidator(key, entry) } : {}) };
  };
  const preparing = prepare();
  entry.preparing = preparing;
  try {
    entry.ready = await preparing;
    return entry.ready;
  } catch (error) {
    if (key && preparedWorkerPackages.get(key) === entry) preparedWorkerPackages.delete(key);
    throw error;
  } finally {
    // Settled promises can retain AsyncLocalStorage from their creating
    // request. Keep only plain artifact metadata after preparation completes.
    entry.preparing = undefined;
  }
}

/** Preflight the native module contract without starting a dependency installer. */
export function nativeWorkerDependencyEnvironment(packageRoot: string): RuntimeEnvironmentDeclaration | undefined {
  if (!statSync(packageRoot).isDirectory() || existsSync(join(packageRoot, "node_modules"))) return;
  const environment = nodeExtensionEnvironment(packageRoot);
  return environment.dependencies ? environment : undefined;
}

/** Convert a prepared plan into the only supported Runner launch request shape. */
export function extensionExecutionRequest(plan: ExtensionExecutionPlan, overrides: {
  stdin?: string; signal?: AbortSignal; onData?: (data: Buffer) => void;
} = {}) {
  const constraints = { ...plan.constraints, allowedEnvironment: Object.keys(plan.env) };
  const authorization = { ...plan.authorization, result: { ...plan.authorization.result,
    snapshot: { ...plan.authorization.result.snapshot, effectiveConstraints: constraints } } };
  return { executable: plan.executable, arguments: [...plan.args], cwd: plan.cwd, env: { ...plan.env },
    readOnlyMounts: plan.readOnlyMounts.map(mount => ({ ...mount })),
    writableMounts: plan.writableMounts.map(mount => ({ ...mount })),
    dependencyUses: plan.dependencyUses, constraints, authorization, ...overrides };
}

function pinExecutionBackend(authorization: AuthorizedExecution, constraints: ExecutionConstraints, backend: RunnerBackend): AuthorizedExecution {
  const pinned = { ...constraints, runner: backend };
  return { ...authorization, result: { ...authorization.result,
    snapshot: { ...authorization.result.snapshot, effectiveConstraints: pinned } } };
}

/** Preparation uses the selected execution backend, never a fallback to host execution. */
export async function prepareExtensionCommand(options: {
  projectDir: string; extensionId?: string; extensionKind?: RuntimeResourceKind; agentDir?: string; packageRoot?: string;
  preparationTarget?: PreparationTarget;
  command: string; args?: string[]; cwd?: string; env?: Record<string, string>;
  environment?: RuntimeEnvironmentDeclaration; authorization: AuthorizedExecution; signal?: AbortSignal;
  /** An offline import cannot request network or install an interpreter. */
  offline?: boolean;
  nodePackageMode?: "module";
  packageFingerprints?: { packageHash: string; dependencyInputsHash: string };
  onPreparationTiming?: (stage: string, durationMs: number) => void;
}) {
  const constraints = options.authorization.result.snapshot.effectiveConstraints;
  const cwd = options.cwd ?? constraints.cwd ?? options.projectDir;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, cwd);
  const baseAuthorization = pinExecutionBackend(options.authorization, constraints, backend);
  const sandboxFilesystem = sandboxLayout(backend).filesystem;
  const virtual = sandboxFilesystem === "mapped";
  const mappedProjectDir = executionProjectPath(options.projectDir, sandboxFilesystem);
  const layout = resolveRuntimeLayout(projectRoot);
  // Preserve the worker allowlist. Never turn every host variable (including
  // provider credentials) into an explicitly approved extension variable.
  const inherited = createMcpWorkerEnvironment();
  const allowed = new Set((constraints.allowedEnvironment ?? [...Object.keys(inherited), ...Object.keys(options.env ?? {})]).map(key => key.toUpperCase()));
  const requested = Object.fromEntries(Object.entries(options.env ?? {}).filter(([key]) => allowed.has(key.toUpperCase())));
  const sourceEnvironment = { ...Object.fromEntries(Object.entries(inherited).filter(([key]) => allowed.has(key.toUpperCase()))), ...requested };
  const env = virtual ? undefined : runtimeEnvironment(layout, sourceEnvironment) as Record<string, string>;
  const extensionKind = options.extensionKind ?? "plugin";
  const resource = options.extensionId && !options.packageRoot && extensionKind !== "skill"
    ? findExtensionResource({ cwd: options.projectDir, agentDir: options.agentDir ?? join(layout.home, ".pi"), kind: extensionKind, id: options.extensionId }) : undefined;
  const packageRoot = options.packageRoot ?? resource?.path ?? options.cwd ?? options.projectDir;
  const data = options.extensionId ? extensionKind === "skill"
    ? prepareExtensionDataDirectories({ id: options.extensionId, kind: "skill", projectDir: options.projectDir, dataScopes: ["project"] })
    : createExtensionDataDirectories({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind, agentDir: options.agentDir }) : {};
  const access = planExtensionDataAccess(data, backend, options.projectDir, mappedProjectDir);
  const sdkMounts = extensionSdkMounts(virtual ? "mapped" : "host");
  const packageMount = { source: packageRoot, target: virtual ? extensionKind === "skill" || !options.extensionId
      ? fileMountTarget(packageRoot, options.projectDir, mappedProjectDir) ?? packageMountTarget(packageRoot)
      : packageMountTarget(packageRoot) : packageRoot };
  const runtimeMount = { source: runtimeDir, target: virtual ? "/pinory/runtime" : runtimeDir };
  const mappedData = access.data.default;
  const dependency = options.extensionId
    ? dependencyStorage(options.projectDir, backend).extension(options.extensionId, extensionKind, virtual) : undefined;
  const dependencyStorageMount = dependency?.mount;
  const dependencyRoot = dependencyStorageMount?.target;
  const storeUse = dependency ? captureDependencyUse(dependency.slot()) : undefined;
  const dependencySlots = new Map<string, ReturnType<ExtensionDependencyStore["slot"]>>();
  const arch = await runnerArchitecture(backend === "container");
  const platformKey = dependencyPlatformKey(sandboxLayout(backend).runtimePlatform ?? process.platform, arch);
  for (const declaration of [options.environment, ...Object.values(options.environment?.subprocesses ?? {})]) {
    if (!declaration?.dependencies || !dependency || !["node", "python"].includes(declaration.language)) continue;
    dependencySlots.set(declaration.language, dependency.slot(platformKey, declaration.language));
  }
  const commandMounts = [...access.readOnlyMounts, ...access.writableMounts, ...sdkMounts, packageMount, runtimeMount];
  const extensionEnvironment = options.extensionId ? {
    ...extensionDataEnvironment(options.extensionId, extensionKind, access.data),
    PINORY_PROJECT_DIR: mappedProjectDir ?? ""
  } : {};
  const pathMapper = new ExecutionPathMapper(sandboxFilesystem, [...commandMounts,
    ...(dependency ? [{ source: dependency.path, target: dependency.mount.target }] : [])]);
  // The backing store is a Supervisor mount source, not a host filesystem path.
  // Keep it out of cwd authorization and caller-visible path/environment mapping.
  const dependencyStorageMapper = dependencyStorageMount
    ? new ExecutionPathMapper(sandboxFilesystem, [dependencyStorageMount]) : pathMapper;
  const mapValue = (value: string) => isAbsolute(value) ? pathMapper.requirePath(value, "either", "execution") : value;
  const args = options.args?.map(mapValue);
  const readOnlyMounts = [...sdkMounts, packageMount,
    ...(existsSync(runtimeDir) ? [runtimeMount] : [])];
  const mappedPackage = pathMapper.requirePath(packageRoot, "host", "execution");
  const fingerprintStartedAt = performance.now();
  const [packageHash, dependencyInputsHash] = options.packageFingerprints
    ? [options.packageFingerprints.packageHash, options.packageFingerprints.dependencyInputsHash]
    : options.environment?.language === "node" && options.environment.dependencies
    ? await Promise.all([hashExtensionPackage(packageRoot), hashNodeDependencyInputs(packageRoot,
      resolveDependencyLockFile(options.environment.dependencies.lockFiles, sandboxLayout(backend).runtimePlatform ?? process.platform, arch))])
    : [];
  if (!options.packageFingerprints && options.environment?.language === "node" && options.environment.dependencies)
    options.onPreparationTiming?.("package-fingerprints", performance.now() - fingerprintStartedAt);
  const workHome = mappedData ? `${mappedData}/runtime-home` : "/tmp/pinory-preparation";
  const mappedLayout = virtual ? { ...layout, root: "/pinory", runtime: "/pinory/runtime", home: workHome, agent: `${workHome}/.pi`,
    runtimeHome: workHome, cache: `${workHome}/cache`, state: `${workHome}/.pi/pinory`, logs: `${workHome}/logs`,
  } : layout;
  const workerEnv = virtual ? createMappedExtensionEnvironment(mappedLayout, sourceEnvironment, pathMapper, {
    platform: sandboxLayout(backend).runtimePlatform ?? process.platform, arch,
    executable: sandboxLayout(backend).nodeExecutable
  }, extensionEnvironment) : { ...env!, ...extensionEnvironment };
  // Native backends use the same environment and mounts, without requiring an interpreter.
  if (!options.environment && !/\{(?:platform|arch|exe)\}/.test(options.command) && !runtimeLanguageForCommand(options.command)) {
    const executable = options.command.startsWith(".") ? packagePath(packageRoot, options.command) : options.command;
    const usingDependency = Boolean(dependency && [executable, ...options.args ?? [], ...Object.values(requested)]
      .some(value => isAbsolute(value) && pathMapper.mapPath(value, "either", "execution")?.startsWith(dependency.mount.target + "/")));
    if (usingDependency) dependency?.ensure();
    return createPlan({ backend, executable: mapValue(executable), args, cwd, env: workerEnv,
      authorization: baseAuthorization, constraints: { ...constraints, runner: backend },
      dependencyUses: usingDependency && storeUse ? [storeUse] : undefined,
      readOnlyMounts: usingDependency && dependencyStorageMount ? [...readOnlyMounts, dependencyStorageMount] : readOnlyMounts,
      writableMounts: [...access.writableMounts] });
  }
  dependency?.ensure(true);
  const preparation = { ...baseAuthorization, result: { ...baseAuthorization.result, snapshot: { ...baseAuthorization.result.snapshot,
    effectiveConstraints: { ...constraints, runner: backend, timeoutMs: constraints.timeoutMs ?? 300000, allowedEnvironment: Object.keys(workerEnv) } } } };
  let preparationAttempt = 0;
  let runtimeStorage: "shared" | "extension" = virtual && options.extensionId ? "extension" : "shared";
  let dependencyUses: readonly DependencyUse[] | undefined;
  // Each approval applies only to this caller, component and network scope.
  const authorizedDependencies = new Map<string, boolean>();
  const runPreparation = async (authorization: AuthorizedExecution, directories: readonly string[] = [],
    allowDependencyInstall = false, mutate?: string, report?: (progress: PreparationProgress) => void) => {
    // A concurrent installer may have already satisfied this request. Recheck
    // read-only first so joining it does not invalidate the first launch plan.
    let joined = false;
    for (;;) {
      options.signal?.throwIfAborted();
      let pending: Promise<void> | undefined;
      for (const slot of dependencySlots.values()) {
        pending = pendingDependencyChange(slot, options.signal);
        if (pending) break;
      }
      if (!pending) break;
      await pending;
      joined = true;
    }
    const attempt = ++preparationAttempt, startedAt = performance.now();
    const execute = async (write: string | undefined, install: boolean) => {
      const uses = Array.from(dependencySlots, ([language, slot]) => ({ language, use: captureDependencyUse(slot) }));
      dependencyUses = [...(storeUse ? [storeUse] : []), ...uses.map(({ use }) => use)];
      let completed = false;
      try {
        const result = await prepare(authorization, directories, install, write, report,
          [...(storeUse ? [storeUse] : []), ...uses.filter(({ language }) => language !== write).map(({ use }) => use)]);
        completed = !result.timedOut && result.code === 0;
        return result;
      } finally {
        if (!completed && write && !virtual && dependency) {
          try {
            const root = dependency.localDirectory();
            if (root) await recoverInterruptedDependencies(root, { language: write, runtimeHome: layout.runtimeHome });
          } catch (error) { console.warn("[Pinory] interrupted dependency cleanup failed", error); }
        }
      }
    };
    try {
      const slot = mutate && dependencySlots.get(mutate);
      if (mutate && !slot) throw new Error("Dependency preparation requires an assigned extension storage slot");
      if (joined && (mutate || allowDependencyInstall)) {
        const probe = await execute(undefined, false);
        if (!probe.code || probe.timedOut) return probe;
        // A finished competing installer may have failed or prepared another
        // language. Never turn the probe into a broader permission grant.
        const failure = preparationFailure(probe.stderr);
        if (failure?.language !== mutate) return probe;
        if (failure?.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED") {
          const key = (failure.stage === "runtime-install" ? "runtime:" : "package:") + (mutate ?? "");
          const network = authorizedDependencies.get(key);
          if (!allowDependencyInstall || network === undefined || (!network && failure.networkRequired !== false)) return probe;
        } else if (failure?.code !== "EXTENSION_DEPENDENCY_MUTATION_REQUIRED") return probe;
      }
      const perform = () => execute(mutate, allowDependencyInstall);
      const commit = () => slot ? changeExtensionDependencies(slot, perform) : perform();
      return dependency && (mutate || allowDependencyInstall) ? await dependency.publish(commit, options.signal) : await commit();
    }
    finally { options.onPreparationTiming?.(`runner-attempt-${attempt}`, performance.now() - startedAt); }
  };
  const prepare = (authorization: AuthorizedExecution, directories: readonly string[] = [],
    allowDependencyInstall = false, mutate?: string, report?: (progress: PreparationProgress) => void, retained: readonly DependencyUse[] = []) => {
    const writeStore = dependency?.writablePreparation(allowDependencyInstall || !!mutate);
    const installerMounts = allowDependencyInstall && backend === "container"
      ? planNodeInstallerCacheMounts(runtimeDir, options.environment, extensionDependencyStorage(runtimeDir)) : [];
    const runtimeComponents = new Set(directories.map(directory => directory.split("/")[0]));
    const assets = planRuntimeAssetMounts(runtimeDir, backend, directories.length
      ? [...(existsSync(runtimeDir) ? readdirSync(runtimeDir, { withFileTypes: true }).filter(item => item.isDirectory() && !runtimeComponents.has(item.name))
        .map(item => ({ directory: item.name, access: "read" as const })) : []), ...directories.map(directory => ({ directory, access: "write" as const }))]
      : [{ directory: "", access: "read" }]);
    return new ExecutionRunner(getSecurityRuntime(options.projectDir).broker).run({
      executable: sandboxLayout(backend).nodeExecutable,
      arguments: [virtual ? "/pinory/sdk/runtime-worker.mjs" : join(resourcesDir, "extension-runtime", "runtime-worker.mjs")],
      cwd, env: workerEnv, authorization, signal: options.signal,
      // Use the authorization for this preparation attempt. The first
      // attempt uses the normal execution authorization; after the host has
      // approved runtime or dependency installation, that authorization also
      // carries the short-lived network permission needed by the installer.
      constraints: authorization.result.snapshot.effectiveConstraints,
      dependencyUses: retained,
      onData: report && preparationProgressReader(report),
      stdin: JSON.stringify({ environment: options.environment ? { ...options.environment, executable: options.environment.executable ? mapValue(options.environment.executable) : undefined } : undefined,
        reportProgress: Boolean(report),
        command: mapValue(options.command), args, allowDependencyInstall, allowDependencyMutation: mutate ?? false, runtimeStorage,
        offline: options.offline === true,
        policy: !options.offline && (allowDependencyInstall || directories.length > 0) ? sourceSettings().effective : undefined,
        // Proxy credentials are supplied only to the ephemeral runtime installer.
        // They do not become part of the prepared extension's process environment.
        runtimeDownloadProxy: runtimeProxyEnvironment(),
        packageRoot: mappedPackage, dataRoot: mappedData, dependencyRoot,
        packageHash, dependencyInputsHash, nodePackageMode: options.nodePackageMode,
        layout: mappedLayout, env: workerEnv, allowInstall: directories.length > 0 }),
      readOnlyMounts: [...sdkMounts,
        ...access.readOnlyMounts, packageMount, ...assets.readOnlyMounts, ...installerMounts,
        ...(!writeStore && dependencyStorageMount ? [dependencyStorageMount] : [])],
      writableMounts: [...access.writableMounts, ...assets.writableMounts,
        ...(writeStore && dependencyStorageMount ? [dependencyStorageMount] : [])]
    });
  };
  let activeAuthorization: AuthorizedExecution = preparation;
  const runtimeDirectories = new Set<string>();
  let lastProgress: PreparationProgress | undefined;
  const reportFailure = async (detail: string, timedOut = false, approval = false) => {
    if (!options.extensionId || options.signal?.aborted) return;
    const shortage = preparationFailure(detail).missingBytes;
    const missingBytes = typeof shortage === "number" && Number.isSafeInteger(shortage) && shortage > 0 ? shortage : undefined;
    const reason = timedOut ? "timeout" : missingBytes || /ENOSPC|EDQUOT|no space left|disk full|Errno 28/i.test(detail) ? "storage"
      : approval ? "approval" : lastProgress?.stage === "packages" || lastProgress?.stage === "runtime" || lastProgress?.stage === "lock-mismatch" ? "download" : "install";
    await dependencyPreparationFailed(options.projectDir, extensionKind, options.extensionId, reason, {
      target: options.preparationTarget, missingBytes, progress: lastProgress?.stage === "lock-mismatch" ? lastProgress : undefined
    });
  };
  const stage = async <T>(phase: DependencyPhase, action: (report?: (progress: PreparationProgress) => void) => Promise<T>) => {
    if (!options.extensionId) return action();
    lastProgress = undefined;
    try {
      return await withDependencyPreparation(options.projectDir, extensionKind, options.extensionId, phase, report =>
        action(progress => { lastProgress = progress; report(progress); }));
    } catch (error) {
      await reportFailure(String(error), false, phase === "approval");
      throw error;
    }
  };
  let result = await runPreparation(activeAuthorization);
  const maxPreparationRetries = 4 + Object.keys(options.environment?.subprocesses ?? {}).length;
  for (let attempt = 0; attempt < maxPreparationRetries && result.code !== 0 && !result.timedOut; attempt++) {
    const failure = preparationFailure(result.stderr);
    if (options.offline && (failure.code === "RUNTIME_INSTALLATION_REQUIRED" || failure.stage === "runtime-install" || failure.networkRequired))
      throw new Error(`离线导入缺少 ${failure.language ?? options.command} 运行时或依赖，请先准备对应版本后重试。${failure.message ?? ""}`);
    if (failure.code === "RUNTIME_INSTALLATION_REQUIRED" && !runtimeDirectories.has(failure.directory ?? "")
      && /^[a-z][a-z0-9-]{0,31}(?:\/[A-Za-z0-9_.-]+)*$/.test(failure.directory ?? "")) {
      if (options.extensionId && runtimeStorage === "shared"
        && !sharedRuntimeInstallationAvailable(options.projectDir, [failure.directory!], activeAuthorization)) {
        runtimeStorage = "extension";
        result = await runPreparation(activeAuthorization, [], authorizedDependencies.size > 0);
        continue;
      }
      activeAuthorization = await stage("approval", () => authorizeRuntimePreparation(options.projectDir, [failure.directory!], activeAuthorization, options.signal));
      runtimeDirectories.add(failure.directory!);
      result = await stage("online", report => runPreparation(activeAuthorization, [...runtimeDirectories], authorizedDependencies.size > 0, undefined, report));
      continue;
    }
    const privateRuntime = failure.stage === "runtime-install";
    const authorizationKey = `${privateRuntime ? "runtime" : "package"}:${failure.language ?? ""}`;
    if (failure.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" && !authorizedDependencies.has(authorizationKey) && options.extensionId
      && (privateRuntime || failure.language && dependencySlots.has(failure.language))) {
      const id = options.extensionId;
      activeAuthorization = await stage("approval", () => authorizeDependencyInstallation(options.projectDir, activeAuthorization,
        { kind: extensionKind, id, networkRequired: failure.networkRequired }, options.signal));
      authorizedDependencies.set(authorizationKey, failure.networkRequired !== false);
      // Authorizing a private runtime download covers the same extension
      // directory and network scope as its lock-file install. Admit the
      // corresponding slot in this attempt so Python need not launch twice.
      const language = failure.language;
      const mutate = language && dependencySlots.has(language) ? language : undefined;
      if (privateRuntime && mutate && failure.networkRequired !== false)
        authorizedDependencies.set(`package:${mutate}`, true);
      result = await stage(failure.networkRequired === false ? "offline" : "online",
        report => runPreparation(activeAuthorization, [...runtimeDirectories], true, mutate, report));
      continue;
    }
    if (failure.code === "EXTENSION_DEPENDENCY_MUTATION_REQUIRED" && failure.language && dependencySlots.has(failure.language)) {
      result = await runPreparation(activeAuthorization, [...runtimeDirectories],
        authorizedDependencies.has(authorizationKey), failure.language);
      continue;
    }
    break;
  }
  if (result.code !== 0 || result.timedOut) {
    if (authorizedDependencies.size || runtimeDirectories.size) await reportFailure(result.stderr, result.timedOut);
    throw formatPreparationFailure(options.command, result.stderr, result.timedOut);
  }
  const prepared = JSON.parse(result.stdout.slice(result.stdout.lastIndexOf("\n") + 1)) as { executable: string; args: string[]; cwd: string; packageRoot?: string; dependencyModulesRoot?: string; packageFingerprint?: string; env: Record<string, string>; preparationStages?: Array<{ stage: string; durationMs: number }> };
  if (extensionKind === "app" && options.extensionId && options.preparationTarget)
    appEnvironmentPrepared(options.projectDir, options.extensionId, options.preparationTarget);
  for (const timing of prepared.preparationStages ?? []) options.onPreparationTiming?.(timing.stage, timing.durationMs);
  const copiedNodePackage = options.environment?.language === "node" && options.environment.dependencies;
  // Node's ESM resolver uses the executing file's location, so a managed dependency installation
  // runs the private package copy; NODE_PATH would silently resolve the wrong dependency tree.
  const preparedDependencyModulesRoot = prepared.dependencyModulesRoot
    ? virtual ? dependencyStorageMapper.requirePath(prepared.dependencyModulesRoot, "execution", "host") : prepared.dependencyModulesRoot
    : undefined;
  const preparedPackageRoot = copiedNodePackage && prepared.packageRoot
    ? virtual ? dependencyStorageMapper.requirePath(prepared.packageRoot, "execution", "host") : prepared.packageRoot
    : undefined;
  // The paths returned in PINORY_DATA_DIRS and PINORY_* runtime variables must
  // remain mounted at those same targets when the prepared command is launched.
  // Module resolution follows the absolute prepared entry, not process.cwd().
  // Dependency preparation must never change the base of business file paths.
  return createPlan({ backend, ...prepared, cwd,
    preparedPackageRoot, preparedDependencyModulesRoot, preparedPackageFingerprint: prepared.packageFingerprint, dependencyUses,
    authorization: baseAuthorization, constraints: { ...constraints, runner: backend },
    readOnlyMounts: [...sdkMounts, ...access.readOnlyMounts, packageMount,
      ...(dependencyStorageMount ? [dependencyStorageMount] : []),
      ...(existsSync(runtimeDir) ? [runtimeMount] : [])],
    writableMounts: [...access.writableMounts] });
}

function createPlan(value: {
  backend: RunnerBackend; executable: string; args?: string[]; cwd?: string;
  preparedPackageRoot?: string;
  preparedDependencyModulesRoot?: string; env: Record<string, string>;
  preparedPackageFingerprint?: string;
  dependencyUses?: readonly DependencyUse[];
  authorization: AuthorizedExecution; constraints: ExecutionConstraints;
  readOnlyMounts: Array<{ source: string; target: string }>;
  writableMounts: Array<{ source: string; target: string }>;
}): ExtensionExecutionPlan {
  return Object.freeze({ backend: value.backend, executable: value.executable, args: Object.freeze([...(value.args ?? [])]),
    cwd: value.cwd ?? ".",
    ...(value.preparedPackageRoot ? { preparedPackageRoot: value.preparedPackageRoot } : {}),
    ...(value.preparedDependencyModulesRoot ? { preparedDependencyModulesRoot: value.preparedDependencyModulesRoot } : {}),
    ...(value.preparedPackageFingerprint ? { preparedPackageFingerprint: value.preparedPackageFingerprint } : {}),
    ...(value.dependencyUses?.length ? { dependencyUses: Object.freeze([...value.dependencyUses]) } : {}),
    env: Object.freeze({ ...value.env }), authorization: value.authorization,
    constraints: Object.freeze({ ...value.constraints }),
    readOnlyMounts: Object.freeze(value.readOnlyMounts.map(mount => Object.freeze({ ...mount }))),
    writableMounts: Object.freeze(value.writableMounts.map(mount => Object.freeze({ ...mount }))) });
}

function preparationFailure(stderr: string): {
  code?: string; directory?: string; networkRequired?: boolean; language?: string; stage?: string; message?: string; missingBytes?: unknown;
} {
  try { return JSON.parse(stderr.trim()) ?? {}; } catch { return {}; }
}

function formatPreparationFailure(command: string, stderr: string, timedOut: boolean): Error {
  const failure = preparationFailure(stderr);
  const detail = failure.message ?? (stderr.trim() || "preparation timed out");
  const error = (message: string) => {
    const result = new Error(message);
    Object.defineProperties(result, {
      ...(failure.code ? { code: { value: failure.code, enumerable: true } } : {}),
      stage: { value: failure.stage ?? "runtime", enumerable: true },
      ...(timedOut ? { timedOut: { value: true, enumerable: true } } : {})
    });
    return result;
  };
  if (failure.code === "EXTENSION_DEPENDENCY_INSTALL_FAILED" || failure.code === "EXTENSION_RUNTIME_INSTALL_FAILED") {
    const subject = failure.code === "EXTENSION_RUNTIME_INSTALL_FAILED" ? "扩展运行环境" : "扩展依赖";
    if (/Temporary failure in name resolution|Name or service not known|\b(?:EAI_AGAIN|ENOTFOUND)\b/i.test(detail))
      return error(`${subject}准备失败（${command}）：沙箱内 DNS 无法解析下载源。请检查隔离环境的 DNS/网络，或提供当前平台的离线资产。原始错误：${detail}`);
    if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|Network is unreachable/i.test(detail))
      return error(`${subject}准备失败（${command}）：沙箱无法连接下载源。请检查隔离环境网络和目标服务。原始错误：${detail}`);
    return error(`${subject}准备失败（${failure.stage ?? "dependency-install"}，${command}）：${detail}`);
  }
  return error(`扩展运行环境准备失败（${failure.stage ?? "runtime"}，${command}）：${detail}${timedOut ? "（已超时）" : ""}`);
}
