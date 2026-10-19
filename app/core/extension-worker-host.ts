import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { resolveExecutionContext, type ExecutionRequest } from "./execution-policy.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { createExtensionHostApi } from "./extension-host-api.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "./security/runner.ts";
import { RunnerWorker, planRunnerWorker } from "./security/worker-client.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "./security/context.ts";
import { LocalExtensionWorker } from "./extension-local-worker.ts";
import type { HostMcpConnection } from "./mcp-client.ts";
import { createMcpConnection } from "./mcp-client.ts";
import { createSystemPrincipal } from "./security/broker.ts";
import { replaceManagedResource } from "./extension-lifecycle-coordinator.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { discoverExtensionResources, extensionConfigState } from "./extension-discovery.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { isExecutionCapability } from "../shared/execution-capabilities.ts";
import { agentDir } from "./paths.ts";
import { createExtensionDataDirectories, planExtensionDataAccess } from "./extension-data-context.ts";
import { canAccessExecutionDirectory } from "./security/directory-access.ts";
import { prepareExtensionCommand } from "./extension-environment.ts";
import { readRuntimeEnvironment } from "./plugin-manifest.ts";

export type ExtensionServiceWorker = { rpc: import("./security/worker-rpc.ts").WorkerRpc; url?: string; pid: number | undefined; retain?: () => () => void; start: () => Promise<void>; stop: (reason: "reload" | "shutdown") => Promise<void> };

