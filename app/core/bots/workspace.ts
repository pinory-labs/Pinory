import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createEditToolDefinition } from "../pi-tools.ts";
import { z } from "zod";
import { botTaskCommand, type BotTaskPort } from "../../../resources/extension-runtime/bot-task-contract.ts";
import type { BotInference } from "../../../resources/extension-runtime/bot-ai-contract.ts";
import { isBotAttachmentName } from "../../shared/bots.ts";
import { buildDir } from "../paths.ts";
import { bindPiRuntimeDeclarations, contextSnapshot } from "../pi-runtime-declarations.ts";
import { botWorkspaceRoot, type BotRetainedStorage } from "../security/sandbox/task-workspace.ts";
import { workspaceCheckpointMethod } from "../security/sandbox/overlay-work-changes.ts";
import { createPiRuntimeWorker } from "../security/pi-runtime-worker.ts";
import { McpToolCatalog, prepareMcpArguments } from "../mcp-tool-catalog.ts";
import { mcpToolPrefix } from "../mcp-tool-definition.ts";
import type { UiMcpToolConfig } from "../types.ts";
import { WorkerRpc } from "../security/worker-rpc.ts";
import type { BotExecutionAssets } from "./capabilities.ts";
import { BotRunFailure } from "./failure.ts";
import { botStdioMcpAuthorization } from "./mcp-authorization.ts";
import type { CommandAuthorization, CommandOrigin } from "../security/noninteractive-command.ts";
import { botFileSegments, type BotWorkerInitialization, type TaskFile } from "./task-files.ts";
import type { CredentialBrowserCall } from "./package-browser.ts";
import { botFileChunkSize, botRetainedTreeNames, botRetainedTrees, sameWorkEntry, validateBotTree,
  type BotFileTree, type BotRetainedTree, type BotWorkCheckout, type BotWorkDelta, type BotWorkFile } from "./workspace-contract.ts";

import { openBotTask, placeBotTaskFile, withBotWorkerStartup, type StagedBotTask } from "./task-launch.ts";
import { botWorkspaceTools } from "./workspace-tools.ts";
import { invokePiContextOperation, readPiContextRequest } from "../pi-runtime-context.ts";

const workerPath = join(buildDir, "bot", "worker.mjs");
const prepareEditArguments = createEditToolDefinition("/workspace").prepareArguments;
// The outer run deadline still applies. Concurrent workers under the fixed
// pool quota can take longer to initialize than a tool invocation.
const workerStartupTimeoutMs = 45_000;
type RuntimeDeclaration = Awaited<ReturnType<ReturnType<typeof createPiRuntimeWorker>["register"]>>;
function builtinDeclaration() {
  // Serialize through the same path as tools declared inside the worker. Only
  // metadata is retained; the host never calls the local filesystem callbacks.
  return createPiRuntimeWorker(() => {}).register([pi => {
    for (const tool of botWorkspaceTools()) pi.registerTool(tool);
  }]);
}
export type BotWorkspace = {
  bind(pi: ExtensionAPI): Promise<void>;
  stageGenerated(file: TaskFile): Promise<string>;
  outputs(): Promise<TaskFile[]>;
  checkpoint?(tree: BotRetainedTree): Promise<BotWorkDelta | undefined>;
  finish?(): Promise<void>;
  close(): Promise<void>;
};
export type BotWorkspaceRequest = {
  sourceProject?: string;
  assets?: BotExecutionAssets;
  attachments: readonly TaskFile[];
  references: readonly TaskFile[];
  work?: BotWorkCheckout;
  runtimeData?: BotWorkCheckout;
  retainedFilesRoot?: string;
  signal: AbortSignal;
  assertSource: () => void;
  tasks?: BotTaskPort;
  inference?: BotInference;
  authorizeCommand?: CommandAuthorization;
  credentialWorkflow?: CredentialBrowserCall;
};

