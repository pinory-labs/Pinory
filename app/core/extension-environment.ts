import { fileMountTarget, packageMountTarget } from "./security/sandbox/mount-identity.ts";
import { extensionSdkMounts } from "./security/sandbox/sdk-mounts.ts";
import { sandboxLayout } from "./security/sandbox/registry.ts";
import { planRuntimeAssetMounts } from "./security/sandbox/runtime-mounts.ts";
import { executionProjectPath } from "./security/sandbox/environment.ts";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { authorizeDependencyInstallation, authorizeRuntimeInstallation } from "./runtime-installation.ts";
import { isAbsolute, join } from "node:path";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packagePath, resolveDependencyLockFile } from "../../resources/extension-runtime/runtime-manager.mjs";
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
import { workspaceAccess } from "./workspace-access.ts";
import { extensionDataStorageSource } from "./security/sandbox/extension-data-storage.ts";
import { extensionDependencyStorage } from "./security/sandbox/filesystem-capabilities.ts";
import { planNodeInstallerCacheMounts } from "./security/sandbox/installer-cache.ts";
import { hashExtensionPackage, hashNodeDependencyInputs } from "../../resources/extension-runtime/package-fingerprint.mjs";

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
  env: Readonly<Record<string, string>>;
  authorization: AuthorizedExecution;
  constraints: Readonly<ExecutionConstraints>;
  readOnlyMounts: readonly { source: string; target: string }[];
  writableMounts: readonly { source: string; target: string }[];
}>;

/** Resolve the platform lock for a managed Node package without guessing dependencies. */
export function nodeExtensionEnvironment(packageRoot: string, platform = process.platform, arch = process.arch): RuntimeEnvironmentDeclaration {
  const manifest = join(packageRoot, "package.json");
  if (!existsSync(manifest)) return { language: "node" };
  const value = JSON.parse(readFileSync(manifest, "utf8")) as { dependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown> };
  if (!Object.keys(value.dependencies ?? {}).length && !Object.keys(value.optionalDependencies ?? {}).length) return { language: "node" };
  if (!existsSync(join(packageRoot, "package-lock.json")))
    throw new Error("严格隔离的 Node 扩展声明了依赖，但缺少 package-lock.json；请在扩展包中提供锁文件");
  return { language: "node", dependencies: { lockFiles: { [`${platform}-${arch}`]: "package-lock.json" } } };
}

type PreparedWorkerPackage = { packageRoot: string; dependencyModulesRoot?: string; packageFingerprint?: string;
  preparationStages?: Array<{ stage: string; durationMs: number }>; invalidate?: () => void };
// Receipts only: no authorization, environment, connection or process survives
// in this registry. Supervisor verifies the backing files on every Worker launch.
type PreparedWorkerPackageEntry = { ready?: PreparedWorkerPackage; preparing?: Promise<PreparedWorkerPackage> };
const preparedWorkerPackages = new Map<string, PreparedWorkerPackageEntry>();
const MAX_PREPARED_WORKER_PACKAGES = 128;
function preparedPackageInvalidator(key: string, entry: PreparedWorkerPackageEntry) {
  // Keep caller authorization and startup options out of the retained closure.
  return () => { if (preparedWorkerPackages.get(key) === entry) preparedWorkerPackages.delete(key); };
}