export async function createExtensionServiceWorker(options: {
  extensionKind?: ExtensionKind; projectDir: string; pluginId: string; serviceId: string; entryPath: string; pluginPath: string;
  startName: string; stopName?: string; authorization?: AuthorizedExecution;
  localModule?: boolean; managedModule?: boolean; boundary?: { directoryAccess?: "data" | "project" | "unrestricted"; dataScopes?: Array<"project" | "global" | "system"> };
  requestContext?: (id: string | undefined) => SecurityExecutionContext; onResourcesChanged?: (id: string) => Promise<void>;
  requestBodyChunk?: (id: string | undefined) => Promise<{ data?: string; done: boolean }>;
  cancelRequestBody?: (id: string | undefined) => Promise<void> | void;
  onRequestComplete?: (id: string, failed: boolean) => void; onClose?: () => void;
  retainContext?: (id: string, context: SecurityExecutionContext | undefined) => void;
}): Promise<ExtensionServiceWorker> {
  const { projectDir, pluginId, serviceId } = options;
  const extensionKind = options.extensionKind ?? "plugin";
  const resource = discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true }).find(item => item.kind === extensionKind && pathKey(item.path) === pathKey(options.pluginPath));
  if (!resource?.enabled || resource.error) throw new Error("Extension service is unavailable");
  const pluginManifest = resource.manifest;
  const directoryAccess = pluginManifest.directoryAccess;
  const installationScope = resource.scope;
  const effectiveDirectoryAccess = options.boundary?.directoryAccess ?? directoryAccess;
  const effectiveDataScopes = options.boundary?.dataScopes ?? pluginManifest.dataScopes;
  const constraints = resolveExecutionContext({ projectDir, directoryAccess: effectiveDirectoryAccess, extensionId: pluginId, extensionKind,
    extensionDataScopes: effectiveDataScopes, extensionInstallationScope: installationScope,
    constraints: { ...options.authorization?.result.snapshot.effectiveConstraints, cwd: undefined } }).constraints!;
  const principal = options.authorization?.request.principal ?? createSystemPrincipal({ projectId: projectDir, projectPath: projectDir });
  const chain = [...principal.chain, { kind: extensionKind, id: pluginId, label: pluginManifest.name }];
  const authorization = options.authorization ? { ...options.authorization,
    request: { ...options.authorization.request, constraints, principal: { ...principal, chain } },
    result: { ...options.authorization.result, snapshot: { ...options.authorization.result.snapshot,
      request: { ...options.authorization.result.snapshot.request, constraints, principal: { ...principal, chain } }, effectiveConstraints: constraints } }
  } : undefined;
  const managedModule = options.managedModule === true;
  if ((!options.localModule || managedModule) && !authorization) throw new Error("A managed extension worker requires lifecycle authorization");
  const plan = options.localModule && !managedModule ? { executable: process.execPath, args: [], cwd: projectDir, mounts: [] as Array<{source:string;target:string}>,
    writableMounts: [] as Array<{source:string;target:string}>, projectDir, pluginPath: options.pluginPath } : planRunnerWorker(projectDir, authorization!, options.pluginPath);
  const assignedData = createExtensionDataDirectories({ projectDir, extensionId: pluginId, extensionKind });
  const data = Object.freeze({
    ...Object.fromEntries((effectiveDataScopes ?? ["project"]).filter(scope => assignedData[scope]).map(scope => [scope, assignedData[scope]])),
    ...((effectiveDataScopes ?? ["project"]).some(scope => scope !== "system" && assignedData[scope])
      ? { default: assignedData[(effectiveDataScopes ?? ["project"]).find(scope => scope !== "system" && assignedData[scope])!] } : {})
  }) as typeof assignedData;
  const access = planExtensionDataAccess(data, resolveBackend(constraints.runner ?? "restricted-local", constraints, plan.cwd));
  plan.mounts.push(...access.readOnlyMounts);
  plan.writableMounts = access.writableMounts;
  const workerData = access.data;
  const host = createExtensionHostApi({ extensionId: pluginId, cwd: projectDir, extensionKind });
  const children = new Map<string, ManagedExecutionProcess>();
  const connections = new Map<string, HostMcpConnection>();
  const subscriptions = new Map<string, { owner: string; stop: () => Promise<void> }>();
  const controller = new AbortController();
  let unregister: (() => void) | undefined;
  let worker: RunnerWorker | LocalExtensionWorker;
  let cleanupPromise: Promise<void> | undefined;

  const hostPath = (path?: string): string => {
    const mounts = [{ source: plan.cwd, target: "/workspace" }, ...access.readOnlyMounts, ...access.writableMounts];
    const mount = path && [...mounts].sort((a, b) => b.target.length - a.target.length)
      .find(item => path === item.target || path.startsWith(`${item.target}/`));
    const candidate = path === undefined ? plan.cwd : mount ? resolve(mount.source, path.slice(mount.target.length + 1)) : resolve(plan.cwd, path);
    if (!canAccessExecutionDirectory(currentSecurityContext()?.constraints ?? constraints, candidate)) {
      throw new Error("Plugin worker path is outside its authorized directory roots");
    }
    return candidate;
  };
  const bounded = (value: unknown, limit: number | undefined, fallback: number) => {
    if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)) throw new Error("Invalid worker limit");
    return Math.min(typeof value === "number" ? value : fallback, limit ?? fallback);
  };
  const authorizeExtension = createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: pluginId, extensionKind, expectedPath: options.pluginPath });
  const authorize = (request: Omit<ExecutionRequest, "projectDir" | "source">, signal?: AbortSignal) => authorizeExtension({
    ...request, projectDir, source: extensionKind, background: currentSecurityContext()?.background ?? !options.localModule, chain: currentSecurityContext()?.chain ?? chain,
    directoryAccess: effectiveDirectoryAccess, extensionId: pluginId, extensionKind,
    extensionDataScopes: effectiveDataScopes, extensionInstallationScope: installationScope,
    sessionId: currentSecurityContext()?.sessionId ?? principal.sessionId, taskId: currentSecurityContext()?.taskId ?? principal.taskId,
    parentRequestId: principal.requestId,
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    constraints: request.constraints
  });
  const cleanup = () => cleanupPromise ??= (async () => {
    controller.abort(); unregister?.();
    await Promise.allSettled([...children.values()].map(child => child.terminate())); children.clear();
    await Promise.allSettled([...subscriptions.values()].map(item => item.stop())); subscriptions.clear();
    await Promise.allSettled([...connections.values()].map(connection => connection.close())); connections.clear();
  })();

  const command = async (request: any, signal: AbortSignal, start: boolean) => {
    if (!request || typeof request.executable !== "string" || !request.executable || !Array.isArray(request.arguments ?? [])
      || (request.arguments ?? []).some((value: unknown) => typeof value !== "string")) throw new Error("Invalid plugin command");
    if (request.env && (typeof request.env !== "object" || Object.values(request.env).some(value => typeof value !== "string"))) throw new Error("Invalid plugin environment");
    const requestedCwd = request.cwd === undefined ? undefined : hostPath(request.cwd);
    const commandText = [request.executable, ...(request.arguments ?? []).map((value: string) => JSON.stringify(value))].join(" ");
    const permitted = await authorize({ capability: "command-execute", operation: start ? "plugin.command.start" : "plugin.command", command: commandText,
      constraints: { cwd: requestedCwd ?? currentSecurityContext()?.constraints?.cwd ?? projectDir } }, signal);
    const effectiveConstraints = permitted.result.snapshot.effectiveConstraints;
    const cwd = requestedCwd ?? effectiveConstraints.cwd ?? projectDir;
    if (!canAccessExecutionDirectory(effectiveConstraints, cwd)) {
      throw new Error("Plugin worker command has no authorized working directory");
    }
    // Backend, roots, source and identity are host-owned, never worker-selected.
    const effective = { ...effectiveConstraints, cwd,
      timeoutMs: bounded(request.timeoutMs ?? request.constraints?.timeoutMs, effectiveConstraints.timeoutMs, 300_000),
      maxOutputBytes: bounded(request.maxOutputBytes ?? request.constraints?.maxOutputBytes, effectiveConstraints.maxOutputBytes, 4 * 1024 * 1024) };
    let commandAuthorization = { ...permitted, result: { ...permitted.result, snapshot: { ...permitted.result.snapshot, effectiveConstraints: effective } } };
    // Translate worker-visible code/data paths before the shared runtime planner
    // maps them into the command's own backend. Mounts and identity remain host-owned.
    const commandPath = (value: string) => {
      if (options.localModule) return value;
      const mount = [...plan.mounts, ...access.readOnlyMounts, ...access.writableMounts]
        .sort((a, b) => b.target.length - a.target.length)
        .find(item => value === item.target || value.startsWith(`${item.target}/`));
      return mount ? resolve(mount.source, value.slice(mount.target.length + 1)) : value;
    };
    const commandSignal = AbortSignal.any([signal, controller.signal]);
    const prepared = await prepareExtensionCommand({ projectDir, extensionId: pluginId, extensionKind,
      command: commandPath(request.executable), args: request.arguments?.map(commandPath), cwd, env: request.env,
      environment: request.environment ? readRuntimeEnvironment(request.environment) : undefined,
      authorization: commandAuthorization, signal: commandSignal });
    const launchConstraints = { ...effective, allowedEnvironment: Object.keys(prepared.env) };
    commandAuthorization = { ...commandAuthorization, result: { ...commandAuthorization.result, snapshot: { ...commandAuthorization.result.snapshot, effectiveConstraints: launchConstraints } } };
    const launch = { executable: prepared.executable, arguments: prepared.args, cwd: prepared.cwd ?? cwd,
      env: prepared.env, readOnlyMounts: prepared.readOnlyMounts, stdin: request.stdin, signal: commandSignal,
      authorization: commandAuthorization, constraints: launchConstraints };
    const runner = new ExecutionRunner(getSecurityRuntime(projectDir).broker);
    return start ? await runner.start(launch) : await runner.run(launch);
  };

  try {
    const dispatch: import("./security/worker-rpc.ts").RpcHandler = async (method, { value: envelope, signal: rpcSignal }) => {
      if ((options.localModule || options.managedModule) && method === "module.complete") { options.onRequestComplete?.(envelope.id, envelope.failed); return; }
      const localTransport = options.localModule || options.managedModule;
      if (localTransport && method === "extension.request.pull") return await options.requestBodyChunk?.(envelope?.callId) ?? { done: true };
      if (localTransport && method === "extension.request.cancel") { await options.cancelRequestBody?.(envelope?.callId); return; }
      const value = localTransport ? envelope?.params : envelope;
      const context = localTransport ? options.requestContext!(envelope?.callId) : { projectDir, chain, constraints, background: true };
      const signal = AbortSignal.any([rpcSignal, controller.signal, ...(context.signal ? [context.signal] : [])]);
      return await withSecurityContext({ ...context, signal }, async () => {
      if (controller.signal.aborted) throw new Error("Plugin worker is stopping");
      switch (method) {
        case "platform.capabilities": return await host.capabilities();
        case "activity.update": return await host.activity.update(value.item, value.cancellationId ? {onCancel: async () => { await worker.rpc.call("activity.stop", {id:value.cancellationId}); }} : undefined);
        case "activity.list": return await host.activity.list();
        case "activity.read": return await host.activity.markRead(value.key);
        case "activity.cancel": return await host.activity.cancel(value.key);
        case "background.retain": {
          if (typeof value?.id !== "string" || value.id.length > 80) throw new Error("Invalid service context");
          options.retainContext?.(value.id, { ...context, background: true, signal: controller.signal }); return;
        }
        case "background.release": options.retainContext?.(value.id, undefined); return;
        case "agent.capture": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.agent.capture(value));
        case "agent.release": return await host.agent.release(value.originId);
        case "agent.start": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.agent.start({ ...value,
          onUpdate: value.subscriptionId ? work => { void worker.rpc.call("agent.update", { id: value.subscriptionId, work }).catch(() => {}); } : undefined }));
        case "agent.read": return await host.agent.read(value.requestId);
        case "agent.cancel": return await host.agent.cancel(value.requestId);
        case "ai.capture": return await host.ai.capture(value);
        case "ai.fork": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.ai.fork({ ...value, signal }));
        case "ai.generate": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.ai.generate({ ...value, signal,
          onText: value.streamId ? text => { void worker.rpc.call("ai.text", { id: value.streamId, text }).catch(() => {}); } : undefined }));
        case "browser.call": return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => host.browser.call(value.name, value.args, { ...value.options, signal }));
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
          const managed = await command(value.request, signal, true) as ManagedExecutionProcess; children.set(value.id, managed);
          for (const stream of ["stdout", "stderr"] as const) {
            void (async () => {
              for await (const chunk of managed.child[stream]) await worker.rpc.call("command.data", { id: value.id, stream, data: Buffer.from(chunk).toString("base64") });
              await worker.rpc.call("command.data", { id: value.id, stream, end: true });
            })().catch(() => { void managed.terminate(); });
          }
          return { pid: managed.child.pid };
        }
        case "security.stdin": {
          const child = children.get(value?.id); if (!child || typeof value.data !== "string" || value.data.length > 256 * 1024) throw new Error("Invalid command input");
          await new Promise<void>((done, reject) => child.child.stdin.write(Buffer.from(value.data, "base64"), error => error ? reject(error) : done())); return;
        }
        case "security.terminate": case "security.cleanup": {
          const child = children.get(value?.id); if (!child) return;
          // A worker cannot release ownership while its child is still running.
          await child.terminate(); children.delete(value.id); return;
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
          const id = randomUUID(); connections.set(id, connection);
          connection.onNotification?.(notification => { void worker.rpc.call("mcp.notification", { id, notification }).catch(() => {}); });
          return { id, backend: connection.backend };
        }
        case "mcp.connect": case "mcp.listTools": case "mcp.callTool": case "mcp.close": case "mcp.listResources": case "mcp.readResource": case "mcp.listen": case "mcp.unlisten": {
          const connection = connections.get(value?.id); if (!connection) throw new Error("Unknown MCP handle");
          if (method === "mcp.connect") return await connection.connect();
          if (method === "mcp.listTools") return await connection.listTools({ ...value.options, signal });
          if (method === "mcp.listResources") { if (!connection.listResources) throw new Error("MCP resources unavailable"); return connection.listResources({ ...value.options, signal }); }
          if (method === "mcp.readResource") { if (!connection.readResource) throw new Error("MCP resources unavailable"); return connection.readResource(value.params, { ...value.options, signal }); }
          if (method === "mcp.listen") { if (!connection.listen || subscriptions.size >= 32) throw new Error("MCP subscription unavailable"); subscriptions.set(value.subscriptionId, { owner: value.id, stop: await connection.listen(value.uris) }); return; }
          if (method === "mcp.unlisten") { const item = subscriptions.get(value.subscriptionId); if (!item || item.owner !== value.id) throw new Error("Unknown MCP subscription"); await item.stop(); subscriptions.delete(value.subscriptionId); return; }
          if (method === "mcp.callTool") return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => connection.callTool(value.params, { ...value.options, signal,
            onprogress: value.progressId ? progress => { void worker.rpc.call("mcp.progress", { id: value.progressId, progress }).catch(() => {}); } : undefined }));
          for (const [key, item] of subscriptions) if (item.owner === value.id) { await item.stop(); subscriptions.delete(key); }
          await connection.close(); connections.delete(value.id); return;
        }
        case "channel.registerNotifyHandler":
          unregister?.(); unregister = host.channel.registerNotifyHandler({ cwd: projectDir, pluginId,
            handler: request => worker.rpc.call("extension.notify", { ...request, cwd: plan.projectDir }) }); return;
        case "channel.unregisterNotifyHandler": unregister?.(); unregister = undefined; return;
        case "channel.sendNotification":
          await authorize({ capability: "network-access", operation: method, resourceKind: "generic", resource: pluginId }, signal);
          return await host.channel.sendNotification({ ...value, cwd: projectDir });
        case "channel.runTextReply": case "channel.runReply": case "channel.runCompact": case "channel.resetSession": {
          await authorize({ capability: "background-task", operation: method, resourceKind: "task", resource: `${pluginId}:${serviceId}` }, signal);
          const fn = host.channel[method.slice("channel.".length) as "runReply"];
          return await withSecurityContext({ ...currentSecurityContext()!, signal }, () => fn({ ...value, cwd: projectDir }));
        }
        case "channel.shutdownReplyWorkers": host.channel.shutdownReplyWorkers(projectDir); return;
        case "extensions.replaceResource": {
          if (options.localModule && typeof value?.stage === "string") {
            const stagingRoot = join(data.project!, "worker-staging");
            if (!isSameOrInsideDirectory(stagingRoot, value.stage)) throw new Error("Invalid staged resource path");
            const { cpSync } = await import("node:fs");
            return await host.extensions.replaceResource({ ...value, writeStage: target => cpSync(value.stage, target, { recursive: true }) });
          }
          if (!value || value.scope !== "project" || !["app", "plugin", "skill"].includes(value.kind) || !Array.isArray(value.files)
            || value.files.length > 2000 || value.resourceId === pluginId && value.kind === extensionKind) throw new Error("Invalid worker resource transaction");
          const files = new Map<string, Buffer>(); let bytes = 0;
          for (const file of value.files) {
            if (typeof file.path !== "string" || typeof file.data !== "string" || file.path.split(/[\\/]/).some((part: string) => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part))) throw new Error("Invalid staged file path");
            const data = Buffer.from(file.data, "base64"); bytes += data.length;
            if (bytes > 2 * 1024 * 1024 || files.has(file.path)) throw new Error("Staged resource exceeds transfer limit or duplicates a path");
            files.set(file.path, data);
          }
          const permitted = await getSecurityRuntime(projectDir).approvals.request({
            capability: "extension.install", operation: "worker.resource.replace", resource: { kind: "generic", value: `${value.kind}:${value.resourceId}` },
            principal: createSystemPrincipal({ projectId: projectDir, projectPath: projectDir, chain }),
            source: extensionKind, parentRequestId: principal.requestId, constraints, approvalRequired: true
          }, undefined, AbortSignal.any([signal, controller.signal]), readProjectRuntimeSettings(projectDir).approvalMode !== "off");
          if (permitted.effect !== "allow") throw new Error("Worker resource replacement was denied");
          return await replaceManagedResource({ projectDir, kind: value.kind, scope: "project", resourceId: value.resourceId, overwrite: value.overwrite === true,
            writeStage(stagePath) { for (const [name, data] of files) { const file = join(stagePath, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data); } } });
        }
        case "resources.changed": return await options.onResourcesChanged?.(envelope?.callId);
        default: throw new Error(`Host operation is not exposed to extension workers: ${method}`);
      }
      });
    };
    worker = options.localModule && !managedModule ? await LocalExtensionWorker.start(dispatch) : await RunnerWorker.start(getSecurityRuntime(projectDir).broker, authorization!, plan, dispatch);
    worker.onclose = () => { options.onClose?.(); void cleanup(); };
    const entryRelative = relative(options.pluginPath, options.entryPath);
    if (!isSameOrInsideDirectory(options.pluginPath, options.entryPath)) throw new Error("Plugin entry must remain inside its approved code directory");
    const releaseStartup = options.localModule && !managedModule && worker instanceof LocalExtensionWorker ? worker.retain() : undefined;
    let initialized: any;
    try {
      initialized = await worker.rpc.call("extension.init", {
        projectDir: plan.projectDir, localModule: options.localModule, managedModule, moduleRuntime: options.localModule || managedModule,
        extensionKind, pluginId, serviceId, pluginPath: plan.pluginPath, data: workerData,
        entryPath: plan.pluginPath !== options.pluginPath ? `${plan.pluginPath}/${entryRelative.replaceAll("\\", "/")}` : options.entryPath,
        startName: options.startName, stopName: options.stopName,
        resource: { ...resource, path: plan.pluginPath }, config: extensionConfigState(projectDir, agentDir, resource),
        hostPaths: options.localModule && !managedModule ? host.paths : undefined
      }, { timeoutMs: 15_000 });
    } finally { releaseStartup?.(); }
    return {
      rpc: worker.rpc,
      url: initialized?.url,
      get pid() { return worker.pid; },
      retain: () => worker instanceof LocalExtensionWorker ? worker.retain() : () => {},
      start: () => worker.rpc.call("extension.start"),
      async stop(reason) {
        try { await worker.rpc.call("extension.stop", { reason }, { timeoutMs: 5000 }); }
        finally { await cleanup(); await worker.close(); }
      }
    };
  } catch (error) { await cleanup(); await worker!?.close(); throw error; }
}