/** Start at most one isolated process per run. Host ports are bound to this run. */
export class IsolatedBotWorkspace implements BotWorkspace {
  private readonly request: BotWorkspaceRequest;
  private runtime?: Promise<{ task: StagedBotTask; rpc: WorkerRpc; declaration: RuntimeDeclaration }>;
  private readonly piCalls = new Map<string, { ctx: ExtensionContext; signal: AbortSignal }>();
  private finished?: Promise<void>;
  private closed?: Promise<void>;
  private constructor(request: BotWorkspaceRequest) { this.request = request; }

  private connect(task: StagedBotTask) {
    const request = this.request;
    const { execution } = task;
    let stderrTail = "";
    execution.process.stderr.on("data", chunk => {
      // Keep diagnostics bounded. The worker can emit arbitrary package output,
      // so never buffer its full stderr stream in the long-lived host process.
      stderrTail = (stderrTail + String(chunk)).slice(-4096);
    });
    const hasTasks = request.assets?.hostCapabilities.some(capability => capability.id === "tasks");
    return new WorkerRpc(execution.process.stdout, execution.process.stdin, (method, { value, signal }) => {
      const lifetime = AbortSignal.any([request.signal, signal]);
      lifetime.throwIfAborted();
      request.assertSource();
      if (method === "bot.dependencies") return task.activate(z.string().max(256).parse(value));
      if (method === "pi.context") {
        const input = readPiContextRequest(value);
        const call = this.piCalls.get(input.callId);
        if (!call) throw new Error("Pi callback context is unavailable");
        return invokePiContextOperation(call.ctx, input.operation, input.args, { ui: false,
          signal: AbortSignal.any([lifetime, call.signal]), authorizeSession: () => request.assertSource() });
      }
      if (method === "bot.browserWorkflow") {
        if (!request.credentialWorkflow) throw new Error("作者没有允许此 Bot 使用浏览器凭据");
        if (Buffer.byteLength(JSON.stringify(value ?? null)) > 24 * 1024) throw new Error("凭据工作流参数过大");
        return request.credentialWorkflow(value, lifetime);
      }
      if (method === "bot.task") {
        if (!hasTasks || !request.tasks) throw new Error("此 Bot 对话没有任务管理权限");
        return request.tasks.manage(botTaskCommand.parse(value), lifetime);
      }
      if (method === "bot.infer") {
        if (!request.inference) throw new Error("当前 Bot 没有可用模型推理接口");
        const input = z.strictObject({
          prompt: z.string().min(1).max(100_000),
          systemPrompt: z.string().max(100_000).optional(),
          maxTokens: z.number().int().min(1).max(4096).optional(),
        }).parse(value);
        return request.inference(input, lifetime);
      }
      if (method === "bot.authorizeCommand") {
        if (!request.authorizeCommand) throw new Error("来源 Agent 的命令审批策略没有授权此操作");
        const input = z.strictObject({
          command: z.string().min(1).max(64 * 1024),
          extensionId: z.string().min(1).max(96).optional(),
          extensionKind: z.enum(["app", "plugin"]).optional(),
        }).parse(value);
        const origin: CommandOrigin = input.extensionId && input.extensionKind
          ? { source: input.extensionKind, extensionId: input.extensionId, extensionKind: input.extensionKind }
          : { source: "pi" };
        if ((input.extensionId === undefined) !== (input.extensionKind === undefined))
          throw new Error("扩展命令的来源身份不完整");
        if (input.extensionId && !request.assets?.extensions.some(extension =>
          extension.package?.id === input.extensionId && extension.package?.kind === input.extensionKind))
          throw new Error("命令来源未启用或已撤销");
        return request.authorizeCommand(input.command, origin, lifetime);
      }
      throw new Error("Bot 工作区 RPC 不支持此操作");
    }, 24 * 1024 * 1024, () => {
      const diagnostic = stderrTail.trim();
      return new Error(`Bot worker disconnected (exit=${execution.process.exitCode}, signal=${execution.process.signalCode ?? "none"})`
        + (diagnostic ? `: ${diagnostic}` : ""));
    });
  }

