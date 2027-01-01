import { AsyncLocalStorage } from "node:async_hooks";
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { posix, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Type } from "typebox";
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type EditOperations,
  type FindOperations,
  type GrepToolInput,
  type LsOperations,
  type ReadOperations,
  type WriteOperations,
  resolveToCwd
} from "@earendil-works/pi-coding-agent";
import { agentResources, markAgentResourceRead } from "../agent-resources.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { localPathFromFileUrl } from "./sandbox/environment.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { ExecutionRunner, type AuthorizedExecution, type ManagedExecutionProcess } from "./runner.ts";
import { ExecutionPathContext } from "./execution-path-context.ts";
import { createProjectPrincipal } from "./project-principal.ts";
import { bindExecutionFile } from "./execution-file-resource.ts";
import { runProjectTask } from "../project-execution-gate.ts";
import { captureReviewBefore, restoreReviewFile, reviewByteLimit, type ReviewBefore } from "../../../resources/extension-runtime/review-file-undo.ts";
import { reviewUndo } from "../review-undo.ts";
import { nativeFileChunks } from "../../../resources/extension-runtime/native-file-chunks.ts";

const maxOutputBytes = 32 * 1024 * 1024;
const workerTimeoutMs = 60_000;

export function createProjectFilesystemTools(options: {
  projectDir: string;
  sessionId?: string;
  agentDir?: string;
  skillFiles?: () => readonly string[];
}) {
  const projectDir = resolve(options.projectDir);
  const projectId = createProjectPrincipal(projectDir).projectId!;
  const isolated = readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
  const resources = () => agentResources(options.skillFiles?.() ?? [], { agentDir: options.agentDir, projectDir });
  const operations = new ProjectFilesystemOperations(projectDir, options.sessionId, isolated);
  const cwd = projectDir;

  const read = createReadToolDefinition(cwd, { operations: operations.readOperations() });
  const write = createWriteToolDefinition(cwd, { operations: operations.writeOperations() });
  const edit = createEditToolDefinition(cwd, { operations: operations.editOperations() });
  const ls = createLsToolDefinition(cwd, { operations: operations.lsOperations() });
  const find = createFindToolDefinition(cwd, isolated ? { operations: operations.findOperations() } : undefined);
  const grep = isolated ? createIsolatedGrepTool(operations) : createGrepToolDefinition(cwd);

  const wrapPath = (definition: any) => {
    const execute = definition.execute;
    return {
      ...definition,
      async execute(id: string, input: Record<string, unknown>, signal?: AbortSignal, onUpdate?: unknown, context?: { cwd?: string }) {
        return await runProjectTask(projectDir, async () => {
          const catalog = resources();
          const paths = new ExecutionPathContext(projectDir, { resources: catalog });
          if (paths.isolated !== isolated) throw new Error("项目执行模式已变更，请重新加载工具");
          const requestedPath = typeof input.path === "string" ? input.path : ".";
          if (/^pinory-share:\/\//i.test(requestedPath)) {
            paths.resource(requestedPath, projectId); // Validate the reference before directing the caller.
            throw new Error("共享文件请使用 workspace_read / workspace_commit，保留共享引用，不转换为磁盘路径");
          }
          const contextCwd = context?.cwd ?? cwd;
          const localPath = localPathFromFileUrl(requestedPath);
          if (!localPath) throw new Error("File URL is not a local path");
          if (contextCwd !== projectDir) throw new Error("Project file tools must use the project root as their base");
          if (isolated && /^~(?:[\\/]|$)/.test(localPath)) throw new Error("请使用项目相对路径或当前执行环境的绝对路径");
          const resource = paths.resource(isolated ? localPath : resolveToCwd(localPath, projectDir), projectId);
          if (resource.scope === "reference") throw new Error("共享文件请使用 workspace_read / workspace_commit，保留共享引用，不转换为磁盘路径");
          const nativeSystem = isolated && resource.scope === "native" && resource.path.startsWith("/")
            && !paths.mapper.mapPath(resource.path, "execution", "host") ? resource.path : undefined;
          // Pi's operation hooks run on Core, so its algorithm uses a host path
          // cursor. Only the adapter binds that cursor to the target namespace;
          // it is never authorized, persisted or opened as a host system file.
          const hostPath = resource.scope === "project" ? resolve(projectDir, ...resource.path.split("/"))
            : nativeSystem ? resolve(nativeSystem) : paths.toolPathToHost(resource.path);
          const capability = definition.name === "write" || definition.name === "edit" ? "file-write" : "file-read";
          return await operations.withTool(definition.name, hostPath, capability, signal, async () => {
            // Pi formats its own success messages and patches from input.path.
            // Keep the portable identity there; only operation hooks bind to OS paths.
            const mappedInput = { ...input, path: resource.scope === "project" ? resource.path : hostPath };
            try {
              const delegated = isolated && (definition.name === "edit" || definition.name === "read" && !mimeType(hostPath));
              const result = delegated
                ? await operations.runIsolatedTextTool(definition.name, hostPath, nativeSystem ?? paths.displayPath(hostPath), mappedInput)
                : await execute(id, mappedInput, signal, onUpdate, { ...context, cwd: projectDir });
              const projected=projectToolResult(definition.name, result, hostPath, paths, projectId, nativeSystem);
              const token=operations.checkpointToken();
              if(token)projected.details.reviewUndo=token;
              return projected;
            } catch (error) {
              throw projectToolError(error, hostPath, paths, nativeSystem);
            }
          }, paths, catalog, nativeSystem, resource.scope==="project" && capability==="file-write" && options.sessionId
            ? {path:resource.path,call:id} : undefined);
        }, signal);
      }
    };
  };

  return [read, write, edit, ls, find, grep].map(wrapPath);
}

