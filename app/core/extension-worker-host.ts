import { sharedHostMethod } from "./extension-host-dispatch.ts";
import { sandboxLayout } from "./security/sandbox/registry.ts";
import { createFilePaths, extensionDataReferenceMounts } from "../../resources/extension-runtime/file-paths.ts";
import { planRuntimeAssetMounts } from "./security/sandbox/runtime-mounts.ts";
import { randomUUID } from "node:crypto";
import { retainExtensionReceiver } from "./extension-background.ts";
import { releaseExtensionLock } from "./extension-resource-locks.ts";
import { isAbsolute, relative, resolve } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { resolveExecutionContext, type ExecutionRequest } from "./execution-policy.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { createExtensionHostApi } from "./extension-host-api.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "./security/runner.ts";
import { RunnerWorker, planRunnerWorker } from "./security/worker-client.ts";
import { captureSecurityContext, currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "./security/context.ts";
import { ProjectExtensionWorker, type ExtensionWorkerClient } from "./extension-project-worker.ts";
import type { HostMcpConnection } from "./mcp-client.ts";
import { createMcpConnection } from "./mcp-client.ts";
import { createProjectPrincipal } from "./security/project-principal.ts";
import { extensionConfigState } from "./extension-discovery.ts";
import { findExtensionResource } from "./extension-index.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { isExecutionCapability } from "../shared/execution-capabilities.ts";
import { agentDir, runtimeDir } from "./paths.ts";
import { existsSync, statSync } from "node:fs";
import { createExtensionDataDirectories, planExtensionDataAccess } from "./extension-data-context.ts";
import { canAccessExecutionDirectory } from "./security/directory-access.ts";
import { withNativeSourceRevocationReply } from './system/docker-native-sources.ts';
import { extensionExecutionRequest, prepareExtensionCommand, prepareExtensionPackageForLinuxWorker } from "./extension-environment.ts";
import { extensionCommandPathMapper } from "./extension-worker-paths.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { readRuntimeEnvironment } from "./plugin-manifest.ts";
import { withLifecycleDeadline } from "./extension-lifecycle-timeout.ts";
import { markExtensionPackage } from "./extension-code.ts";
import { extensionDataStorageSource } from "./security/sandbox/extension-data-storage.ts";
import { extensionDependencyStorage } from "./security/sandbox/filesystem-capabilities.ts";
import { packagePath } from "../../resources/extension-runtime/runtime-manager.mjs";
import { parseSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
import { workspaceAccess } from './workspace-access.ts';
import { controlPlane } from './control-plane/index.ts';
import { connectionNativePath, connectionFileRequest } from './file-connection-execution.ts';
import { findFileConnection } from './file-connections.ts';
import { basename, dirname } from 'node:path';

export type ExtensionWorkerStartup = { backend: string; totalMs: number; dependencyPreparationMs: number; processStartMs: number; initializationMs: number;
  initializationStages?: Array<{ stage: string; durationMs: number }>;
  preparationStages?: Array<{ stage: string; durationMs: number }> };
export type ExtensionServiceWorker = { rpc: ExtensionWorkerClient; pid: number | undefined; startup?: ExtensionWorkerStartup; retain?: () => () => void; onclose?: (error?: Error) => void; start: () => Promise<{ idle?: boolean; tools?: import("./security/pi-runtime-worker.ts").IsolatedPiTool[];
  events?: import('../../resources/extension-runtime/pi-runtime-contract.ts').IsolatedPiEventDeclaration[];
  commands?: import('../../resources/extension-runtime/pi-runtime-contract.ts').IsolatedPiCommand[] } | void>; stop: (reason: "reload" | "shutdown", options?: { signal?: AbortSignal }) => Promise<void> };

export async function createExtensionServiceWorker(options: {
  extensionKind?: ExtensionKind; projectDir: string; pluginId: string; serviceId: string; entryPath: string; pluginPath: string;
  startName: string; stopName?: string; authorization?: AuthorizedExecution;
  piRuntimeEntries?: string[]; onPiUpdate?: (callId: string, update: unknown) => void;
  onPiContext?: (callId: string, operation: string, args: unknown[]) => Promise<unknown>;
  localModule?: boolean; managedModule?: boolean; boundary?: { dataScopes?: Array<"project" | "global" | "system"> };
  requestContext?: (id: string | undefined) => SecurityExecutionContext; onResourcesChanged?: (id: string) => Promise<void>;
  requestBodyChunk?: (id: string | undefined) => Promise<{ data?: string; done: boolean }>;
  cancelRequestBody?: (id: string | undefined) => Promise<void> | void;
  onRequestComplete?: (id: string, failed: boolean) => void; onRetiring?: () => void; onClose?: (error?: Error) => void;
  afterCurrentResponse?: (id: string, stop: () => Promise<void>) => void;
  retainContext?: (id: string, context: SecurityExecutionContext | undefined, kind?: "backend") => void;
}, retryPreparedPackage = true): Promise<ExtensionServiceWorker> {
  const { projectDir, pluginId, serviceId } = options;
  const startupStartedAt = performance.now();
  let dependencyPreparationMs = 0;
  const extensionKind = options.extensionKind ?? "plugin";
  const resource = findExtensionResource({ cwd: projectDir, agentDir, kind: extensionKind, id: pluginId, includeDisabled: true });
  if (!resource?.enabled || resource.error || pathKey(resource.path) !== pathKey(options.pluginPath)) throw new Error("Extension service is unavailable");
  const pluginManifest = resource.manifest;
  const installationScope = resource.scope;
  const effectiveDataScopes = options.boundary?.dataScopes ?? pluginManifest.dataScopes;
  // The package path is a host-verified installation identity.  Preserve that
  // identity while deriving the worker boundary so the mapped backend can
  // retain the package mount in the Supervisor policy.  Without this marker,
  // resolveExecutionContext deliberately clears packagePath (callers cannot
  // forge it), which leaves the Worker importing /pinory/packages/<id> without
  // the corresponding mount.
  const constraints = resolveExecutionContext(markExtensionPackage({ projectDir, extensionId: pluginId, extensionKind,
    extensionDataScopes: effectiveDataScopes, extensionInstallationScope: installationScope,
    constraints: { ...options.authorization?.result.snapshot.effectiveConstraints, cwd: undefined } }, options.pluginPath)).constraints!;
  if (!constraints.extensionStorage?.packagePath || pathKey(constraints.extensionStorage.packagePath) !== pathKey(options.pluginPath)) {
    throw new Error("Extension worker package boundary is unavailable");
  }
  const principal = options.authorization?.request.principal ?? createProjectPrincipal(projectDir);
  const lifecycleContext = captureSecurityContext({ projectDir, background: true });
  const chain = [...principal.chain, { kind: extensionKind, id: pluginId, label: pluginManifest.name }];
  const authorization = options.authorization ? { ...options.authorization,
    request: { ...options.authorization.request, constraints, principal: { ...principal, chain } },
    result: { ...options.authorization.result, snapshot: { ...options.authorization.result.snapshot,
      request: { ...options.authorization.result.snapshot.request, constraints, principal: { ...principal, chain } }, effectiveConstraints: constraints } }
  } : undefined;
  const managedModule = options.managedModule === true;
  if ((!options.localModule || managedModule) && !authorization) throw new Error("A managed extension worker requires lifecycle authorization");
  let cachedPackagePath: string | undefined;
  let cachedDependencyModulesPath: string | undefined;
  let preparedPackage: Awaited<ReturnType<typeof prepareExtensionPackageForLinuxWorker>> | undefined;
  let preparationStages: Array<{ stage: string; durationMs: number }> = [];
  const workerBackend = resolveBackend(constraints.runner ?? "restricted-local", constraints, projectDir);
  if ((managedModule || !options.localModule) && sandboxLayout(workerBackend).runtimePlatform === "linux" && statSync(options.pluginPath).isDirectory()) {
    const preparationStartedAt = performance.now();
    preparedPackage = await prepareExtensionPackageForLinuxWorker({ projectDir, extensionId: pluginId, extensionKind,
      packageRoot: options.pluginPath, authorization: authorization! });
    dependencyPreparationMs = performance.now() - preparationStartedAt;
    cachedPackagePath = preparedPackage.packageRoot;
    cachedDependencyModulesPath = preparedPackage.dependencyModulesRoot;
    preparationStages = preparedPackage.preparationStages ?? [];
  }
  const plan = options.localModule && !managedModule ? { executable: process.execPath, args: [], cwd: projectDir, mounts: [] as Array<{source:string;target:string}> ,
    writableMounts: [] as Array<{source:string;target:string}>, projectDir, pluginPath: options.pluginPath, backend: constraints.runner ?? "restricted-local" }
    : planRunnerWorker(projectDir, authorization!, options.pluginPath, cachedPackagePath, cachedDependencyModulesPath, preparedPackage?.packageFingerprint);
  const assignedData = createExtensionDataDirectories({ projectDir, extensionId: pluginId, extensionKind });
  const data = Object.freeze({
    ...(assignedData.globalDefaults ? { globalDefaults: assignedData.globalDefaults } : {}),
    ...(assignedData.systemDefaults ? { systemDefaults: assignedData.systemDefaults } : {}),
    ...Object.fromEntries((effectiveDataScopes ?? ["project"]).filter(scope => assignedData[scope]).map(scope => [scope, assignedData[scope]])),
    ...((effectiveDataScopes ?? ["project"]).some(scope => scope !== "system" && assignedData[scope])
      ? { default: assignedData[(effectiveDataScopes ?? ["project"]).find(scope => scope !== "system" && assignedData[scope])!] } : {})
  }) as typeof assignedData;
  const access = planExtensionDataAccess(data, plan.backend, projectDir, plan.projectDir);
  const privateDependencyStorage = sandboxLayout(plan.backend).filesystem === "mapped" && data.default
    && extensionDependencyStorage(data.default) === "private-linux-volume";
  const dependencyStorageMount = privateDependencyStorage && access.data.default
    ? { source: extensionDataStorageSource(pluginId, extensionKind), target: `${access.data.default.replace(/\/$/, "")}/dependencies` }
    : undefined;
  plan.mounts.push(...access.readOnlyMounts, ...(dependencyStorageMount ? [dependencyStorageMount] : []));
  if (managedModule && existsSync(runtimeDir)) plan.mounts.push(...planRuntimeAssetMounts(runtimeDir,
    plan.backend, [{ directory: "", access: "read" }], "/pinory/shared-runtime").readOnlyMounts);
  plan.writableMounts = access.writableMounts;
  const workerData = access.data;
  const filePathView = { projectDir, executionProjectDir: plan.projectDir,
    mounts: extensionDataReferenceMounts([...plan.mounts, ...plan.writableMounts], data, extensionKind, pluginId) };
  const filePaths = createFilePaths(filePathView);
  const baseHost = createExtensionHostApi({ extensionId: pluginId, cwd: projectDir, extensionKind });
  const children = new Map<string, ManagedExecutionProcess>();
  const connections = new Map<string, HostMcpConnection>();
  const resourceOwners = new Map<string, string>();
  const receiverLeases = new Set<string>();
  const dataLeases = new Map<string, string | undefined>();
  const subscriptions = new Map<string, { owner: string; stop: () => Promise<void> }>();
  const controller = new AbortController();
  let unregister: (() => void) | undefined;
  let worker: RunnerWorker | ProjectExtensionWorker;
  let cleanupPromise: Promise<void> | undefined;
  const nativeGrantReleases = new Map<string, () => void>();
  let nativeGrantRevoked = false;
  const bindNativeGrants = (authorization: AuthorizedExecution) => {
    const broker = getSecurityRuntime(projectDir).broker;
    for (const grant of authorization.result.snapshot.grants) {
      if (grant.effect !== 'allow' || !authorization.result.matchedRuleIds.includes(grant.id) || nativeGrantReleases.has(grant.id)) continue;
      const stop = () => {
        nativeGrantRevoked = true;
        const execution = worker instanceof RunnerWorker ? worker.nativeSources : undefined;
        void (execution?.onRevoke?.() ?? worker.close()).catch(error => console.warn('[Pinory] native authorization cleanup failed', error));
      };
      const unsubscribe = broker.onGrantRevoked(revoked => { if (revoked.id === grant.id) stop(); });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expire = () => {
        if (!grant.expiresAt) return;
        const remaining = new Date(grant.expiresAt).getTime() - Date.now();
        if (remaining <= 0) { stop(); return; }
        timer = setTimeout(expire, Math.min(remaining, 2_147_483_647)); timer.unref();
      };
      expire();
      nativeGrantReleases.set(grant.id, () => { unsubscribe(); clearTimeout(timer); });
      if (broker.listGrants().some(current => current.id === grant.id && current.revokedAt)) stop();
    }
  };

  const resolveWorkerPath = (path?: string): string => {
    if (path && parseSharedFileReference(path)) return workspaceAccess.resolveFileReference(projectDir, path, true);
    const reference = path && worker instanceof RunnerWorker ? worker.nativeSources?.reference(path) : undefined;
    if (reference) return workspaceAccess.resolveFileReference(projectDir, reference, true);
    if (options.localModule && !managedModule) {
      const context = currentSecurityContext();
      return resolve(context?.constraints?.cwd ?? context?.projectDir ?? plan.cwd, path ?? ".");
    }
    return filePaths.hostPath(path ?? "");
  };
  const hostPath = (path?: string): string => {
    const candidate = resolveWorkerPath(path);
    const context = currentSecurityContext();
    const effective = resolveExecutionContext({ projectDir: context?.projectDir ?? projectDir, extensionId: pluginId, extensionKind,
      extensionDataScopes: effectiveDataScopes, extensionInstallationScope: installationScope, constraints: context?.constraints ?? constraints });
    if (!canAccessExecutionDirectory(effective.constraints ?? {}, candidate, context?.projectDir ?? projectDir)) {
      throw new Error("Plugin worker path is outside its authorized directory roots");
    }
    return candidate;
  };
  const bounded = (value: unknown, limit: number | undefined, fallback: number) => {
    if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)) throw new Error("Invalid worker limit");
    return Math.min(typeof value === "number" ? value : fallback, limit ?? fallback);
  };
  const authorizers = new Map<string, ReturnType<typeof createExtensionAuthorizer>>();
  const authorize = (request: Omit<ExecutionRequest, "projectDir" | "source">, signal?: AbortSignal) => {
    const context = currentSecurityContext();
    const projectDir = context?.projectDir ?? options.projectDir;
    const key = pathKey(projectDir);
    let authorizeExtension = authorizers.get(key);
    if (!authorizeExtension) {
      authorizeExtension = createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: pluginId, extensionKind, expectedPath: options.pluginPath });
      authorizers.set(key, authorizeExtension);
      if (authorizers.size > 64) authorizers.delete(authorizers.keys().next().value!);
    }
    return authorizeExtension({
    // Foreground/background belongs to the host-issued call, not its transport.
    // A Docker Worker must not turn an interactive App request into deferred work.
    ...request, projectDir, source: extensionKind, background: context ? context.background === true : true, chain: context?.chain ?? chain,
    extensionId: pluginId, extensionKind,
    extensionDataScopes: effectiveDataScopes, extensionInstallationScope: installationScope,
    sessionId: currentSecurityContext()?.sessionId ?? principal.sessionId, taskId: currentSecurityContext()?.taskId ?? principal.taskId,
    parentRequestId: principal.requestId,
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    constraints: request.constraints
  }); };
  const cleanup = () => cleanupPromise ??= (async () => {
    controller.abort(); unregister?.();
    for (const release of nativeGrantReleases.values()) release(); nativeGrantReleases.clear();
    for (const key of receiverLeases) retainExtensionReceiver(key);
    receiverLeases.clear(); resourceOwners.clear();
    for (const lease of dataLeases.keys()) releaseExtensionLock(lease);
    dataLeases.clear();
    const pending = [...children.values()].map(child => child.terminate()); children.clear();
    pending.push(...[...subscriptions.values()].map(item => item.stop())); subscriptions.clear();
    pending.push(...[...connections.values()].map(connection => connection.close())); connections.clear();
    await withLifecycleDeadline(Promise.allSettled(pending), 5000, "Extension resource cleanup");
  })();

  const command = async (request: any, signal: AbortSignal, start: boolean) => {
    const projectDir = currentSecurityContext()?.projectDir ?? options.projectDir;
    if (!request || typeof request.executable !== "string" || !request.executable || !Array.isArray(request.arguments ?? [])
      || (request.arguments ?? []).some((value: unknown) => typeof value !== "string")) throw new Error("Invalid plugin command");
    if (request.env && (typeof request.env !== "object" || Object.values(request.env).some(value => typeof value !== "string"))) throw new Error("Invalid plugin environment");
    const requestedCwd = request.cwd === undefined ? undefined : hostPath(request.cwd);
    const commandText = [request.executable, ...(request.arguments ?? []).map((value: string) => JSON.stringify(value))].join(" ");
    const permitted = await authorize({ capability: "command-execute", operation: start ? "plugin.command.start" : "plugin.command", command: commandText,
      constraints: { cwd: requestedCwd ?? currentSecurityContext()?.constraints?.cwd ?? projectDir } }, signal);
    const effectiveConstraints = permitted.result.snapshot.effectiveConstraints;
    const cwd = requestedCwd ?? effectiveConstraints.cwd ?? projectDir;
    if (!canAccessExecutionDirectory(effectiveConstraints, cwd, projectDir)) {
      throw new Error("Plugin worker command has no authorized working directory");
    }
    // Backend, roots, source and identity are host-owned, never worker-selected.
    const effective = { ...effectiveConstraints, cwd,
      timeoutMs: bounded(request.timeoutMs ?? request.constraints?.timeoutMs, effectiveConstraints.timeoutMs, 300_000),
      maxOutputBytes: bounded(request.maxOutputBytes ?? request.constraints?.maxOutputBytes, effectiveConstraints.maxOutputBytes, 4 * 1024 * 1024) };
    let commandAuthorization = { ...permitted, result: { ...permitted.result, snapshot: { ...permitted.result.snapshot, effectiveConstraints: effective } } };
    // Translate worker-visible code/data paths before the shared runtime planner
    // maps them into the command's own backend. Mounts and identity remain host-owned.
    const commandPathMapper = extensionCommandPathMapper(sandboxLayout(plan.backend).filesystem,
      [...plan.mounts, ...access.readOnlyMounts, ...(plan.writableMounts ?? [])], {
        packageRoot: options.pluginPath, preparedPackageRoot: cachedPackagePath,
        preparedDependencyModulesRoot: cachedDependencyModulesPath, dataRoot: data.default,
        dependencyStorageRoot: dependencyStorageMount?.source
      });
    const commandPath = (value: string) => commandPathMapper.requirePath(value, "either", "host");
    const commandSignal = AbortSignal.any([signal, controller.signal]);
    const prepared = await prepareExtensionCommand({ projectDir, extensionId: pluginId, extensionKind,
      command: commandPath(request.executable), args: request.arguments?.map(commandPath), cwd, env: request.env,
      environment: request.environment ? readRuntimeEnvironment(request.environment) : undefined,
      authorization: commandAuthorization, signal: commandSignal });
    const launch = extensionExecutionRequest(prepared, { stdin: request.stdin, signal: commandSignal });
    const runner = new ExecutionRunner(getSecurityRuntime(projectDir).broker);
    return start ? await runner.start(launch) : await runner.run(launch);
  };

  try {
    const dispatch: import("./security/worker-rpc.ts").RpcHandler = async (method, { value: envelope, signal: rpcSignal }) => {
      if (method === "pi.update") {
        if (!options.piRuntimeEntries || typeof envelope?.callId !== "string") throw new Error("Unexpected Pi tool update");
        options.onPiUpdate?.(envelope.callId, envelope.update); return;
      }
      if (method === 'pi.context') {
        if (!options.piRuntimeEntries || typeof envelope?.callId !== 'string' || !Array.isArray(envelope.args)) throw new Error('Unexpected Pi context operation');
        options.requestContext!(envelope.callId);
        if (!options.onPiContext) throw new Error('Pi callback context is unavailable');
        return await options.onPiContext(envelope.callId, envelope.operation, envelope.args);
      }
      if ((options.localModule || options.managedModule) && method === "module.complete") {
        for (const [lease, callId] of dataLeases) if (callId === envelope.id) { releaseExtensionLock(lease); dataLeases.delete(lease); }
        options.onRequestComplete?.(envelope.id, envelope.failed); return;
      }
      const localTransport = options.localModule || options.managedModule || Boolean(options.piRuntimeEntries);
      if (localTransport && method === "extension.request.pull") return await options.requestBodyChunk?.(envelope?.callId) ?? { done: true };
      if (localTransport && method === "extension.request.cancel") { await options.cancelRequestBody?.(envelope?.callId); return; }
      const value = localTransport ? envelope?.params : envelope;
      const context = localTransport ? options.requestContext!(envelope?.callId) : { ...lifecycleContext, chain, constraints };
      const projectDir = context.projectDir;
      const host = pathKey(projectDir) === pathKey(options.projectDir) ? baseHost : createExtensionHostApi({ extensionId: pluginId, cwd: projectDir, extensionKind });
      const signal = AbortSignal.any([rpcSignal, controller.signal, ...(context.signal ? [context.signal] : [])]);
      return await withSecurityContext({ ...context, signal }, async () => {
      if (controller.signal.aborted) throw new Error("Plugin worker is stopping");
      if (method === 'files.sources' && worker instanceof RunnerWorker && worker.nativeSources && options.afterCurrentResponse)
        return await withNativeSourceRevocationReply(worker.nativeSources,
          stop => options.afterCurrentResponse!(envelope.callId, stop), () => host.files.sources(value));
      const shared=sharedHostMethod(method);
      if(shared)return await shared(host,value);
      const connectionOptions={projectDir,sources:worker instanceof RunnerWorker?worker.nativeSources:undefined,signal,authorize,bindGrant:bindNativeGrants,identity:{source:extensionKind,extensionId:pluginId,extensionKind}};
      switch (method) {
      case "files.path": {
          if (!value || (value.direction !== "native" && value.direction !== "reference") || !Array.isArray(value.paths)
            || value.paths.length > 1000 || value.paths.some((path: unknown) => typeof path !== "string")) {
            throw new Error("Invalid extension file path request");
          }
          return { paths: await Promise.all(value.paths.map(async (path: string) => {
            const nativeSources = worker instanceof RunnerWorker ? worker.nativeSources : undefined;
            const nativeReference = nativeSources?.reference(path);
            if (nativeReference) {
              if(findFileConnection(projectDir,nativeReference)){
                const native=await connectionNativePath(connectionOptions,nativeReference);
                return value.direction==='reference'?nativeReference:native;
              }
              workspaceAccess.resolveFileReference(projectDir, nativeReference, true);
              return value.direction === 'reference' ? nativeReference : path;
            }
            const shared = parseSharedFileReference(path);
            if (shared && value.direction === 'native') {
              const remote=await connectionNativePath(connectionOptions,path);if(remote!==undefined)return remote;
              // The bound execution owns the view. The extension cannot supply
              // roots, access flags, credentials, owner IDs or mount targets.
              const original = workspaceAccess.resolveFileReference(projectDir, path, true);
              const resource = controlPlane().shares.find(shared.id)?.resource;
              if (!resource) throw new Error('Shared source is unavailable');
              const member = resource.participants.find(member => pathKey(member.projectPath) === pathKey(projectDir) && member.state === 'accepted');
              if (!member) throw new Error('Shared source is not accepted');
              const readAuthorization = await authorize({ capability: 'file-read', resourceKind: 'path', resource: resource.path, operation: 'files.path.native' }, signal);
              const writeAuthorization = member.access === 'edit' ? await authorize({ capability: 'file-write', resourceKind: 'path', resource: resource.path, operation: 'files.path.native' }, signal) : undefined;
              if (!nativeSources) {
                if (sandboxLayout(plan.backend).filesystem === 'host') return original;
                throw Object.assign(new Error('This execution does not support native shared directories'), { code: 'SOURCE_UNSUPPORTED' });
              }
              bindNativeGrants(readAuthorization);
              if (writeAuthorization) bindNativeGrants(writeAuthorization);
              if (nativeGrantRevoked) throw new Error('Native file authorization was revoked');
              const root = await nativeSources.mount({ id: resource.id, revision: resource.revision,
                root: resource.type === 'file' ? dirname(resource.path) : resource.path,
                ...(resource.type === 'file' ? { fileName: basename(resource.path) } : {}), access: member.access }, signal);
              // Acceptance/revision can change while system I/O is pending.
              const fresh = controlPlane().shares.find(shared.id)?.resource;
              if (!fresh || fresh.revision !== resource.revision || workspaceAccess.resolveFileReference(projectDir, path, true) !== original) {
                setImmediate(() => { void worker.close(); }); throw new Error('Shared source changed during connection');
              }
              return shared.relativePath ? root + '/' + shared.relativePath : root;
            }
            const hostPathValue = filePaths.hostPath(path);
            const executionPath = filePaths.nativePath(hostPathValue);
            const authorizedHostPath = hostPath(executionPath);
            if (value.direction === 'reference' && sandboxLayout(plan.backend).filesystem === 'host')
              return workspaceAccess.fileReference(projectDir, authorizedHostPath, { extensionId: pluginId, extensionKind });
            return value.direction === "native" ? filePaths.nativePath(authorizedHostPath) : filePaths.referencePath(authorizedHostPath);
          })) };
        }
        case "files.upload": {
          const path=/^pinory-(?:data|share):\/\//i.test(value.path)||!isAbsolute(value.path)?value.path:hostPath(value.path);
          const body={async *[Symbol.asyncIterator](){
            for(;;){const chunk=await worker.rpc.call('files.upload.pull',{id:value.id},{signal,timeoutMs:null});
              if(chunk.done)return;if(typeof chunk.data!=='string'||chunk.data.length>65536)throw new Error('Invalid upload chunk');
              yield Buffer.from(chunk.data,'base64');}
          }};
          return await host.files.upload({path,body,contentLength:value.contentLength,signal});
        }
        case "files.request": {
          if(value.action==='inspect'&&(value.paths??[value.path??'']).some((path:string)=>parseSharedFileReference(path)&&findFileConnection(projectDir,path))){
            const paths=value.paths??[value.path??''];
            if(!Array.isArray(paths)||paths.length>500)throw new Error('文件列表无效');
            const groups=new Map<string,string[]>(),byPath=new Map<string,any>();
            for(const path of paths){const parsed=parseSharedFileReference(path),key=parsed&&findFileConnection(projectDir,path)?parsed.id:'local';let group=groups.get(key);if(!group)groups.set(key,group=[]);group.push(path);}
            for(const [key,group]of groups){
              const result=key==='local'?await host.files.request({action:'inspect',paths:group.map(path=>/^pinory-(?:data|share):\/\//i.test(path)||!isAbsolute(path)?path:resolveWorkerPath(path))}) as any:(await connectionFileRequest(connectionOptions,{action:'inspect',paths:group}))!.result as any;
              result.entries.forEach((entry:any,index:number)=>byPath.set(group[index]!,{...entry,path:group[index]}));
            }return {entries:paths.map((path:string)=>byPath.get(path))};
          }
          const remote=await connectionFileRequest(connectionOptions,value);if(remote)return remote.result;
          // Inspection reports a decision for every entry, including denied
          // project configuration. Do not turn one denied entry into a failed
          // directory listing before workspaceFiles can evaluate its policy.
          const requestPath = (path: string) => {
            if (/^pinory-(?:data|share):\/\//i.test(path) || !isAbsolute(path)) return path;
            return value.action === "inspect" ? resolveWorkerPath(path) : hostPath(path);
          };
          const input = { ...value,
            ...(value.path !== undefined ? { path: requestPath(value.path) } : {}),
            ...(value.paths !== undefined ? { paths: value.paths.map((path: string) => requestPath(path)) } : {}),
            ...(value.destination !== undefined ? { destination: requestPath(value.destination) } : {}) };
          const result = await host.files.request(input) as any;
          // Inspection keys are the caller's references, not host-resolved paths.
          if (value.action === "inspect") return { ...result, entries: result.entries.map((entry: any, index: number) => ({
            ...entry, path: (value.paths ?? [value.path ?? ""])[index] })) };
          return result;
        }
        case "locks.acquire": {
          const lease = await host.locks.acquire(value.key, { signal, wait: value.wait });
          try { if (localTransport) options.requestContext!(envelope?.callId); signal.throwIfAborted(); }
          catch (error) { releaseExtensionLock(lease); throw error; }
          dataLeases.set(lease, envelope?.callId); return lease;
        }
        case "locks.release": await host.locks.release(value.lease); dataLeases.delete(value.lease); return;
        case "backend.crashed": {
          if (!managedModule) throw new Error("Not a managed backend");
          // Exclude this boundary before asynchronous teardown begins. Otherwise
          // new requests can dispatch into the Runner while it is being closed.
          options.onRetiring?.();
          // A crashed launcher may leave descendants. Dispose its Runner/job,
          // so the next request gets a clean process boundary as well as new code.
          setImmediate(() => { void worker.close(); }); return;
        }
        case "backend.prepare": {
          if (!managedModule || !authorization || typeof value?.apiId !== "string") throw new Error("Process backend requires managed execution");
          const declaration = pluginManifest.serverApis[value.apiId]?.process;
          if (!declaration) throw new Error("Undeclared process backend");
          const contextId = "backend-" + randomUUID();
          options.retainContext?.(contextId, { ...context, sessionId: undefined, taskId: undefined, extensionCallId: undefined,
            parentRequestId: undefined, background: true, signal: controller.signal }, "backend");
          let prepared: Awaited<ReturnType<typeof prepareExtensionCommand>>;
          try {
            const platform = sandboxLayout(plan.backend).runtimePlatform ?? process.platform;
            const entry = packagePath(options.pluginPath, declaration.entry.replaceAll("{platform}", platform)
              .replaceAll("{arch}", process.arch).replaceAll("{exe}", platform === "win32" ? ".exe" : ""));
            const command = declaration.command ?? declaration.environment?.language;
            prepared = await prepareExtensionCommand({ projectDir, extensionId: pluginId, extensionKind,
              packageRoot: options.pluginPath, command: command ?? entry,
              args: command ? [entry, ...(declaration.args ?? [])] : declaration.args,
              env: declaration.env, environment: declaration.environment,
              cwd: projectDir, authorization, signal: controller.signal });
          }
          catch (error) { options.retainContext?.(contextId, undefined); throw error; }
          // Backend contexts use the same project ownership check on release as
          // receiver contexts, even though they do not hold a receiver lease.
          resourceOwners.set(contextId, pathKey(projectDir));
          if (prepared.backend !== plan.backend) throw new Error("Business backend runtime changed during preparation; restart the project worker and retry");
          const virtual = sandboxLayout(plan.backend).filesystem === "mapped";
          const workerPathMapper = new ExecutionPathMapper(virtual ? "mapped" : "host", [
            ...plan.mounts, ...(plan.writableMounts ?? []),
            ...(virtual ? [{ source: "/pinory/runtime", target: "/pinory/shared-runtime" }] : [])
          ]);
          const translate = (path: string) => virtual ? workerPathMapper.mapPath(path, "either", "execution") ?? path : path;
          return { executable: translate(prepared.executable), args: prepared.args?.map(translate) ?? [],
            cwd: plan.projectDir, packageDir: plan.pluginPath,
            env: Object.fromEntries(Object.entries(prepared.env).map(([key, entry]) => [key,
              virtual && ["PATH", "NODE_PATH", "PYTHONPATH", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "CLASSPATH"].includes(key.toUpperCase())
                ? entry.split(":").map(translate).join(":") : translate(entry)])),
            contextId, readyTimeoutMs: declaration.readyTimeoutMs };
        }
        case "activity.update": return await host.activity.update(value.item, value.cancellationId ? {onCancel: async () => { await worker.rpc.call("activity.stop", {id:value.cancellationId}); }} : undefined);
        case "background.retain": {
          if (typeof value?.id !== "string" || value.id.length > 80) throw new Error("Invalid service context");
          const key = `${worker.pid}:${value.id}`;
          receiverLeases.add(key); resourceOwners.set(value.id, pathKey(projectDir));
          retainExtensionReceiver(key, { projectDir, extensionId: pluginId, extensionKind });
          options.retainContext?.(value.id, { ...context, background: true, signal: controller.signal }); return;
        }
        case "background.release": {
          if (resourceOwners.get(value.id) !== pathKey(projectDir)) throw new Error("Service belongs to another project");
          const key = `${worker.pid}:${value.id}`; receiverLeases.delete(key); retainExtensionReceiver(key); resourceOwners.delete(value.id);
          options.retainContext?.(value.id, undefined); return;
        }
        case "agent.start": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.agent.start({ ...value,
          onUpdate: value.subscriptionId ? work => { void worker.rpc.call("agent.update", { id: value.subscriptionId, work }).catch(() => {}); } : undefined }));
        case "ai.fork": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.ai.fork({ ...value, signal }));
        case "ai.generate": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.ai.generate({ ...value, signal,
          onText: value.streamId ? text => { void worker.rpc.call("ai.text", { id: value.streamId, text }).catch(() => {}); } : undefined }));
        case "browser.call": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.browser.call(value.name, value.args, { ...value.options, signal,
          onprogress: value.progressId ? progress => { void worker.rpc.call("mcp.progress", { id: value.progressId, progress }).catch(() => {}); } : undefined }));
        case "browser.panel": return host.browser.panel(value.action, value.viewerId, value.payload, { signal });
        case "secrets.unlock": return await host.secrets.unlock({ ...value, signal });
        case "interaction.request": return await host.interaction.request({ ...value, signal });
        case "security.enforceExecution": {
          if (!value || !isExecutionCapability(value.capability)) throw new Error("Unknown worker capability");
          await authorize({ capability: value.capability, operation: value.operation,
            resource: value.resourceKind === "path" || !value.resourceKind ? value.resource ? hostPath(value.resource) : undefined : value.resource,
            resourceKind: value.resourceKind, command: value.command, networkHost: value.networkHost, usesSecret: value.usesSecret, constraints: value.constraints, waitTimeoutMs: value.waitTimeoutMs }, signal); return;
        }
        case "security.runCommand": return await command(value, signal, false);
        case "security.startCommand": {
          if (typeof value?.id !== "string" || value.id.length > 80 || children.has(value.id) || children.size >= 32) throw new Error("Invalid command handle");
          const managed = await command(value.request, signal, true) as ManagedExecutionProcess;
          if (controller.signal.aborted || signal.aborted) { await managed.terminate(); throw new Error("Plugin worker stopped while starting command"); }
          children.set(value.id, managed);
          resourceOwners.set(value.id, pathKey(projectDir));
          managed.child.once("close", () => {
            // A forgotten handle must not retain completed processes forever;
            // platform cleanup also reaps descendants after a launcher exits.
            void managed.cleanup().then(() => { if (children.get(value.id) === managed) { children.delete(value.id); resourceOwners.delete(value.id); } }, () => {});
          });
          for (const stream of ["stdout", "stderr"] as const) {
            void (async () => {
              for await (const chunk of managed.child[stream]) await worker.rpc.call("command.data", { id: value.id, stream, data: Buffer.from(chunk).toString("base64") });
              await worker.rpc.call("command.data", { id: value.id, stream, end: true });
            })().catch(() => { void managed.terminate(); });
          }
          return { pid: managed.child.pid };
        }
        case "security.stdin": {
          if (resourceOwners.get(value?.id) !== pathKey(projectDir)) throw new Error("Command belongs to another project");
          const child = children.get(value?.id); if (!child || typeof value.data !== "string" || value.data.length > 256 * 1024) throw new Error("Invalid command input");
          await new Promise<void>((done, reject) => child.child.stdin.write(Buffer.from(value.data, "base64"), error => error ? reject(error) : done())); return;
        }
        case "security.terminate": case "security.cleanup": {
          const child = children.get(value?.id); if (!child) return;
          if (resourceOwners.get(value.id) !== pathKey(projectDir)) throw new Error("Command belongs to another project");
          // A worker cannot release ownership while its child is still running.
          await child.terminate(); children.delete(value.id); resourceOwners.delete(value.id); return;
        }
        case "security.connectMcp": {
          if (!value?.config || connections.size >= 16) throw new Error("Invalid MCP configuration");
          const requestedCwd = value.config.cwd ? hostPath(value.config.cwd) : undefined;
          const permitted = await authorize({ capability: "mcp-start", operation: "plugin.mcp.start", resourceKind: value.config.transport === "stdio" ? "command" : "network", resource: value.config.command ?? value.config.url,
            command: value.config.transport === "stdio" ? [value.config.command, ...(value.config.args ?? [])].join(" ") : undefined,
            networkHost: value.config.transport === "stdio" ? undefined : value.config.url,
            constraints: { cwd: requestedCwd ?? currentSecurityContext()?.constraints?.cwd ?? projectDir } }, signal);
          const config = { ...value.config, cwd: requestedCwd ?? permitted.result.snapshot.effectiveConstraints.cwd ?? projectDir };
          const connection = await createMcpConnection(config, undefined, { extensionKind, extensionId: pluginId, projectDir, authorization: permitted, constraints: permitted.result.snapshot.effectiveConstraints });
          if (controller.signal.aborted || signal.aborted) { await connection.close(); throw new Error("Plugin worker stopped while creating MCP connection"); }
          const id = randomUUID(); connections.set(id, connection);
          resourceOwners.set(id, pathKey(projectDir));
          connection.onNotification?.(notification => { void worker.rpc.call("mcp.notification", { id, notification }).catch(() => {}); });
          return { id, backend: connection.backend };
        }
        case "mcp.connect": case "mcp.listTools": case "mcp.callTool": case "mcp.close": case "mcp.listResources": case "mcp.readResource": case "mcp.listen": case "mcp.unlisten": {
          const connection = connections.get(value?.id); if (!connection) throw new Error("Unknown MCP handle");
          if (resourceOwners.get(value.id) !== pathKey(projectDir)) throw new Error("MCP connection belongs to another project");
          if (method === "mcp.connect") return await connection.connect();
          if (method === "mcp.listTools") return await connection.listTools({ ...value.options, signal });
          if (method === "mcp.listResources") { if (!connection.listResources) throw new Error("MCP resources unavailable"); return connection.listResources({ ...value.options, signal }); }
          if (method === "mcp.readResource") { if (!connection.readResource) throw new Error("MCP resources unavailable"); return connection.readResource(value.params, { ...value.options, signal }); }
          if (method === "mcp.listen") {
            if (!connection.listen || subscriptions.size >= 32) throw new Error("MCP subscription unavailable");
            const stop = await connection.listen(value.uris);
            if (controller.signal.aborted || signal.aborted || !connections.has(value.id)) { await stop(); throw new Error("Plugin worker stopped while subscribing"); }
            subscriptions.set(value.subscriptionId, { owner: value.id, stop }); return;
          }
          if (method === "mcp.unlisten") { const item = subscriptions.get(value.subscriptionId); if (!item || item.owner !== value.id) throw new Error("Unknown MCP subscription"); await item.stop(); subscriptions.delete(value.subscriptionId); return; }
          if (method === "mcp.callTool") return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => connection.callTool(value.params, { ...value.options, signal,
            onprogress: value.progressId ? progress => { void worker.rpc.call("mcp.progress", { id: value.progressId, progress }).catch(() => {}); } : undefined }));
          for (const [key, item] of subscriptions) if (item.owner === value.id) { await item.stop(); subscriptions.delete(key); }
          await connection.close(); connections.delete(value.id); resourceOwners.delete(value.id); return;
        }
        case "channel.registerNotifyHandler":
          unregister?.(); unregister = host.channel.registerNotifyHandler({ cwd: projectDir, pluginId,
            handler: request => worker.rpc.call("extension.notify", { ...request, cwd: plan.projectDir }) }); return;
        case "channel.unregisterNotifyHandler": unregister?.(); unregister = undefined; return;
        case "channel.sendNotification":
          return await host.channel.sendNotification({ ...value, cwd: projectDir });
        case "channel.runTextReply": case "channel.runReply": case "channel.runCompact": case "channel.resetSession": {
          const fn = host.channel[method.slice("channel.".length) as "runReply"];
          return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => fn({ ...value, cwd: projectDir }));
        }
        case "channel.shutdownReplyWorkers": host.channel.shutdownReplyWorkers(projectDir); return;
        case "resources.changed": return await options.onResourcesChanged?.(envelope?.callId);
        default: throw new Error(`Host operation is not exposed to extension workers: ${method}`);
      }
      });
    };
    const processStartStartedAt = performance.now();
    worker = options.localModule && !managedModule ? await ProjectExtensionWorker.start(projectDir, dispatch) : await RunnerWorker.start(getSecurityRuntime(projectDir).broker, authorization!, plan, dispatch);
    const processStartMs = performance.now() - processStartStartedAt;
    let serviceWorker: ExtensionServiceWorker | undefined;
    worker.onclose = error => {
      if (!(retryPreparedPackage && (error as Error & { code?: string }).code === "PREPARED_ARTIFACT_UNAVAILABLE")) options.onClose?.(error);
      serviceWorker?.onclose?.(error); void cleanup().catch(error => console.warn("[Pinory] extension cleanup failed", error));
    };
    const entryRelative = relative(options.pluginPath, options.entryPath);
    if (!isSameOrInsideDirectory(options.pluginPath, options.entryPath)) throw new Error("Plugin entry must remain inside its approved code directory");
    const piRuntimeEntries = options.piRuntimeEntries?.map(entry => {
      if (!isSameOrInsideDirectory(options.pluginPath, entry)) throw new Error("Pi runtime entry must remain inside its approved code directory");
      return plan.pluginPath !== options.pluginPath ? plan.pluginPath + "/" + relative(options.pluginPath, entry).replaceAll("\\", "/") : entry;
    });
    const releaseStartup = options.localModule && !managedModule && worker instanceof ProjectExtensionWorker ? worker.retain() : undefined;
    let initializationMs = 0;
    let initializationStages: Array<{ stage: string; durationMs: number }> | undefined;
    try {
      const initializationStartedAt = performance.now();
      const initialized = await worker.rpc.call("extension.init", {
        projectDir: plan.projectDir, localModule: options.localModule, managedModule, moduleRuntime: options.localModule || managedModule,
        extensionKind, pluginId, serviceId, pluginPath: plan.pluginPath, data: workerData,
        entryPath: plan.pluginPath !== options.pluginPath ? `${plan.pluginPath}/${entryRelative.replaceAll("\\", "/")}` : options.entryPath,
        startName: options.startName, stopName: options.stopName,
        piRuntimeEntries,
        resource: { ...resource, path: plan.pluginPath }, config: extensionConfigState(projectDir, agentDir, resource),
        hostPaths: options.localModule && !managedModule ? baseHost.paths : undefined
      }, { timeoutMs: 15_000 });
      initializationStages = (initialized as { stages?: Array<{ stage: string; durationMs: number }> } | undefined)?.stages;
      initializationMs = performance.now() - initializationStartedAt;
    } finally { releaseStartup?.(); }
    const startup = Object.freeze({ backend: plan.backend, totalMs: performance.now() - startupStartedAt,
      initializationStages,
      dependencyPreparationMs, processStartMs, initializationMs, ...(preparationStages.length ? { preparationStages } : {}) });
    if (startup.totalMs >= 1500) console.info("[Pinory] extension Worker startup", { extensionKind, extensionId: pluginId, ...startup });
    let stopping: Promise<void> | undefined;
    return serviceWorker = {
      rpc: worker.rpc,
      get pid() { return worker.pid; },
      startup,
      retain: () => worker instanceof ProjectExtensionWorker ? worker.retain() : () => {},
      start: () => worker.rpc.call("extension.start"),
      stop(reason, options) {
        return stopping ??= (async () => {
          const release = worker instanceof ProjectExtensionWorker ? worker.retain() : undefined;
          try {
            await withLifecycleDeadline(worker.rpc.call("extension.stop", { reason }, { timeoutMs: 5000, signal: options?.signal }), 5000, "Extension cooperative stop").catch(() => {});
          } finally {
            // Reap the execution boundary even if a protocol close/stop callback hangs.
            try { await worker.close(); await cleanup(); } finally { release?.(); }
          }
        })();
      }
    };
  } catch (error) {
    try { await worker!?.close(); } finally { await cleanup().catch(() => {}); }
    // Only a token-authenticated Supervisor preflight failure is retryable:
    // it proves no App/plugin code or business operation has run.
    if (retryPreparedPackage && preparedPackage?.invalidate && (error as Error & { code?: string }).code === "PREPARED_ARTIFACT_UNAVAILABLE") {
      preparedPackage.invalidate();
      return createExtensionServiceWorker(options, false);
    }
    throw error;
  }
}
