import { pathToFileURL } from "node:url";
import { isAbsolute, relative } from "node:path";
import type { AppMcpContext } from "../../../resources/extension-runtime/app-server.ts";
import { appMcpProtocolVersion, modelVisibleMcpTool } from "../../shared/mcp-policy.ts";
import { createNetworkMcpClient } from "../mcp-network-client.ts";
import { listMcpToolMetadata, mcpToolPrefix, mcpWireDefinition } from "../mcp-tool-definition.ts";
import { acquireSharedMcpRuntimeTask, releaseSharedMcpRuntimesForOwner, stopSharedMcpRuntime } from "../mcp-runtime-coordinator.ts";
import type { UiMcpToolConfig } from "../types.ts";
import type { HostMcpConnection } from "../mcp-client.ts";
import { connectMcpConnection, piMcpConnection } from "../mcp-connection.ts";
import { modernMcpClient, modernMcpConnection } from "../mcp-modern-client.ts";
import type { BotPackage, BotPackageMcp } from "./task-files.ts";
import type { BotHostCapabilityGrant } from "./host-capabilities.ts";
import { BotPackageHost } from "./package-host.ts";
import { botWorkRoot } from "./workspace-contract.ts";
import { openPackageBusinessMcp } from "./package-business.ts";
import type { BotTaskPort } from "../../../resources/extension-runtime/bot-task-contract.ts";
import type { BotInference } from "../../../resources/extension-runtime/bot-ai-contract.ts";
import type { CommandAuthorization } from "../security/noninteractive-command.ts";
import { extensionDataEnvironment } from "../../../resources/extension-runtime/extension-data.ts";
import { prepareBotPackageCommand } from "./package-process.ts";
import type { CredentialBrowserCall } from "./package-browser.ts";

function missingNodePackage(error: unknown) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ERR_MODULE_NOT_FOUND") return;
  return /^Cannot find package '((?:@[\w.-]+\/)?[\w.-]+)' imported from /u.exec(error.message)?.[1];
}

async function packagedConnection(server: BotPackageMcp, context: AppMcpContext, signal: AbortSignal): Promise<HostMcpConnection> {
  if ("transport" in server && server.transport === "business") {
    const business = await openPackageBusinessMcp(server, context);
    try {
      const connection = await createNetworkMcpClient({
        url: "http://pinory.extension/mcp", transport: "streamable-http", protocolVersion: appMcpProtocolVersion,
        connectionTimeoutMs: server.connectionTimeoutMs, requestTimeoutMs: server.requestTimeoutMs,
      }, (input, init) => business.fetch(new Request(input, init)));
      const close = connection.close.bind(connection);
      connection.close = async () => { try { await close(); } finally { business.close(); } };
      return connection;
    } catch (error) {
      business.close();
      throw error;
    }
  }
  if ("transport" in server) {
    const declaredEnvironment = server.transport === "command"
      ? Object.fromEntries(Object.entries(server.env ?? {}).filter(([key]) =>
        !/^(PINORY_|PI_CODING_AGENT_|HOME$|LD_)/i.test(key))) : undefined;
    const command = server.transport === "stdio" ? { executable: process.execPath, arguments: [server.entry, ...server.args] }
      : await prepareBotPackageCommand({ executable: server.command, arguments: server.args, env: declaredEnvironment,
        environment: server.environment, cwd: server.cwd }, context.packageDir, signal);
    const args = command.arguments ?? [];
    const cwd = command.cwd ?? botWorkRoot;
    const executable = command.executable;
    signal.throwIfAborted();
    const extensionEnvironment = {
      PATH: process.env.PATH ?? "", HOME: "/tmp", PINORY_PROJECT_DIR: botWorkRoot, PINORY_AGENT_DIR: "/workspace/scratch",
      ...command.env,
      ...extensionDataEnvironment(context.extensionId, context.extensionKind, context.pinory.data),
    };
    if (server.protocolVersion === appMcpProtocolVersion) {
      const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio");
      const transport = new StdioClientTransport({ command: executable, args, cwd,
        env: extensionEnvironment, stderr: "ignore", maxBufferSize: 1024 * 1024 });
      return modernMcpConnection(await modernMcpClient(server.connectionTimeoutMs), transport);
    }
    const { StdioTransport } = await import("@earendil-works/pi-mcp");
    const transport = new StdioTransport({ command: executable, args, cwd,
      env: extensionEnvironment,
      inheritEnv: false, maxMessageBytes: 1024 * 1024, maxStderrBytes: 8192, closeTimeoutMs: 200 });
    return piMcpConnection(transport, server);
  }
  const module = await import(pathToFileURL(server.entry).href);
  const handler = module[server.handler] as undefined | ((request: Request, context: AppMcpContext) => Promise<Response>);
  if (typeof handler !== "function") throw new Error(`MCP 入口「${server.name}」无效`);
  return createNetworkMcpClient({
    url: "http://pinory.extension/mcp", transport: "streamable-http", protocolVersion: appMcpProtocolVersion,
    connectionTimeoutMs: server.connectionTimeoutMs, requestTimeoutMs: server.requestTimeoutMs,
  }, async (input, init) => handler(new Request(input, init), context));
}