  static async open(request: BotWorkspaceRequest): Promise<BotWorkspace> {
    request.signal.throwIfAborted();
    request.assertSource();
    return new IsolatedBotWorkspace(request);
  }

  private stageTask() {
    const request = this.request;
    // The pool mount stays stable. Only the conversation checkout grants keys to individual trees.
    const checkouts = { work: request.work, runtime: request.runtimeData };
    const root = request.work?.storage?.root ?? request.runtimeData?.storage?.root ?? request.retainedFilesRoot;
    const keys: Partial<Record<BotRetainedTree, string>> = {};
    for (const tree of botRetainedTreeNames) {
      const receipt = checkouts[tree]?.storage;
      if (receipt && receipt.root !== root) throw new Error("Bot 暂存目录不一致");
      if (receipt?.key) keys[tree] = receipt.key;
    }
    const storage: BotRetainedStorage | undefined = root ? { root, keys } : undefined;
    return openBotTask({ entry: workerPath, sourceProject: request.sourceProject ?? request.assets?.sourceProject ?? botWorkspaceRoot,
      sourceMounts: request.assets?.sourceMounts ?? [], storage, signal: request.signal, assertAllowed: request.assertSource,
      stage: async directory => {
        for (const target of Object.values(request.assets?.extensionDataViews ?? {})) {
          const name = target.match(/^\/workspace\/extension-data\/((?:app|plugin|skill)-[a-f0-9]{20})$/)?.[1];
          if (!name) throw new Error("Bot 扩展数据视图无效");
          await mkdir(join(directory, "extension-data", name), { recursive: true, mode: 0o755 });
        }
        if (storage && !storage.root.endsWith("private.bot-files"))
          await mkdir(storage.root, { recursive: true, mode: 0o700 });
        for (const tree of botRetainedTreeNames) {
          const checkout = checkouts[tree];
          if (!checkout?.entries.length && !keys[tree]) continue;
          const previous = validateBotTree(tree, checkout?.entries ?? []);
          const baseline = join(directory, botRetainedTrees[tree].baseline.slice("/workspace/".length));
          await mkdir(baseline, { recursive: true, mode: 0o755 });
          await writeFile(join(baseline, "index.json"), JSON.stringify(previous), { flag: "wx", mode: 0o644 });
          if (keys[tree]) await mkdir(join(baseline, "tree"), { mode: 0o755 });
          else for (const [index, entry] of previous.entries()) {
            request.signal.throwIfAborted();
            if (entry.sha !== null) await writeFile(join(baseline, String(index)), checkout!.read(entry.name),
              { flag: "wx", mode: 0o644, signal: request.signal });
          }
        }
        for (const { name, content } of request.assets?.files ?? []) await placeBotTaskFile(directory, name, content);
        for (const [folder, files] of [["input/attachments", request.attachments], ["reference", request.references]] as const) {
          const target = join(directory, ...folder.split("/"));
          await mkdir(target, { recursive: true, mode: 0o755 });
          for (const { name, content } of files) {
            if (!isBotAttachmentName(name)) throw new Error("Bot 输入文件名称无效");
            await writeFile(join(target, name), content, { flag: "wx", mode: 0o644 });
          }
        }
      } });
  }

  private start() {
    if (this.closed || this.finished) throw new Error("Bot 工作区已停止");
    return this.runtime ??= this.startRuntime();
  }