type Checkpoint={path:string;call:string;token?:string};
type FileScope = { paths: ExecutionPathContext; worker?: FilesystemWorkerClient; statCache: Map<string, { isDirectory: boolean }>; cursor?: { host: string; native: string }; checkpoint?:Checkpoint };

class ProjectFilesystemOperations {
  private readonly projectDir: string;
  private readonly sessionId?: string;
  private readonly isolated: boolean;
  private readonly scope = new AsyncLocalStorage<FileScope>();

  constructor(projectDir: string, sessionId: string | undefined, isolated: boolean) {
    this.projectDir = projectDir;
    this.sessionId = sessionId;
    this.isolated = isolated;
  }

  async withTool<T>(tool: string, hostPath: string, capability: "file-read" | "file-write", signal: AbortSignal | undefined,
    action: () => Promise<T>, paths: ExecutionPathContext, resources: ReturnType<typeof agentResources>, nativeSystem?: string,checkpoint?:Checkpoint): Promise<T> {
    const input = { projectDir: this.projectDir, capability, source: "pi" as const, operation: `agent.${tool}`,
      resource: nativeSystem ?? hostPath, sessionId: this.sessionId, signal };
    const request = nativeSystem ? bindExecutionFile({ ...input, resourceKind: "execution-path" as const })
      : markAgentResourceRead(input, resources);
    const authorization = await authorizeExecutionAsync(request);
    const scope: FileScope = { paths, statCache: new Map(), checkpoint, cursor: nativeSystem ? { host: hostPath, native: nativeSystem } : undefined };
    if (this.isolated) scope.worker = await FilesystemWorkerClient.start(this.projectDir, authorization, paths, signal);
    try { return await this.scope.run(scope, action); }
    finally { await scope.worker?.close(); }
  }

  readOperations(): ReadOperations {
    return {
      access: path => this.invoke("access", path).then(() => undefined),
      readFile: path => this.readFile(path),
      createReadStream: (path, { signal }) => nativeFileChunks(path, { signal }),
      detectImageMimeType: async path => mimeType(path)
    };
  }

  writeOperations(): WriteOperations {
    // The worker creates parents as part of the authorized write. A separate
    // mkdir of a single-file grant's parent would exceed that grant.
    return { mkdir: path => this.isolated ? Promise.resolve() : this.invoke("mkdir", path).then(() => undefined),
      writeFile: (path, content) => this.writeFile(path, content) };
  }

  editOperations(): EditOperations {
    return { access: path => this.invoke("access", path).then(() => undefined),
      readFile: path => this.readFile(path), writeFile: (path, content) => this.writeFile(path, content) };
  }

