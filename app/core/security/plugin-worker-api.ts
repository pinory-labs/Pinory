import { extensionDataPath } from "../../../resources/plugin-runtime/extension-data.ts";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import * as background from "../background-service-host.ts";
import { isSameOrInsideDirectory, pathKey } from "../path-utils.ts";
import { readPluginConfigState, readPluginEnableState, readPluginManifest } from "../plugin-manifest.ts";
import { parseChannelSlashCommand } from "../channel/slash-commands.ts";
import type { PinoryHostApi } from "../plugin-host-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";

/** Files and callbacks stay in the worker. Only the enumerated asynchronous
 * operations cross the host RPC boundary. */
export function createWorkerPluginApi(rpc: WorkerRpc, context: { projectDir: string; pluginId: string; pluginPath: string }) {
  const handles = new Map<string, { stdout: PassThrough; stderr: PassThrough }>();
  let notify: ((request: any) => unknown | Promise<unknown>) | undefined;
  const safeId = (value: string) => value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 160);
  const readJson = (file: string) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
  const dataPath = (file: string) => {
    if (!isSameOrInsideDirectory(context.projectDir, file)) throw new Error("Worker data path is outside project");
    return file;
  };
  const remote = (method: string, params?: unknown) => rpc.call(method, params);
  const channel = {
    dataDir: (cwd: string, pluginId: string, channelId: string) => dataPath(join(extensionDataPath(cwd, pluginId), safeId(channelId))),
    readNotificationTarget: (dir: string) => readJson(dataPath(join(dir, "notification-target.json"))),
    writeNotificationTarget: (dir: string, target: unknown) => { dataPath(dir); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "notification-target.json"), JSON.stringify(target)); },
    claimMessage: (dir: string, key: string) => {
      dataPath(dir); const lockDir = join(dir, "processed-locks"); mkdirSync(lockDir, { recursive: true });
      try { closeSync(openSync(join(lockDir, safeId(key) + ".lock"), "wx")); return true; } catch { return false; }
    },
    messageKey: (params: any) => params.id !== undefined ? `id:${params.id}` : params.seq !== undefined ? `seq:${params.seq}` : `hash:${createHash("sha1").update(JSON.stringify(params.fallback)).digest("hex")}`,
    appendRun: (dir: string, run: unknown) => { dataPath(dir); mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, "runs.jsonl"), JSON.stringify(run) + "\n"); },
    registerNotifyHandler: (options: { handler: (request: any) => unknown }) => {
      notify = options.handler; void remote("channel.registerNotifyHandler").catch(error => rpc.close(error));
      return () => { notify = undefined; void remote("channel.unregisterNotifyHandler").catch(() => {}); };
    },
    unregisterNotifyHandler: () => { notify = undefined; void remote("channel.unregisterNotifyHandler").catch(() => {}); },
    sendNotification: (request: unknown) => remote("channel.sendNotification", request),
    runTextReply: (options: unknown) => remote("channel.runTextReply", options),
    runReply: (options: unknown) => remote("channel.runReply", options),
    runCompact: (options: unknown) => remote("channel.runCompact", options),
    resetSession: (options: unknown) => remote("channel.resetSession", options),
    shutdownReplyWorkers: () => { void remote("channel.shutdownReplyWorkers").catch(error => rpc.close(error)); },
    getTurnContext: () => undefined,
    parseSlashCommand: parseChannelSlashCommand
  };
  const api = {
    version: 1, pluginId: context.pluginId, cwd: context.projectDir, agentDir: join(context.projectDir, ".pi"),
    paths: { agentDir: join(context.projectDir, ".pi"), globalModelsFile: join(context.projectDir, ".pi", "models.json"), resourceExtensionsDir: resolve(context.pluginPath, "..") },
    background: {
      ...background,
      startService: background.startBackgroundService,
      getServiceHandle: background.getBackgroundServiceHandle,
      stopService: background.stopBackgroundService,
      stopServices: background.stopBackgroundServices
    },
    security: {
      enforceExecution: (request: unknown) => remote("security.enforceExecution", request),
      runCommand: (request: unknown) => remote("security.runCommand", request),
      async startCommand(request: unknown) {
        const id = randomUUID(); const stdout = new PassThrough(); const stderr = new PassThrough(); handles.set(id, { stdout, stderr });
        try {
          const info = await remote("security.startCommand", { id, request });
          return { pid: info.pid, stdout, stderr,
            stdin: new Writable({ write(chunk, _encoding, done) { void remote("security.stdin", { id, data: Buffer.from(chunk).toString("base64") }).then(() => done(), done); } }),
            terminate: async () => { await remote("security.terminate", { id }); handles.delete(id); stdout.end(); stderr.end(); },
            cleanup: async () => { await remote("security.cleanup", { id }); handles.delete(id); stdout.end(); stderr.end(); }
          };
        } catch (error) { handles.delete(id); stdout.end(); stderr.end(); throw error; }
      },
      async connectMcp(config: unknown, options?: unknown) {
        const { id, backend } = await remote("security.connectMcp", { config, options });
        return { backend, pid: undefined, connect: () => remote("mcp.connect", { id }),
          listTools: (options: any) => remote("mcp.listTools", { id, options: wireOptions(options) }),
          callTool: (params: unknown, options: any) => rpc.call("mcp.callTool", { id, params, options: wireOptions(options) }, { signal: options?.signal }),
          close: () => remote("mcp.close", { id }) };
      }
    },
    channel,
    plugins: {
      discoverResources: () => [{ id: context.pluginId, path: context.pluginPath }],
      readManifest: (path: string) => { if (!isSameOrInsideDirectory(context.pluginPath, path)) throw new Error("Plugin path is outside worker code"); return readPluginManifest(path); },
      readConfigState: (cwd: string, pluginId: string, manifest?: any) => readPluginConfigState(dataPath(cwd), pluginId, manifest),
      readEnableState: (cwd: string, agent: string, pluginId: string) => readPluginEnableState(dataPath(cwd), dataPath(agent), pluginId),
      async replaceResource(options: any) {
        if (options.scope !== "project" || typeof options.writeStage !== "function") throw new Error("Worker replacement requires a project-scoped staging callback");
        const stagingRoot = join(context.projectDir, ".pi", "data", "worker-staging"); mkdirSync(stagingRoot, { recursive: true });
        const stage = mkdtempSync(join(stagingRoot, "resource-"));
        try {
          await options.writeStage(stage);
          const files: Array<{ path: string; data: string }> = []; let bytes = 0;
          const collect = (directory: string, prefix: string) => {
            for (const name of readdirSync(directory)) {
              const file = join(directory, name); const info = lstatSync(file);
              if (info.isSymbolicLink()) throw new Error("Worker staged resources cannot contain symbolic links");
              const path = prefix ? `${prefix}/${name}` : name;
              if (info.isDirectory()) collect(file, path);
              else if (info.isFile()) {
                bytes += info.size; if (bytes > 2 * 1024 * 1024 || files.length >= 2000) throw new Error("Worker staged resource exceeds transfer limit");
                files.push({ path, data: readFileSync(file).toString("base64") });
              } else throw new Error("Worker staged resources must be regular files");
            }
          };
          collect(stage, "");
          return await remote("plugins.replaceResource", { kind: options.kind, scope: "project", resourceId: options.resourceId, overwrite: options.overwrite, files });
        } finally { rmSync(stage, { recursive: true, force: true }); }
      }
    },
    path: { key: pathKey, isSameOrInsideDirectory }
  } as unknown as PinoryHostApi;
  return {
    api,
    async handle(method: string, value: any) {
      if (method === "plugin.notify") { if (!notify) throw new Error("Plugin notification handler is unavailable"); return await notify(value); }
      if (method === "command.data") {
        const handle = handles.get(value.id); if (!handle) return;
        const stream = value.stream === "stdout" ? handle.stdout : handle.stderr;
        if (value.end) stream.end(); else stream.write(Buffer.from(value.data, "base64")); return;
      }
      throw new Error(`Worker method is unavailable: ${method}`);
    },
    async stop() { await background.stopBackgroundServices(); for (const handle of handles.values()) { handle.stdout.end(); handle.stderr.end(); } handles.clear(); }
  };
}

function wireOptions(options: any) { return options ? { timeout: options.timeout, maxTotalTimeout: options.maxTotalTimeout } : undefined; }