/** Prepare an extension's dependencies through the same Runner used for execution. */
export async function prepareExtensionPackageForLinuxWorker(options: {
  projectDir: string; extensionId: string; extensionKind: RuntimeResourceKind; agentDir?: string; packageRoot: string;
  authorization: AuthorizedExecution; signal?: AbortSignal;
}): Promise<PreparedWorkerPackage> {
  const environment = nodeExtensionEnvironment(options.packageRoot, "linux", process.arch);
  if (!environment.dependencies) return { packageRoot: options.packageRoot };
  const startedAt = performance.now();
  const [packageHash, dependencyInputsHash] = await Promise.all([hashExtensionPackage(options.packageRoot),
    hashNodeDependencyInputs(options.packageRoot, resolveDependencyLockFile(environment.dependencies.lockFiles, "linux", process.arch))]);
  const fingerprintMs = performance.now() - startedAt;
  const backend = resolveBackend(options.authorization.result.snapshot.effectiveConstraints.runner ?? "restricted-local",
    options.authorization.result.snapshot.effectiveConstraints, options.projectDir);
  const runtime = resolveRuntimeInstallation(runtimeDir, "node", "linux", process.arch);
  const executableStat = runtime ? statSync(runtime.executable) : undefined;
  const key = backend === "container" && !options.signal ? JSON.stringify([
    pathKey(options.projectDir), pathKey(options.packageRoot), options.extensionKind, options.extensionId, options.agentDir,
    backend, process.arch, packageHash, dependencyInputsHash, runtime?.executable, runtime?.version,
    executableStat?.size, executableStat?.mtimeMs, executableStat?.ctimeMs
  ]) : undefined;
  const existing = key ? preparedWorkerPackages.get(key) : undefined;
  if (existing) {
    preparedWorkerPackages.delete(key!); preparedWorkerPackages.set(key!, existing);
    const result = existing.ready ?? await existing.preparing!;
    return { ...result, preparationStages: [{ stage: "package-fingerprints", durationMs: fingerprintMs },
      { stage: "prepared-artifact-reuse", durationMs: performance.now() - startedAt - fingerprintMs }] };
  }
  const entry: PreparedWorkerPackageEntry = {};
  const prepare = async (): Promise<PreparedWorkerPackage> => {
    const preparationStages: Array<{ stage: string; durationMs: number }> = [{ stage: "package-fingerprints", durationMs: fingerprintMs }];
    const plan = await prepareExtensionCommand({ ...options, command: "node", args: ["-e", ""], environment, nodePackageMode: "module",
      packageFingerprints: { packageHash, dependencyInputsHash }, onPreparationTiming: (stage, durationMs) => preparationStages.push({ stage, durationMs }) });
    if (key && !/^[a-f0-9]{64}$/.test(plan.preparedPackageFingerprint ?? "")) throw new Error("Prepared Node package is missing its readiness receipt");
    // Import the prepared source generation together with its dependencies;
    // the original host node_modules must not shadow target-platform modules.
    return { packageRoot: plan.preparedPackageRoot ?? options.packageRoot, preparationStages,
      packageFingerprint: plan.preparedPackageFingerprint,
      ...(plan.preparedDependencyModulesRoot ? { dependencyModulesRoot: plan.preparedDependencyModulesRoot } : {}),
      ...(key ? { invalidate: preparedPackageInvalidator(key, entry) } : {}) };
  };
  const preparing = prepare();
  entry.preparing = preparing;
  if (key) {
    preparedWorkerPackages.set(key, entry);
    if (preparedWorkerPackages.size > MAX_PREPARED_WORKER_PACKAGES) preparedWorkerPackages.delete(preparedWorkerPackages.keys().next().value!);
  }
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
    constraints, authorization, ...overrides };
}

function pinExecutionBackend(authorization: AuthorizedExecution, constraints: ExecutionConstraints, backend: RunnerBackend): AuthorizedExecution {
  const pinned = { ...constraints, runner: backend };
  return { ...authorization, result: { ...authorization.result,
    snapshot: { ...authorization.result.snapshot, effectiveConstraints: pinned } } };
}