type PackagedServer = {
  package: NonNullable<BotPackage["package"]>;
  open: () => AppMcpContext["pinory"];
  server: BotPackageMcp;
  tools?: readonly UiMcpToolConfig[];
};

/** Workspace adapter: connect only to the requested service, in this task's namespace. */
export class BotPackageMcpRuntime {
  private readonly lifetime = new AbortController();
  private readonly host: BotPackageHost;
  private readonly servers = new Map<string, PackagedServer>();
  private readonly failures = new Map<string, Error>();
  private remaining = 128 * 1024;
  private readonly ownerId = "bot-workspace";
  private readonly unavailableDependencies = new Set<string>(
    JSON.parse(process.env.PINORY_UNAVAILABLE_NODE_DEPENDENCIES ?? "[]"));
  packageDependenciesReady(directory: string) { return !this.unavailableDependencies.has(directory); }

  constructor(hostCapabilities: readonly BotHostCapabilityGrant[], tasks: BotTaskPort["manage"],
    authorizeCommand?: CommandAuthorization, inference?: BotInference, credentialWorkflow?: CredentialBrowserCall) {
    this.host = new BotPackageHost(this.lifetime.signal, hostCapabilities,
      { tasks: { manage: tasks }, authorizeCommand, inference, credentialWorkflow });
    globalThis.__pinoryExtensionHostApi = this.host.registry;
  }

  add(extension: BotPackage) {
    const pkg = extension.package;
    if (!pkg) return;
    const open = this.host.register(pkg);
    for (const server of pkg.servers) {
      const id = mcpToolPrefix(pkg.kind, pkg.id, server.name);
      if (this.servers.has(id)) throw new Error("扩展服务标识重复");
      if ("entry" in server) {
        const child = relative(pkg.directory, server.entry);
        if (isAbsolute(child) || !child || child === ".." || child.startsWith("../")) throw new Error("Bot MCP 入口无效");
      }
      this.servers.set(id, { server, package: pkg, open, tools: server.tools });
    }
  }

