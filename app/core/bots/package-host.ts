import { createWriteStream, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { PinoryHostApi, PinoryHostApiRegistry } from "../../../resources/extension-runtime/host-api-contract.ts";
import { botWorkRoot } from "./workspace-contract.ts";
import { BotPackageProcesses } from "./package-process.ts";
import { BotHostCapabilityRuntime, type BotHostCapabilityGrant } from "./host-capabilities.ts";
import type { BotTaskPort } from "../../../resources/extension-runtime/bot-task-contract.ts";
import type { BotInference, BotInferenceResult } from "../../../resources/extension-runtime/bot-ai-contract.ts";
import type { CommandAuthorization } from "../security/noninteractive-command.ts";
import type { UiExtensionManifest } from "../types.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import type { BotExtensionConfigState } from "./configuration-snapshot.ts";
import { extensionDataEnvironment } from "../../../resources/extension-runtime/extension-data.ts";
import { createFilePaths, extensionDataReferenceMounts, validateExtensionFilePathRequest } from "../../../resources/extension-runtime/file-paths.ts";
import { prepareBotExtensionData } from "./runtime-data.ts";
import { serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import { BotWorkspaceFiles, botFileUploadLimit } from "./workspace-files.ts";
import type { CredentialBrowserCall } from "./package-browser.ts";
import type { BotPackage } from "./task-files.ts";
import { createScopedExtensionHostApi } from "../security/scoped-extension-host-api.ts";
import { createExtensionLockScope } from "../extension-resource-locks.ts";
import { platformCapabilities } from "../platform-capabilities.ts";

const unavailable = () => { throw new Error("此操作需要项目宿主权限，在 Bot 独立空间内不可用"); };
const botAgentDir = "/workspace/scratch";
const virtualPath = (...parts: string[]) => posix.resolve(...parts);
const within = (root: string, path: string) => {
  const child = posix.relative(root, path);
  return !posix.isAbsolute(child) && child !== ".." && !child.startsWith("../");
};

type BotPackageHostOptions = {
  tasks?: BotTaskPort;
  authorizeCommand?: CommandAuthorization;
  inference?: BotInference;
  credentialWorkflow?: CredentialBrowserCall;
  runtimeDataRoot?: string;
};

/** SDK facade inside the task namespace. Host ports come from the run's authorized capability set. */
export class BotPackageHost {
  private readonly packages = new Map<string, () => PinoryHostApi>();
  /**
   * File cursors belong to one isolated task. Keeping this on the package host
   * prevents one concurrently running Bot task from closing or consuming
   * another task's directory cursor.
   */
  private readonly fileViews = new Set<BotWorkspaceFiles>();
  private readonly commands = new Set<BotPackageProcesses>();
  private readonly lockScopes = new Set<ReturnType<typeof createExtensionLockScope>>();
  private readonly lockScopeId = randomUUID();
  private readonly signal: AbortSignal;
  private readonly hostCapabilities: BotHostCapabilityRuntime;
  private readonly authorizeCommand?: CommandAuthorization;
  private readonly inference?: BotInference;
  private readonly runtimeDataRoot?: string;
  constructor(signal: AbortSignal, grants: readonly BotHostCapabilityGrant[], options: BotPackageHostOptions = {}) {
    this.signal = signal;
    this.hostCapabilities = new BotHostCapabilityRuntime(grants, { signal, tasks: options.tasks, credentialWorkflow: options.credentialWorkflow });
    this.authorizeCommand = options.authorizeCommand;
    this.inference = options.inference;
    this.runtimeDataRoot = options.runtimeDataRoot;
  }
  readonly registry: PinoryHostApiRegistry = {
    get: ({ extensionId, extensionKind, cwd }) => {
      if (cwd !== undefined && virtualPath(cwd) !== botWorkRoot) throw new Error("Bot 扩展只能访问当前任务工作区");
      const open = this.packages.get(`${extensionKind}:${extensionId}`);
      if (!open) throw new Error("Bot 扩展尚未绑定隔离宿主接口");
      return open();
    },
  };

  async close() {
    try {
      await Promise.all([
        this.hostCapabilities.close(), ...Array.from(this.fileViews, view => view.close()),
        ...Array.from(this.commands, processes => processes.close()),
      ]);
    } finally {
      for (const locks of this.lockScopes) locks.close();
    }
  }

  /** Register an identity without opening its runtime or creating its directories. */
  register({ kind, id, directory, manifest, config, sourceDataTarget }: Omit<NonNullable<BotPackage["package"]>, "servers">) {
    if (!/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(id)) throw new Error("Bot 扩展标识无效");
    if (manifest.id !== id || manifest.format !== kind) throw new Error("Bot 扩展身份与配置不匹配");
    const identity = `${kind}:${id}`;
    if (this.packages.has(identity)) throw new Error("Bot 扩展身份重复");
    let api: PinoryHostApi | undefined;
    const open = () => {
      this.signal.throwIfAborted();
      return api ??= this.createApi(kind, id, directory, manifest, config, sourceDataTarget);
    };
    this.packages.set(identity, open);
    return open;
  }

  private createApi(kind: "app" | "plugin", id: string, packageDir: string, manifest: UiExtensionManifest,
    config: BotExtensionConfigState, sourceDataTarget?: string): PinoryHostApi {
    const data = prepareBotExtensionData(id, kind, sourceDataTarget, this.runtimeDataRoot);
    const roots = [data.project, data.globalDefaults].filter((root): root is string => Boolean(root));
    const mounts = extensionDataReferenceMounts(roots.map(root => ({ source: root, target: root })), data, kind, id);
    const workspaceFiles = new BotWorkspaceFiles(data.default, {
      roots, paths: createFilePaths({ projectDir: botWorkRoot, executionProjectDir: botWorkRoot, mounts }),
    });
    this.fileViews.add(workspaceFiles);
    const resource: ExtensionResource = { kind, path: packageDir, scope: "project", enabled: true, manifest };
    const thisHost = this;
    const locks = createExtensionLockScope(JSON.stringify([this.lockScopeId, kind, id]), this.signal);
    this.lockScopes.add(locks);
    const processes = new BotPackageProcesses(this.signal, request => {
      if (request.projectDir !== undefined && virtualPath(request.projectDir) !== botWorkRoot) return unavailable();
      const requested = virtualPath(botWorkRoot, request.cwd ?? request.constraints?.cwd ?? ".");
      if (within(packageDir, requested)) {
        const path = serverFilePath(packageDir, requested);
        if (path !== requested) return unavailable();
        return path;
      }
      return workspaceFiles.requestPath(requested);
    }, packageDir, this.authorizeCommand, { source: kind, extensionId: id, extensionKind: kind },
    { ...process.env, ...extensionDataEnvironment(id, kind, data), PINORY_PROJECT_DIR: botWorkRoot, PINORY_AGENT_DIR: botAgentDir });
    this.commands.add(processes);
    const files: Pick<PinoryHostApi["files"], "path" | "request" | "upload"> = {
      async path(input) {
        validateExtensionFilePathRequest(input);
        return { paths: input.paths.map(path => input.direction === "reference"
          ? workspaceFiles.referencePath(path) : workspaceFiles.requestPath(path)) };
      },
      request: workspaceFiles.request,
      async upload(input) {
        const path = workspaceFiles.uploadPath(input.path);
        let bytes = 0, created = false;
        const sink = createWriteStream(path, { flags: "wx", mode: 0o600 });
        sink.once("open", () => { created = true; });
        try {
          await pipeline(input.body, new Transform({ transform(chunk, _encoding, done) {
            bytes += chunk.length;
            if (bytes > botFileUploadLimit) done(new Error("Bot 文件超过大小限制")); else done(null, chunk);
          } }), sink, { signal: input.signal });
          if (input.contentLength !== undefined && input.contentLength !== bytes) throw new Error("Bot 文件长度不符");
          return { path, bytes };
        } catch (error) {
          if (created) rmSync(path, { force: true });
          throw error;
        }
      },
    };
    return createScopedExtensionHostApi({
      extensionId: id, extensionKind: kind, cwd: botWorkRoot, resource, config, data, signal: this.signal,
      paths: { agentDir: botAgentDir, globalModelsFile: posix.join(botAgentDir, "models.json") },
      path: { key: virtualPath, isSameOrInsideDirectory: (parent, target) => within(virtualPath(parent), virtualPath(target)) },
    }, {
      ...this.hostCapabilities.api,
      runtime: { async context() {
        thisHost.signal.throwIfAborted();
        return { projectId: "bot-workspace", agentId: "bot", scope: "conversation" as const };
      } },
      async capabilities() {
        thisHost.signal.throwIfAborted();
        const status = platformCapabilities();
        const unavailable = { supported: true, available: false, reason: "当前对话没有该宿主权限" };
        status.capabilities.agent = unavailable;
        status.capabilities.activity = unavailable;
        if (!thisHost.inference) status.capabilities.inference = unavailable;
        return status;
      },
      files,
      locks: { acquire: locks.acquire, release: locks.release },
      extensions: { async notifyDataChanged() { thisHost.signal.throwIfAborted(); } },
      security: {
        async enforceExecution(request: Parameters<PinoryHostApi["security"]["enforceExecution"]>[0]) {
          if (request.projectDir !== undefined && virtualPath(request.projectDir) !== botWorkRoot ||
            request.resourceKind !== "path" || !["file-read", "file-write"].includes(request.capability) ||
            typeof request.resource !== "string") return unavailable();
          if (request.capability === "file-write") workspaceFiles.uploadPath(request.resource);
          else workspaceFiles.requestPath(request.resource);
        },
        runCommand: processes.runCommand.bind(processes), startCommand: processes.startCommand.bind(processes),
      },
      ai: {
        async generate(options: Parameters<PinoryHostApi["ai"]["generate"]>[0]): Promise<BotInferenceResult> {
          thisHost.signal.throwIfAborted();
          if (!thisHost.inference || options.agentId || options.provider || options.modelId || options.yieldToSession)
            return unavailable();
          const callSignal = options.signal ? AbortSignal.any([thisHost.signal, options.signal]) : thisHost.signal;
          return thisHost.inference({ prompt: options.prompt, systemPrompt: options.systemPrompt, maxTokens: options.maxTokens }, callSignal);
        },
      },
    });
  }

}