/** Preparation uses the selected execution backend, never a fallback to host execution. */
export async function prepareExtensionCommand(options: {
  projectDir: string; extensionId?: string; extensionKind?: RuntimeResourceKind; agentDir?: string; packageRoot?: string;
  command: string; args?: string[]; cwd?: string; env?: Record<string, string>;
  environment?: RuntimeEnvironmentDeclaration; authorization: AuthorizedExecution; signal?: AbortSignal;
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
  const sharedMounts = virtual ? workspaceAccess.mounts(options.projectDir) : [];
  const sharedReadOnlyMounts = sharedMounts.filter(mount => mount.access === "read").map(({ source, target }) => ({ source, target }));
  const sharedWritableMounts = sharedMounts.filter(mount => mount.access === "write").map(({ source, target }) => ({ source, target }));
  const packageMount = { source: packageRoot, target: virtual ? extensionKind === "skill" || !options.extensionId
      ? fileMountTarget(packageRoot, options.projectDir, mappedProjectDir) ?? packageMountTarget(packageRoot)
      : packageMountTarget(packageRoot) : packageRoot };
  const runtimeMount = { source: runtimeDir, target: virtual ? "/pinory/runtime" : runtimeDir };
  const mappedData = access.data.default;
  const dependencyRoot = mappedData ? `${mappedData.replace(/\/$/, "")}/dependencies` : undefined;
  const privateDependencyStorage = virtual && Boolean(options.extensionId && data.default)
    && extensionDependencyStorage(data.default ?? options.projectDir) === "private-linux-volume";
  const dependencyStorageMount = privateDependencyStorage && options.extensionId && dependencyRoot
    ? { source: extensionDataStorageSource(options.extensionId, extensionKind), target: dependencyRoot }
    : undefined;
  const commandMounts = [...access.readOnlyMounts, ...access.writableMounts, ...sdkMounts,
    ...sharedMounts.map(({ source, target }) => ({ source, target })), packageMount, runtimeMount];
  const extensionEnvironment = options.extensionId ? {
    ...extensionDataEnvironment(options.extensionId, extensionKind, access.data),
    PINORY_PROJECT_DIR: mappedProjectDir ?? ""
  } : {};
  const pathMapper = new ExecutionPathMapper(sandboxFilesystem, commandMounts);
  // The backing store is a Supervisor mount source, not a host filesystem path.
  // Keep it out of cwd authorization and caller-visible path/environment mapping.
  const dependencyStorageMapper = dependencyStorageMount
    ? new ExecutionPathMapper(sandboxFilesystem, [dependencyStorageMount]) : pathMapper;
  const mapValue = (value: string) => isAbsolute(value) ? pathMapper.requirePath(value, "either", "execution") : value;
  const args = options.args?.map(mapValue);
  const readOnlyMounts = [...sdkMounts, packageMount, ...(existsSync(runtimeDir) ? [runtimeMount] : [])];
  const mappedPackage = pathMapper.requirePath(packageRoot, "host", "execution");
  const fingerprintStartedAt = performance.now();
  const [packageHash, dependencyInputsHash] = options.packageFingerprints
    ? [options.packageFingerprints.packageHash, options.packageFingerprints.dependencyInputsHash]
    : options.environment?.language === "node" && options.environment.dependencies
    ? await Promise.all([hashExtensionPackage(packageRoot), hashNodeDependencyInputs(packageRoot,
      resolveDependencyLockFile(options.environment.dependencies.lockFiles, sandboxLayout(backend).runtimePlatform ?? process.platform, process.arch))])
    : [];
  if (!options.packageFingerprints && options.environment?.language === "node" && options.environment.dependencies)
    options.onPreparationTiming?.("package-fingerprints", performance.now() - fingerprintStartedAt);
  const workHome = mappedData ? `${mappedData}/runtime-home` : "/tmp/pinory-preparation";
  const mappedLayout = virtual ? { ...layout, root: "/pinory", runtime: "/pinory/runtime", home: workHome, agent: `${workHome}/.pi`,
    runtimeHome: workHome, cache: `${workHome}/cache`, state: `${workHome}/.pi/pinory`, logs: `${workHome}/logs`,
  } : layout;
  const workerEnv = virtual ? createMappedExtensionEnvironment(mappedLayout, sourceEnvironment, pathMapper, {
    platform: sandboxLayout(backend).runtimePlatform ?? process.platform, arch: process.arch,
    executable: sandboxLayout(backend).nodeExecutable
  }, extensionEnvironment) : { ...env!, ...extensionEnvironment };
  // Native backends use the same environment and mounts, without requiring an interpreter.
  if (!options.environment && !/\{(?:platform|arch|exe)\}/.test(options.command) && !/^(?:node|python|python3|go|cargo|rustc|rustdoc)(?:\.exe)?$/.test(options.command)) {
    const executable = options.command.startsWith(".") ? packagePath(packageRoot, options.command) : options.command;
    return createPlan({ backend, executable: mapValue(executable), args, cwd, env: workerEnv,
      authorization: baseAuthorization, constraints: { ...constraints, runner: backend }, readOnlyMounts: [...readOnlyMounts, ...sharedReadOnlyMounts],
      writableMounts: [...sharedWritableMounts, ...access.writableMounts] });
  }
  const preparation = { ...baseAuthorization, result: { ...baseAuthorization.result, snapshot: { ...baseAuthorization.result.snapshot,
    effectiveConstraints: { ...constraints, runner: backend, timeoutMs: constraints.timeoutMs ?? 300000, allowedEnvironment: Object.keys(workerEnv) } } } };
  let preparationAttempt = 0;
  const runPreparation = async (authorization: AuthorizedExecution, directories: readonly string[] = [], allowDependencyInstall = false) => {
    const attempt = ++preparationAttempt, startedAt = performance.now();
    try { return await prepare(authorization, directories, allowDependencyInstall); }
    finally { options.onPreparationTiming?.(`runner-attempt-${attempt}`, performance.now() - startedAt); }
  };
  const prepare = (authorization: AuthorizedExecution, directories: readonly string[] = [], allowDependencyInstall = false) => {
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
      stdin: JSON.stringify({ environment: options.environment ? { ...options.environment, executable: options.environment.executable ? mapValue(options.environment.executable) : undefined } : undefined,
        command: mapValue(options.command), args, allowDependencyInstall,
        packageRoot: mappedPackage, dataRoot: mappedData, dependencyRoot,
        packageHash, dependencyInputsHash, nodePackageMode: options.nodePackageMode,
        layout: mappedLayout, env: workerEnv, allowInstall: directories.length > 0 }),
      readOnlyMounts: [...sdkMounts,
        ...access.readOnlyMounts, ...sharedReadOnlyMounts, packageMount, ...assets.readOnlyMounts, ...installerMounts],
      writableMounts: [...sharedWritableMounts, ...access.writableMounts, ...assets.writableMounts,
        ...(dependencyStorageMount ? [dependencyStorageMount] : [])]
    });
  };
  let activeAuthorization: AuthorizedExecution = preparation;
  const runtimeDirectories = new Set<string>();
  let dependencyAuthorized = false;
  let result = await runPreparation(activeAuthorization);
  for (let attempt = 0; attempt < 3 && result.code !== 0 && !result.timedOut; attempt++) {
    let failure: { code?: string; directory?: string; networkRequired?: boolean; stage?: string; message?: string } = {};
    try { failure = JSON.parse(result.stderr.trim()); } catch { /* Ordinary errors are reported below. */ }
    if (failure.code === "RUNTIME_INSTALLATION_REQUIRED" && !runtimeDirectories.has(failure.directory ?? "")
      && /^[a-z][a-z0-9-]{0,31}(?:\/[A-Za-z0-9_.-]+)*$/.test(failure.directory ?? "")) {
      const installation = await authorizeRuntimeInstallation(options.projectDir, [failure.directory!], activeAuthorization, options.signal);
      activeAuthorization = { ...installation, result: { ...installation.result, snapshot: { ...installation.result.snapshot,
        // Runtime installation is a host-managed preparation step. Keep the
        // original execution boundary, but carry only the separately approved
        // transient download access into this preparation Worker. The command
        // returned below still uses baseAuthorization and therefore does not
        // retain the installer's network grant.
        effectiveConstraints: { ...preparation.result.snapshot.effectiveConstraints,
          ...(installation.result.snapshot.effectiveConstraints.network
            ? { network: installation.result.snapshot.effectiveConstraints.network } : {}) } } } };
      runtimeDirectories.add(failure.directory!);
      result = await runPreparation(activeAuthorization, [...runtimeDirectories], dependencyAuthorized);
      continue;
    }
    if (failure.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" && !dependencyAuthorized && options.extensionId) {
      if (failure.networkRequired !== false) {
        activeAuthorization = await authorizeDependencyInstallation(options.projectDir, activeAuthorization,
          { kind: extensionKind, id: options.extensionId }, options.signal);
      }
      dependencyAuthorized = true;
      result = await runPreparation(activeAuthorization, [...runtimeDirectories], true);
      continue;
    }
    break;
  }
  if (result.code !== 0 || result.timedOut) throw formatPreparationFailure(options.command, result.stderr, result.timedOut);
  const prepared = JSON.parse(result.stdout) as { executable: string; args: string[]; cwd: string; packageRoot?: string; dependencyModulesRoot?: string; packageFingerprint?: string; env: Record<string, string>; preparationStages?: Array<{ stage: string; durationMs: number }> };
  for (const timing of prepared.preparationStages ?? []) options.onPreparationTiming?.(timing.stage, timing.durationMs);
  const copiedNodePackage = options.environment?.language === "node" && options.environment.dependencies;
  // Node's ESM resolver uses the executing file's location, so a managed dependency installation
  // runs the private package copy; NODE_PATH would silently resolve the wrong dependency tree.
  const hostCwd = virtual ? pathMapper.requirePath(prepared.cwd, "execution", "host") : prepared.cwd;
  const preparedDependencyModulesRoot = prepared.dependencyModulesRoot
    ? virtual ? dependencyStorageMapper.requirePath(prepared.dependencyModulesRoot, "execution", "host") : prepared.dependencyModulesRoot
    : undefined;
  const preparedPackageRoot = copiedNodePackage && prepared.packageRoot
    ? virtual ? dependencyStorageMapper.requirePath(prepared.packageRoot, "execution", "host") : prepared.packageRoot
    : undefined;
  // The paths returned in PINORY_DATA_DIRS and PINORY_* runtime variables must
  // remain mounted at those same targets when the prepared command is launched.
  return createPlan({ backend, ...prepared, cwd: copiedNodePackage ? hostCwd : cwd,
    preparedPackageRoot, preparedDependencyModulesRoot, preparedPackageFingerprint: prepared.packageFingerprint,
    authorization: baseAuthorization, constraints: { ...constraints, runner: backend },
    readOnlyMounts: [...sdkMounts, ...access.readOnlyMounts, ...sharedReadOnlyMounts, packageMount,
      ...(dependencyStorageMount ? [dependencyStorageMount] : dependencyRoot && data.default && existsSync(join(data.default, "dependencies"))
        ? [{ source: join(data.default!, "dependencies"), target: dependencyRoot }] : []),
      ...(existsSync(runtimeDir) ? [runtimeMount] : [])],
    writableMounts: [...sharedWritableMounts, ...access.writableMounts] });
}

