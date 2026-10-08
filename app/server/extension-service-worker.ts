import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "../core/path-utils.ts";
import { authorizeExecutionAsync, type ExecutionRequest } from "../core/execution-policy.ts";
import { createExtensionHostApi } from "../core/extension-host-api.ts";
import { getSecurityRuntime } from "../core/security/runtime.ts";
import { ExecutionRunner, type AuthorizedExecution, type ManagedExecutionProcess } from "../core/security/runner.ts";
import { RunnerWorker, planRunnerWorker } from "../core/security/worker-client.ts";
import { withSecurityContext } from "../core/security/context.ts";
import type { HostMcpConnection } from "../core/mcp-client.ts";
import { createMcpConnection } from "../core/mcp-client.ts";
import { createSystemPrincipal } from "../core/security/broker.ts";
import { replaceManagedResource } from "../core/extension-lifecycle-coordinator.ts";
import { readProjectRuntimeSettings } from "../core/project-settings.ts";
import { discoverExtensionResources, extensionConfigState } from "../core/extension-discovery.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { isExecutionCapability } from "../shared/execution-capabilities.ts";
import { agentDir } from "../core/paths.ts";

export type ExtensionServiceWorker = { pid: number | undefined; start: () => Promise<void>; stop: (reason: "reload" | "shutdown") => Promise<void> };