  lsOperations(): LsOperations {
    return {
      exists: async path => {
        try {
          const details = await this.statPath(path);
          this.currentScope().statCache.set(path, details);
          return true;
        } catch (error) { if (isNotFound(error)) return false; throw error; }
      },
      stat: async path => {
        const cache = this.currentScope().statCache;
        const details = cache.get(path) ?? await this.statPath(path);
        cache.set(path, details);
        return { isDirectory: () => details.isDirectory };
      },
      readdir: async path => {
        const entries = await this.invoke<{ name: string; isDirectory: boolean }[]>("readdir", path);
        const cache = this.currentScope().statCache;
        for (const entry of entries) cache.set(resolve(path, entry.name), { isDirectory: entry.isDirectory });
        return entries.map(entry => entry.name);
      }
    };
  }

  findOperations(): FindOperations {
    return {
      exists: async path => {
        try { await this.statPath(path); return true; }
        catch (error) { if (isNotFound(error)) return false; throw error; }
      },
      glob: async (pattern, cwd, options) => {
        const matches = await this.invoke<string[]>("glob", cwd, { pattern, limit: options.limit, ignore: options.ignore });
        const cursor = this.currentScope().cursor;
        return cursor ? matches.map(path => resolve(cursor.host, posix.relative(cursor.native, path)))
          : this.isolated ? matches.map(path => this.paths.hostPath(path)) : matches;
      }
    };
  }

  grep(path: string, input: GrepToolInput): Promise<{ text: string; count: number; limitReached: boolean }> {
    return this.invoke("grep", path, {
      pattern: input.pattern, glob: input.glob, ignoreCase: input.ignoreCase, literal: input.literal,
      context: input.context, limit: input.limit
    });
  }

  private async readFile(path: string): Promise<Buffer> {
    return this.isolated ? Buffer.from(await this.invoke<string>("readImage", path), "base64") : readFile(path);
  }

  private async writeFile(path: string, content: string): Promise<void> {
    const checkpoint = !!this.currentScope().checkpoint && Buffer.byteLength(content) <= reviewByteLimit;
    const result = await this.invoke<{before?:ReviewBefore}>("writeFile", path, { content, checkpoint });
    if (result?.before !== undefined) this.recordWrite(result.before, Buffer.from(content));
    this.currentScope().statCache.clear();
  }

  async runIsolatedTextTool(name: "read" | "edit", path: string, label: string, input: Record<string, unknown>) {
    const { result, before, after } = await this.invoke<{ result: unknown; before?: ReviewBefore; after?: string }>(
      name === "read" ? "readText" : "editText", path, {
        label, offset: input.offset, limit: input.limit, edits: input.edits,
        checkpoint: name === "edit" && !!this.currentScope().checkpoint,
      });
    if (before !== undefined && after !== undefined) this.recordWrite(before, Buffer.from(after));
    return result;
  }

  private recordWrite(before: ReviewBefore, bytes: Buffer) {
    const checkpoint = this.currentScope().checkpoint;
    if (!checkpoint) return;
    try { checkpoint.token = reviewUndo.record(this.projectDir, this.sessionId!, checkpoint.path, checkpoint.call, before, bytes); }
    catch { /* Undo availability must not change the outcome of a completed write. */ }
  }
  checkpointToken(){return this.currentScope().checkpoint?.token;}
  undo(path:string,before:ReviewBefore,expected:string){return this.invoke("undoWrite",path,{before,expected});}

  private async statPath(path: string): Promise<{ isDirectory: boolean }> {
    return await this.invoke("stat", path);
  }