function createPlan(value: {
  backend: RunnerBackend; executable: string; args?: string[]; cwd?: string;
  preparedPackageRoot?: string;
  preparedDependencyModulesRoot?: string; env: Record<string, string>;
  preparedPackageFingerprint?: string;
  authorization: AuthorizedExecution; constraints: ExecutionConstraints;
  readOnlyMounts: Array<{ source: string; target: string }>;
  writableMounts: Array<{ source: string; target: string }>;
}): ExtensionExecutionPlan {
  return Object.freeze({ backend: value.backend, executable: value.executable, args: Object.freeze([...(value.args ?? [])]),
    cwd: value.cwd ?? ".",
    ...(value.preparedPackageRoot ? { preparedPackageRoot: value.preparedPackageRoot } : {}),
    ...(value.preparedDependencyModulesRoot ? { preparedDependencyModulesRoot: value.preparedDependencyModulesRoot } : {}),
    ...(value.preparedPackageFingerprint ? { preparedPackageFingerprint: value.preparedPackageFingerprint } : {}),
    env: Object.freeze({ ...value.env }), authorization: value.authorization,
    constraints: Object.freeze({ ...value.constraints }),
    readOnlyMounts: Object.freeze(value.readOnlyMounts.map(mount => Object.freeze({ ...mount }))),
    writableMounts: Object.freeze(value.writableMounts.map(mount => Object.freeze({ ...mount }))) });
}