export async function createExtensionServiceWorker(options: {
  extensionKind?: ExtensionKind; projectDir: string; pluginId: string; serviceId: string; entryPath: string; pluginPath: string;
  startName: string; stopName?: string; authorization: AuthorizedExecution;
}): Promise<ExtensionServiceWorker> {
  const { projectDir, pluginId, serviceId, authorization } = options;
  const extensionKind = options.extensionKind ?? "plugin";
  const resource = discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true }).find(item => item.kind === extensionKind && pathKey(item.path) === pathKey(options.pluginPath));
  if (!resource?.enabled || resource.error) throw new Error("Extension service is unavailable");
  const pluginManifest = resource.manifest;
  const directoryAccess = pluginManifest.directoryAccess;
  const installationScope = resource.scope;
  const plan = planRunnerWorker(projectDir, authorization, options.pluginPath);
  const constraints = authorization.result.snapshot.effectiveConstraints;
  const host = createExtensionHostApi({ extensionId: pluginId, cwd: projectDir, extensionKind });
  const chain = [...authorization.request.principal.chain.filter(item => item.kind !== extensionKind),
    authorization.request.principal.chain.find(item => item.kind === extensionKind && item.id === pluginId) ?? { kind: extensionKind, id: pluginId, label: pluginManifest.name }];
  const children = new Map<string, ManagedExecutionProcess>();
  const connections = new Map<string, HostMcpConnection>();
  const subscriptions = new Map<string, { owner: string; stop: () => Promise<void> }>();
  const controller = new AbortController();
  let unregister: (() => void) | undefined;
  let worker: RunnerWorker;
  let cleanupPromise: Promise<void> | undefined;

  const hostPath = (path?: string): string => {
    const candidate = path === undefined ? projectDir : plan.projectDir === "/workspace" && (path === "/workspace" || path.startsWith("/workspace/"))
      ? resolve(projectDir, path.slice("/workspace/".length)) : resolve(projectDir, path);
    if (constraints.roots?.length && !constraints.roots.some(root => isSameOrInsideDirectory(root, candidate))) {
      throw new Error("Plugin worker path is outside its authorized directory roots");
    }
    return candidate;
  };
  const bounded = (value: unknown, limit: number | undefined, fallback: number) => {
    if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)) throw new Error("Invalid worker limit");
    return Math.min(typeof value === "number" ? value : fallback, limit ?? fallback);
  };
  const authorize = (request: Omit<ExecutionRequest, "projectDir" | "source">, signal?: AbortSignal) => authorizeExecutionAsync({
    ...request, projectDir, source: extensionKind, background: true, chain,
    directoryAccess, extensionId: pluginId, extensionKind,
    extensionDataScopes: pluginManifest.dataScopes, extensionInstallationScope: installationScope,
    sessionId: authorization.request.principal.sessionId, taskId: authorization.request.principal.taskId,
    parentRequestId: authorization.request.principal.requestId,
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    constraints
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
    const permitted = await authorize({ capability: "command-execute", operation: start ? "plugin.command.start" : "plugin.command", command: commandText }, signal);
    const effectiveConstraints = permitted.result.snapshot.effectiveConstraints;
    const cwd = requestedCwd ?? effectiveConstraints.roots?.[0] ?? projectDir;
    if (effectiveConstraints.roots?.length && !effectiveConstraints.roots.some(root => isSameOrInsideDirectory(root, cwd))) {
      throw new Error("Plugin worker command has no authorized working directory");
    }
    // Backend, roots, source and identity are host-owned, never worker-selected.
    const effective = { ...effectiveConstraints, cwd,
      timeoutMs: bounded(request.timeoutMs, effectiveConstraints.timeoutMs, 300_000),
      maxOutputBytes: bounded(request.maxOutputBytes, effectiveConstraints.maxOutputBytes, 4 * 1024 * 1024) };
    const launch = { executable: request.executable, arguments: request.arguments, cwd,
      env: request.env, stdin: request.stdin, signal: AbortSignal.any([signal, controller.signal]),
      authorization: { ...permitted, result: { ...permitted.result, snapshot: { ...permitted.result.snapshot, effectiveConstraints: effective } } }, constraints: effective };
    const runner = new ExecutionRunner(getSecurityRuntime(projectDir).broker);
    return start ? await runner.start(launch) : await runner.run(launch);
  };

  try {
    worker = await RunnerWorker.start(getSecurityRuntime(projectDir).broker, authorization, plan, async (method, { value, signal }) => {
      if (controller.signal.aborted) throw new Error("Plugin worker is stopping");
      switch (method) {
        case "agent.capture": return await withSecurityContext({ projectDir, chain, constraints, background: true, signal }, () => host.agent.capture(value));
        case "agent.release": return await host.agent.release(value.originId);
        case "agent.start": return await withSecurityContext({ projectDir, chain, constraints, background: true, signal }, () => host.agent.start({ ...value,
          onUpdate: value.subscriptionId ? work => { void worker.rpc.call("agent.update", { id: value.subscriptionId, work }).catch(() => {}); } : undefined }));
        case "agent.read": return await host.agent.read(value.requestId);
        case "agent.cancel": return await host.agent.cancel(value.requestId);
        case "ai.generate": return await withSecurityContext({ projectDir, chain, constraints, background: true, signal }, () => host.ai.generate({ ...value, signal,
          onText: value.streamId ? text => { void worker.rpc.call("ai.text", { id: value.streamId, text }).catch(() => {}); } : undefined }));
        case "browser.call": return await withSecurityContext({ projectDir, chain, constraints, background: true, signal }, () => host.browser.call(value.name, value.args, { signal }));
        case "security.enforceExecution": {
          if (!value || !isExecutionCapability(value.capability)) throw new Error("Unknown worker capability");
          await authorize({ capability: value.capability, operation: value.operation,
            resource: value.resourceKind === "path" || !value.resourceKind ? value.resource ? hostPath(value.resource) : undefined : value.resource,
            resourceKind: value.resourceKind, command: value.command, networkHost: value.networkHost, usesSecret: value.usesSecret }, signal); return;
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
            networkHost: value.config.transport === "stdio" ? undefined : value.config.url }, signal);
          const config = { ...value.config, cwd: requestedCwd ?? permitted.result.snapshot.effectiveConstraints.roots?.[0] ?? projectDir };
          const connection = await createMcpConnection(config, undefined, { extensionKind, extensionId: pluginId, projectDir, authorization: permitted, constraints });
          const id = randomUUID(); connections.set(id, connection);
          connection.onNotification?.(notification => { void worker.rpc.call("mcp.notification", { id, notification }).catch(() => {}); });
          return { id, backend: connection.backend };
        }
        case "mcp.connect": case "mcp.listTools": case "mcp.callTool": case "mcp.close": case "mcp.listResources": case "mcp.readResource": case "mcp.listen": case "mcp.unlisten": {
          const connection = connections.get(value?.id); if (!connection) throw new Error("Unknown MCP handle");
          if (method === "mcp.connect") return await connection.connect();
          if (method === "mcp.listTools") return await connection.listTools({ ...value.options, signal });
          if (method === "mcp.listResources") { if (!connection.listResources) throw new Error("MCP resources unavailable"); return connection.listResources(); }
          if (method === "mcp.readResource") { if (!connection.readResource) throw new Error("MCP resources unavailable"); return connection.readResource(value.params, { ...value.options, signal }); }
          if (method === "mcp.listen") { if (!connection.listen || subscriptions.size >= 32) throw new Error("MCP subscription unavailable"); subscriptions.set(value.subscriptionId, { owner: value.id, stop: await connection.listen(value.uris) }); return; }
          if (method === "mcp.unlisten") { const item = subscriptions.get(value.subscriptionId); if (!item || item.owner !== value.id) throw new Error("Unknown MCP subscription"); await item.stop(); subscriptions.delete(value.subscriptionId); return; }
          if (method === "mcp.callTool") return await withSecurityContext({ projectDir, chain, constraints, background: true, parentRequestId: authorization.request.principal.requestId, signal }, () => connection.callTool(value.params, { ...value.options, signal,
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
          return await withSecurityContext({ projectDir, chain, constraints, background: true, parentRequestId: authorization.request.principal.requestId, signal }, () => fn({ ...value, cwd: projectDir }));
        }
        case "channel.shutdownReplyWorkers": host.channel.shutdownReplyWorkers(projectDir); return;
        case "extensions.replaceResource": {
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
            source: extensionKind, parentRequestId: authorization.request.principal.requestId, constraints, approvalRequired: true
          }, undefined, AbortSignal.any([signal, controller.signal]), readProjectRuntimeSettings(projectDir).approvalMode !== "off");
          if (permitted.effect !== "allow") throw new Error("Worker resource replacement was denied");
          return await replaceManagedResource({ projectDir, kind: value.kind, scope: "project", resourceId: value.resourceId, overwrite: value.overwrite === true,
            writeStage(stagePath) { for (const [name, data] of files) { const file = join(stagePath, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data); } } });
        }
        default: throw new Error(`Host operation is not exposed to plugin workers: ${method}`);
      }
    });
    worker.onclose = () => { void cleanup(); };
    const entryRelative = relative(options.pluginPath, options.entryPath);
    if (!isSameOrInsideDirectory(options.pluginPath, options.entryPath)) throw new Error("Plugin entry must remain inside its approved code directory");
    await worker.rpc.call("extension.init", {
      projectDir: plan.projectDir, extensionKind, pluginId, serviceId, pluginPath: plan.pluginPath,
      entryPath: plan.projectDir === "/workspace" ? `${plan.pluginPath}/${entryRelative.replaceAll("\\", "/")}` : options.entryPath,
      startName: options.startName, stopName: options.stopName
      , resource: { ...resource, path: plan.pluginPath }, config: extensionConfigState(projectDir, agentDir, resource)
    }, { timeoutMs: 15_000 });
    return {
      get pid() { return worker.pid; },
      start: () => worker.rpc.call("extension.start"),
      async stop(reason) {
        try { await worker.rpc.call("extension.stop", { reason }, { timeoutMs: 5000 }); }
        finally { await cleanup(); await worker.close(); }
      }
    };
  } catch (error) { await cleanup(); await worker!?.close(); throw error; }
}