  private async use<T>(id: string, signal: AbortSignal, operation: (connection: HostMcpConnection, entry: PackagedServer, signal: AbortSignal) => Promise<T>) {
    const entry = this.servers.get(id);
    if (!entry) throw new Error("未找到指定的扩展服务");
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    signal.throwIfAborted();
    const previous = this.failures.get(id);
    if (previous) throw previous;
    const { server, package: pkg } = entry;
    const runtimeId = `bot:${id}`;
    const lease = await acquireSharedMcpRuntimeTask({ id: runtimeId, ownerId: this.ownerId, scope: botWorkRoot,
      start: async () => {
        let connection: HostMcpConnection | undefined;
        try {
          connection = await packagedConnection(server, { projectDir: botWorkRoot, packageDir: pkg.directory, extensionId: pkg.id,
            extensionKind: pkg.kind, pinory: entry.open() }, signal);
          signal.throwIfAborted();
          await connectMcpConnection(connection, server.connectionTimeoutMs ?? 15_000, "扩展服务连接超时");
          signal.throwIfAborted();
          return connection;
        } catch (error) {
          await connection?.close().catch(() => {});
          signal.throwIfAborted();
          const dependency = missingNodePackage(error);
          console.warn("[Pinory] Bot MCP 启动失败", `${pkg.kind}:${pkg.id}/${server.name}`,
            dependency?.slice(0, 128) ?? "connection_failed");
          const failure = new Error(dependency && !this.packageDependenciesReady(pkg.directory)
            ? `扩展服务「${pkg.id}/${server.name}」的 Linux 依赖尚未就绪，请作者先在来源项目运行该扩展。`
            : `扩展服务「${pkg.id}/${server.name}」暂时无法启动，请联系作者检查。`);
          this.failures.set(id, failure);
          throw failure;
        }
      }, stop: connection => connection.close() });
    try {
      signal.throwIfAborted();
      return await operation(lease.value, entry, signal);
    } finally { lease.release(); }
  }

  async list(id: string, signal: AbortSignal): Promise<readonly UiMcpToolConfig[]> {
    const entry = this.servers.get(id);
    if (!entry) throw new Error("未找到指定的扩展服务");
    if (entry.tools) return entry.tools.filter(modelVisibleMcpTool);
    return this.use(id, signal, async (connection, { server, package: pkg }, currentSignal) => {
      try {
        return entry.tools = (await listMcpToolMetadata(connection, { signal: currentSignal,
          timeout: server.requestTimeoutMs ?? 10_000 })).filter(modelVisibleMcpTool);
      } catch {
        currentSignal.throwIfAborted();
        void stopSharedMcpRuntime(`bot:${id}`, connection).catch(() => {});
        const failure = new Error(`无法读取扩展服务「${pkg.id}/${server.name}」的工具清单，请联系作者检查。`);
        this.failures.set(id, failure);
        throw failure;
      }
    });
  }

  async call(id: string, name: string, args: Record<string, unknown>, signal: AbortSignal) {
    const entry = this.servers.get(id);
    const tool = entry?.tools?.find(tool => tool.name === name && modelVisibleMcpTool(tool));
    if (!tool) throw new Error("此扩展工具未开放");
    return this.use(id, signal, async (connection, { server, package: pkg }, currentSignal) => {
      let result;
      try {
        result = await connection.callTool({ name, arguments: args },
          { signal: currentSignal, toolDefinition: mcpWireDefinition(tool), timeout: server.toolTimeouts?.[name] ?? server.requestTimeoutMs ?? 30_000 });
      } catch {
        currentSignal.throwIfAborted();
        throw new Error(`扩展服务「${pkg.id}/${server.name}」执行失败，请联系作者检查。`);
      }
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes > Math.min(this.remaining, 50 * 1024))
        throw new Error("扩展结果超出对话长度限制，请缩小查询范围，或将内容保存为文件");
      this.remaining -= bytes;
      const content = result.content.map(item => item.type === "image" ? { type: "image" as const, data: item.data, mimeType: item.mimeType }
        : { type: "text" as const, text: item.type === "text" ? item.text : JSON.stringify(item) });
      if (result.isError) throw new Error(content.filter(item => item.type === "text").map(item => item.text).join("\n").slice(0, 4096) || "扩展操作失败");
      return { content, details: { structuredContent: result.structuredContent } };
    });
  }

  async close() {
    this.lifetime.abort();
    await Promise.allSettled([this.host.close(), releaseSharedMcpRuntimesForOwner(this.ownerId)]);
  }
}