  private async startRuntime() {
    const { signal, assets, assertSource } = this.request;
    signal.throwIfAborted();
    assertSource();
    const input: BotWorkerInitialization = {
      extensions: assets?.extensions ?? [],
      skills: (assets?.skills ?? []).map(skill => ({ id: skill.name, filePath: skill.path,
        runtimeRoot: assets?.skillRuntimeRoots?.get(skill.name),
        sourceDataTarget: assets?.extensionDataViews?.[`skill:${skill.name}`] })),
      hostCapabilities: assets?.hostCapabilities ?? [],
    };
    let task: StagedBotTask | undefined;
    let rpc: WorkerRpc | undefined;
    try {
      const options = { signal, timeoutMs: workerStartupTimeoutMs };
      const active = await withBotWorkerStartup(this.request.sourceProject ?? assets?.sourceProject ?? botWorkspaceRoot, signal, async () => {
        task = await this.stageTask();
        rpc = this.connect(task);
        await rpc.call("bot.ready", undefined, options);
        return { task, rpc };
      });
      const declaration = await active.rpc.call<RuntimeDeclaration>("bot.init", input, options);
      return { ...active, declaration };
    } catch (error) {
      rpc?.close();
      await task?.close();
      throw error;
    }
  }

  private async call<T>(method: string, body: object, options: { signal: AbortSignal; timeoutMs: number }): Promise<T> {
    options.signal.throwIfAborted();
    const { rpc } = await this.start();
    return rpc.call<T>(method, body, options);
  }

  async bind(pi: ExtensionAPI) {
    const { signal, assets, assertSource } = this.request;
    // Factories can contribute tools and hooks before the first request.
    // Built-in and manifest-declared tools need a task only upon use.
    const declaration = assets?.extensions.some(extension => extension.entries.length)
      ? (await this.start()).declaration : await builtinDeclaration();
    bindPiRuntimeDeclarations(pi, declaration, async (method, value, ctx, options) => {
      if (!options?.shutdown) assertSource();
      const callSignal = options?.signal && !options.shutdown ? AbortSignal.any([signal, options.signal]) : signal;
      const body = typeof value === "function" ? value() : value;
      const callId = randomUUID();
      this.piCalls.set(callId, { ctx, signal: callSignal });
      try {
        return await this.call(method, { ...body, callId, context: contextSnapshot(ctx) },
          { signal: callSignal, timeoutMs: options?.shutdown ? 3000 : this.request.credentialWorkflow ? 65_000 : 45_000 });
      } finally { this.piCalls.delete(callId); }
    }, undefined, false, name => name === "edit" ? prepareEditArguments : undefined,
    new Set(botWorkspaceTools().map(tool => tool.name)));
    const packages = (assets?.extensions ?? []).filter(extension => extension.package?.servers.length);
    const catalog = new McpToolCatalog(pi);
    const callSignal = (child?: AbortSignal) => {
      assertSource();
      return child ? AbortSignal.any([signal, child]) : signal;
    };
    pi.on("session_start", () => {
      catalog.reset();
      for (const { package: pkg, label } of packages) {
        if (!pkg) continue;
        for (const server of pkg.servers) {
          const id = mcpToolPrefix(pkg.kind, pkg.id, server.name);
          const stdio = "transport" in server && (server.transport === "command" || server.transport === "stdio");
          const source = assets?.stdioMcpSources?.get(id);
          const authorize = source && assets ? botStdioMcpAuthorization(assets.sourceProject, source) : undefined;
          const policy = async (child?: AbortSignal, name?: string) => {
            const current = callSignal(child);
            if (stdio && !authorize) throw new Error("缺少来源 Agent 的 MCP 服务授权");
            await authorize?.(current, name);
            return current;
          };
          const plan = { pluginId: pkg.id, pluginName: label, serverName: server.name, config: server, toolPrefix: id };
          catalog.add({ plan, tools: server.tools,
            discover: async child => this.call<UiMcpToolConfig[]>("mcp.list", { id }, { signal: await policy(child), timeoutMs: 90_000 }),
            execute: tool => async (_id, args, child) => this.call("mcp.call", { id, name: tool.name,
              args: prepareMcpArguments(args, tool.inputSchema) }, { signal: await policy(child, tool.name), timeoutMs: Math.max(90_000, (server.toolTimeouts?.[tool.name] ?? server.requestTimeoutMs ?? 30_000) + 30_000) }),
          });
        }
      }
      catalog.activate();
    });
  }