  private async invoke<T>(operation: string, hostPath: string, extra: Record<string, unknown> = {}): Promise<T> {
    const cursor = this.currentScope().cursor;
    const resolvedHostPath = cursor ? hostPath : this.isolated ? this.paths.toolPathToHost(hostPath) : resolve(this.projectDir, hostPath);
    if (this.isolated) {
      const worker = this.currentScope().worker;
      if (!worker) throw new Error("隔离文件操作没有活动的执行任务");
      const path = cursor ? posix.resolve(cursor.native, relative(cursor.host, hostPath).replaceAll("\\", "/"))
        : this.paths.executionPath(resolvedHostPath);
      return await worker.request<T>({ ...extra, operation, path });
    }

    if (operation === "writeFile") {
      await mkdir(resolve(resolvedHostPath, ".."), { recursive: true });
      const before=extra.checkpoint?captureReviewBefore(this.projectDir,resolvedHostPath):undefined;
      await writeFile(resolvedHostPath, String(extra.content), "utf8");
      return {before} as T;
    }
    if(operation==="undoWrite"){restoreReviewFile(this.projectDir,resolvedHostPath,extra.before as ReviewBefore,String(extra.expected));return true as T;}
    if (operation === "mkdir") { await mkdir(resolvedHostPath, { recursive: true }); return true as T; }
    if (operation === "stat") {
      const value = await stat(resolvedHostPath);
      return { isDirectory: value.isDirectory() } as T;
    }
    if (operation === "readdir") {
      const entries = await readdir(resolvedHostPath, { withFileTypes: true });
      return entries.map(entry => ({ name: entry.name, isDirectory: entry.isDirectory() })) as T;
    }
    if (operation === "exists") { try { await access(resolvedHostPath); return true as T; } catch (error) { if (isNotFound(error)) return false as T; throw error; } }
    if (operation === "access") { await access(resolvedHostPath); return true as T; }
    throw new Error(`Unsupported local file operation: ${operation}`);
  }

  private currentScope(): FileScope {
    const scope = this.scope.getStore();
    if (!scope) throw new Error("文件操作必须处于受授权的工具调用中");
    return scope;
  }

  private get paths(): ExecutionPathContext { return this.currentScope().paths; }
}

export async function undoProjectFile(projectDir:string,sessionId:string,path:string,resolveVersion:()=>{before:ReviewBefore;expected:string}){
  return runProjectTask(projectDir,async()=>{
    const resources=agentResources([],{projectDir}), paths=new ExecutionPathContext(projectDir,{resources});
    const target=resolve(projectDir,path);
    const operations=new ProjectFilesystemOperations(projectDir,sessionId,paths.isolated);
    return operations.withTool("review.undo",target,"file-write",undefined,
      ()=>{
        const {before,expected}=resolveVersion();
        return operations.undo(target,before,expected);
      },paths,resources);
  });
}

class FilesystemWorkerClient {
  private readonly managed: ManagedExecutionProcess;
  private readonly lines: ReturnType<typeof createInterface>;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly exitPromise: Promise<void>;
  private nextId = 0;
  private receivedBytes = 0;
  private stderr = "";
  private closed = false;
  private exited = false;
  private timeout: NodeJS.Timeout;

  private constructor(managed: ManagedExecutionProcess) {
    this.managed = managed;
    this.lines = createInterface({ input: managed.child.stdout });
    this.lines.on("line", line => this.onLine(line));
    managed.child.stderr.on("data", chunk => { this.stderr = (this.stderr + String(chunk)).slice(-4096); });
    this.exitPromise = new Promise(resolveExit => managed.child.once("close", () => {
      this.exited = true;
      this.failPending(new Error("隔离文件 worker 已退出" + (this.stderr ? ": " + this.stderr.trim() : "")));
      resolveExit();
    }));
    managed.child.once("error", error => this.failPending(error instanceof Error ? error : new Error(String(error))));
    managed.child.stdin.on("error", error => this.failPending(error instanceof Error ? error : new Error(String(error))));
    this.timeout = setTimeout(() => { void this.abort(new Error("隔离文件操作超时")); }, workerTimeoutMs);
    this.timeout.unref?.();
  }

  static async start(projectDir: string, authorization: AuthorizedExecution, paths: ExecutionPathContext,
    signal?: AbortSignal): Promise<FilesystemWorkerClient> {
    const runner = new ExecutionRunner(getSecurityRuntime(projectDir).broker);
    const managed = await runner.startFilesystem({ authorization, paths, signal });
    return new FilesystemWorkerClient(managed);
  }