function formatPreparationFailure(command: string, stderr: string, timedOut: boolean): Error {
  let failure: { message?: string; stage?: string; code?: string } = {};
  try { failure = JSON.parse(stderr.trim()); } catch { /* Use raw process output for non-JSON errors. */ }
  const detail = failure.message ?? (stderr.trim() || "preparation timed out");
  if (failure.code === "EXTENSION_DEPENDENCY_INSTALL_FAILED") {
    if (/Temporary failure in name resolution|Name or service not known|EAI_AGAIN|ENOTFOUND/i.test(detail))
      return new Error(`扩展依赖准备失败（${command}）：沙箱内 DNS 无法解析依赖源。请检查隔离环境的 DNS/网络，或在扩展包中提供当前平台的离线依赖。原始错误：${detail}`);
    if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|Network is unreachable/i.test(detail))
      return new Error(`扩展依赖准备失败（${command}）：沙箱无法连接依赖源。请检查隔离环境网络和目标服务。原始错误：${detail}`);
    return new Error(`扩展依赖准备失败（${failure.stage ?? "dependency-install"}，${command}）：${detail}`);
  }
  return new Error(`扩展运行环境准备失败（${failure.stage ?? "runtime"}，${command}）：${detail}${timedOut ? "（已超时）" : ""}`);
}
