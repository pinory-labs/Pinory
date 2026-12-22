/** Entrypoint of the detached Linux process. No project Host API is installed. */
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createLocalBashOperations } from "../pi-tools.ts";
import { createPiRuntimeWorker } from "../security/pi-runtime-worker.ts";
import { WorkerRpc } from "../security/worker-rpc.ts";
import { botFileSegments, type BotWorkerInitialization } from "./task-files.ts";
import { botWorkRoot } from "./workspace-contract.ts";
import { BotTaskFileExport, restoreRetainedTrees } from "./workspace-files-worker.ts";
import type { BotPackageMcpRuntime } from "./package-mcp.ts";
import { workspaceCheckpointMethod } from "../security/sandbox/overlay-work-changes.ts";
import { prepareSkillShellCommand } from "../skill-runtime.ts";
import { extensionDataEnvironment } from "../../../resources/extension-runtime/extension-data.ts";
import { prepareBotExtensionData } from "./runtime-data.ts";
import { loadBotPackage, prepareBotPackageCommand, setBotPackageLoader } from "./package-process.ts";
import { botWorkspaceTools } from "./workspace-tools.ts";

const traceStartup = process.env.PINORY_TRACE_BOT_STARTUP === "1";
delete process.env.PINORY_TRACE_BOT_STARTUP;
function trace(phase: string, fields: Record<string, number>) {
  if (traceStartup) process.stderr.write(`[bot-startup] ${JSON.stringify({ phase, at: Date.now(), ...fields })}\n`);
}
trace("worker-entry", { nodeStartupMs: process.uptime() * 1000 });
const cwd = "/workspace";
if (process.cwd() !== cwd) throw new Error("Bot worker requires an isolated workspace");
const protocolWrite = process.stdout.write.bind(process.stdout);
const output = new Writable({ write(chunk, _encoding, done) { protocolWrite(chunk, done); } });
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

const runtime = createPiRuntimeWorker(() => {}, (callId, operation, args) =>
  rpc.call("pi.context", { callId, operation, args }));