  request<T>(request: Record<string, unknown>): Promise<T> {
    if (this.closed || this.exited) return Promise.reject(new Error("隔离文件 worker 已关闭"));
    const id = ++this.nextId;
    return new Promise<T>((resolveRequest, rejectRequest) => {
      this.pending.set(id, { resolve: value => resolveRequest(value as T), reject: rejectRequest });
      const message = JSON.stringify({ ...request, id }) + "\n";
      this.managed.child.stdin.write(message, error => {
        if (error) this.reject(id, error);
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timeout);
    this.lines.close();
    if (!this.exited) {
      this.managed.child.stdin.end();
      await Promise.race([this.exitPromise, delay(1_000)]);
    }
    if (this.exited) await this.managed.cleanup();
    else await this.managed.terminate();
    this.failPending(new Error("隔离文件 worker 已关闭"));
  }

  private onLine(line: string): void {
    this.receivedBytes += Buffer.byteLength(line, "utf8") + 1;
    if (this.receivedBytes > maxOutputBytes) { void this.abort(new Error("隔离文件操作结果超过大小限制")); return; }
    let response: { id?: number; ok?: boolean; value?: unknown; error?: { code?: string; message?: string } };
    try { response = JSON.parse(line); }
    catch { void this.abort(new Error("隔离文件 worker 返回了无效结果")); return; }
    if (!Number.isSafeInteger(response.id)) { void this.abort(new Error("隔离文件 worker 返回了无效请求标识")); return; }
    const pending = this.pending.get(response.id!);
    if (!pending) return;
    this.pending.delete(response.id!);
    if (response.ok) pending.resolve(response.value);
    else {
      const error = new Error(response.error?.message ?? "隔离文件操作失败");
      if (response.error?.code) Object.assign(error, { code: response.error.code });
      pending.reject(error);
    }
  }

  private reject(id: number, error: Error): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.reject(error);
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private async abort(error: Error): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timeout);
    this.failPending(error);
    this.lines.close();
    await this.managed.terminate().catch(() => {});
  }
}

function createIsolatedGrepTool(operations: ProjectFilesystemOperations) {
  return {
    name: "grep",
    label: "grep",
    description: "Search file contents for a text or regular expression. Results stay inside the current project's execution environment.",
    parameters: Type.Object({
      pattern: Type.String({ description: "Text or regular expression to search for" }),
      path: Type.Optional(Type.String({ description: "File or directory to search (default: current directory)" })),
      glob: Type.Optional(Type.String({ description: "Only search paths matching this glob" })),
      ignoreCase: Type.Optional(Type.Boolean()),
      literal: Type.Optional(Type.Boolean()),
      context: Type.Optional(Type.Number()),
      limit: Type.Optional(Type.Number())
    }),
    async execute(_id: string, input: GrepToolInput) {
      const result = await operations.grep(input.path ?? ".", input);
      const text = result.text || "No matches found";
      return { content: [{ type: "text", text }], details: result.limitReached ? { matchLimitReached: input.limit ?? 100 } : undefined };
    }
  };
}

function projectToolResult(name: string, result: any, hostPath: string, paths: ExecutionPathContext, projectId: string, nativeSystem?: string): any {
  if (!result || typeof result !== "object") return result;
  const displayPath = nativeSystem ?? paths.displayPath(hostPath);
  const content = ["write", "edit"].includes(name) && Array.isArray(result.content) ? result.content.map((block: any) =>
    block?.type === "text" && typeof block.text === "string" ? { ...block, text: successLocation(block.text, hostPath, displayPath) } : block) : result.content;
  const details = { ...result.details, file: paths.resource(displayPath, projectId) };
  return { ...result, content, details };
}

function projectToolError(error: unknown, hostPath: string, paths: ExecutionPathContext, nativeSystem?: string): Error {
  const source = error instanceof Error ? error : new Error(String(error));
  const projected = new Error(`[${nativeSystem ?? paths.displayPath(hostPath)}] ${source.message}`, { cause: source });
  if ("code" in source) Object.assign(projected, { code: (source as NodeJS.ErrnoException).code });
  return projected;
}

function successLocation(value: string, hostPath: string, displayPath: string): string {
  if (value === `Successfully wrote to ${hostPath}`) return `Successfully wrote to ${displayPath}`;
  const prefix = /^Successfully replaced \d+ block\(s\) in /.exec(value)?.[0];
  return prefix && value === `${prefix}${hostPath}.` ? `${prefix}${displayPath}.` : value;
}

function delay(ms: number): Promise<void> { return new Promise(resolveDelay => setTimeout(resolveDelay, ms)); }

function mimeType(path: string): string | null {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" } as Record<string, string>)[extension] ?? null;
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT");
}