  async stageGenerated(file: TaskFile) {
    this.request.signal.throwIfAborted();
    this.request.assertSource();
    const name = botFileSegments(file.name).at(-1)!;
    const path = await this.call<string>("bot.importOutput", { name, data: Buffer.from(file.content).toString("base64") },
      { signal: this.request.signal, timeoutMs: 5000 });
    if (typeof path !== "string" || !/^\/workspace\/scratch\/previous-[A-Za-z0-9]+\/[^/]+$/.test(path) || !path.endsWith(`/${name}`))
      throw new Error("Bot 工作副本的路径无效");
    return path;
  }

  private async read(rpc: WorkerRpc, tree: BotFileTree, entry: BotWorkFile) {
    const content = Buffer.allocUnsafe(entry.size);
    for (let offset = 0; offset < entry.size; offset += botFileChunkSize) {
      const size = Math.min(entry.size - offset, botFileChunkSize);
      const text: unknown = await rpc.call("bot.fileChunk", { tree, name: entry.name, offset },
        { signal: this.request.signal, timeoutMs: 10_000 });
      if (typeof text !== "string" || text.length !== Math.ceil(size / 3) * 4) throw new BotRunFailure("delivery", "broken_file_chunk");
      const bytes = Buffer.from(text, "base64");
      if (bytes.length !== size) throw new BotRunFailure("delivery", "broken_file_chunk");
      content.set(bytes, offset);
    }
    if (createHash("sha256").update(content).digest("hex") !== entry.sha) throw new BotRunFailure("delivery", "file_digest_mismatch");
    return content;
  }

  async outputs(): Promise<TaskFile[]> {
    if (!this.runtime) return [];
    this.request.assertSource();
    const { rpc } = await this.runtime;
    const entries = validateBotTree("output", await rpc.call("bot.listFiles", { tree: "output" },
      { signal: this.request.signal, timeoutMs: 20_000 }));
    const files: TaskFile[] = [];
    for (const entry of entries) {
      if (entry.sha === null) throw new BotRunFailure("delivery", "unexpected_output_directory");
      files.push({ name: entry.name, content: await this.read(rpc, "output", entry) });
    }
    return files;
  }

  async checkpoint(tree: BotRetainedTree): Promise<BotWorkDelta | undefined> {
    if (!this.runtime) return;
    this.request.assertSource();
    const { rpc } = await this.runtime;
    const previous = new Map((tree === "work" ? this.request.work : this.request.runtimeData)?.entries.map(entry => [entry.name, entry]));
    const changed = new Map<string, Uint8Array>();
    const { entries: manifest, reusedBytes } = await rpc.call<{ entries: unknown; reusedBytes: number }>(workspaceCheckpointMethod,
      { tree }, { signal: this.request.signal, timeoutMs: 20_000 });
    const entries = validateBotTree(tree, manifest);
    if (process.env.PINORY_TRACE_CONTAINER_COMMANDS === "1" && Number.isSafeInteger(reusedBytes))
      console.info("[Pinory] Bot workspace checkpoint", { tree, entries: entries.length, reusedBytes });
    for (const entry of entries)
      if (entry.sha !== null && !sameWorkEntry(previous.get(entry.name), entry)) changed.set(entry.name, await this.read(rpc, tree, entry));
    return { entries, changed };
  }

  finish() {
    return this.finished ??= (async () => {
      if (!this.runtime) return;
      const { rpc } = await this.runtime;
      await rpc.call<void>("bot.shutdown", {}, { signal: this.request.signal, timeoutMs: 5000 });
    })();
  }

  close(): Promise<void> {
    return this.closed ??= (async () => {
      // A failed initialization already closed its task.
      const active = await this.runtime?.catch(() => undefined);
      if (!active) return;
      const { rpc, task } = active;
      if (!this.request.signal.aborted)
        await (this.finished ?? rpc.call("bot.shutdown", {}, { timeoutMs: 250 })).catch(() => {});
      rpc.close();
      await task.close();
    })();
  }

}