let initialized = false;
let packages: Promise<BotPackageMcpRuntime> | undefined;
let fileExport: BotTaskFileExport;
let input: BotWorkerInitialization;
function packageRuntime() {
  return packages ??= (async () => {
    const { BotPackageMcpRuntime } = await import("./package-mcp.ts");
    const runtime = new BotPackageMcpRuntime(input.hostCapabilities ?? [],
      (request, callSignal) => rpc.call("bot.task", request, { signal: callSignal, timeoutMs: 12_000 }),
      async (command, origin, callSignal) => {
        await rpc.call("bot.authorizeCommand", { command,
          ...(origin.extensionId && origin.extensionKind ? { extensionId: origin.extensionId, extensionKind: origin.extensionKind } : {}) },
        { signal: callSignal, timeoutMs: 15_000 });
      }, (request, callSignal) => rpc.call("bot.infer", request, { signal: callSignal, timeoutMs: 120_000 }),
      (args, callSignal) => rpc.call("bot.browserWorkflow", args, { signal: callSignal, timeoutMs: 60_000 }));
    try {
      for (const extension of input.extensions) runtime.add(extension);
      return runtime;
    } catch (error) {
      await runtime.close();
      throw error;
    }
  })();
}
const rpc: WorkerRpc = new WorkerRpc(process.stdin, output, async (method, { value, signal }) => {
  if (method === "bot.ready") return;
  if (method === "bot.init") {
    if (initialized) throw new Error("Bot runtime already initialized");
    initialized = true;
    const restorationStarted = performance.now();
    fileExport = new BotTaskFileExport(await restoreRetainedTrees(signal));
    const restored = performance.now();
    process.chdir(botWorkRoot);
    process.env.PINORY_PROJECT_DIR = botWorkRoot;
    process.env.PINORY_AGENT_DIR = "/workspace/scratch";
    process.env.PINORY_RUNNER_MANAGED = "1";
    process.env.PINORY_BROWSER_GLOBAL_ACCOUNTS = "0";
    input = value as BotWorkerInitialization;
    setBotPackageLoader(root => rpc.call("bot.dependencies", root, { timeoutMs: 30_000 }));
    const supported: ExtensionFactory = pi => {
      // Same Pi tool definitions used by Agent; cwd, mounts and network are supplied by Supervisor.
      const localBash = createLocalBashOperations();
      const authorizedBash = { exec: async (command: string, cwd: string, options: Parameters<typeof localBash.exec>[2]) => {
        await rpc.call("bot.authorizeCommand", { command }, { signal: options.signal, timeoutMs: 15_000 });
        const env = { ...options.env };
        const signal = options.signal ?? new AbortController().signal;
        const rewritten = await prepareSkillShellCommand(command, cwd, input.skills, async invocation => {
          const skill = input.skills.find(skill => skill.id === invocation.skillId);
          const root = skill?.runtimeRoot ?? invocation.skillRoot;
          const script = join(root, invocation.scriptRelativePath);
          const prepared = await prepareBotPackageCommand({ executable: invocation.interpreter.value,
            arguments: [script], environment: invocation.environment }, root, signal);
          const data = prepareBotExtensionData(invocation.skillId, "skill", skill?.sourceDataTarget);
          Object.assign(env, prepared.env, extensionDataEnvironment(invocation.skillId, "skill", data));
          return { executable: prepared.executable, script };
        });
        return await localBash.exec(rewritten, cwd, { ...options, env });
      } };
      // Read/search tools see only the sanitized task view. Write/edit and the
      // working directory stay inside the Bot-owned project tree.
      for (const tool of botWorkspaceTools(authorizedBash)) pi.registerTool(tool);
    };
    const factories: ExtensionFactory[] = [supported];
    for (const extension of input.extensions) {
      if (!extension.entries.length) continue;
      try {
        // Native factory imports can use the extension SDK at module scope.
        await packageRuntime();
        const ready = extension.package && await loadBotPackage(extension.package.directory);
        for (const entry of extension.entries) {
          let module;
          try { module = await import(pathToFileURL(entry).href); }
          catch (error) {
            if (ready?.missingNode &&
                error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND") continue;
            throw error;
          }
          if (typeof module.default !== "function") throw new Error("默认导出必须是 Pi 扩展工厂");
          factories.push(async pi => {
            try { await module.default(pi); }
            catch { throw new Error(`「${extension.label}」的 Pi 扩展无法在受限空间注册工具`); }
          });
        }
      } catch (error) { throw new Error(`「${extension.label}」的扩展入口无法在受限环境加载：${error instanceof Error ? error.message : "未知错误"}`, { cause: error }); }
    }
    const declaration = await runtime.register(factories);
    trace("worker-ready", { restoreMs: restored - restorationStarted, registerMs: performance.now() - restored });
    return declaration;
  }
  if (!initialized) throw new Error("Bot runtime not initialized");
  if (method === "mcp.list") return (await packageRuntime()).list(value.id, signal);
  if (method === "mcp.call") return (await packageRuntime()).call(value.id, value.name, value.args, signal);
  if (method === "pi.execute") return runtime.execute({ ...value, cwd: botWorkRoot }, signal);
  if (method === "pi.event") return runtime.event({ ...value, cwd: botWorkRoot }, signal);
  if (method === "bot.shutdown") { await (await packages?.catch(() => undefined))?.close(); return; }
  if (method === "bot.importOutput") {
    if (typeof value?.name !== "string" || botFileSegments(value.name).length !== 1 || typeof value.data !== "string")
      throw new Error("工作副本无效");
    const bytes = Buffer.from(value.data, "base64");
    if (bytes.length > 8 * 1024 * 1024) throw new Error("工作副本过大");
    const directory = await mkdtemp(`${cwd}/scratch/previous-`);
    const path = join(directory, value.name);
    await writeFile(path, bytes, { flag: "wx", mode: 0o600, signal });
    return path;
  }
  if (method === workspaceCheckpointMethod) {
    if (value?.tree !== "work" && value?.tree !== "runtime") throw new Error("Bot 暂存空间无效");
    return fileExport.checkpoint(value.tree, signal, value.changes);
  }
  if (method === "bot.listFiles" || method === "bot.fileChunk") {
    if (value?.tree !== "work" && value?.tree !== "runtime" && value?.tree !== "output") throw new Error("Bot 文件空间无效");
    return method === "bot.listFiles" ? fileExport.list(value.tree, signal)
      : fileExport.chunk(value.tree, value.name, value.offset);
  }
  throw new Error("Unsupported Bot runtime operation");
}, 24 * 1024 * 1024);
rpc.onclose = () => process.exit(0);
