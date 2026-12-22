import { spawn } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { resolveRuntimeLayout } from "../../../resources/extension-runtime/runtime-environment.mjs";
import { prepareExtensionEnvironment } from "../../../resources/extension-runtime/runtime-manager.mjs";
import type { SecurityCommandRequest, SecurityCommandResult } from "../../../resources/extension-runtime/host-api-contract.ts";
import type { RuntimeEnvironmentDeclaration } from "../../../resources/extension-runtime/runtime-manager.mjs";
import { basename, isAbsolute, resolve } from "node:path";
import { existsSync, statSync } from "node:fs";
import { serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import type { CommandAuthorization, CommandOrigin } from "../security/noninteractive-command.ts";

type Command = SecurityCommandRequest & { projectDir?: string };
type Started = ReturnType<typeof launch>;
const outputLimit = 4 * 1024 * 1024;
const timeoutLimit = 45_000;

function bounded(value: number | undefined, fallback: number, maximum: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("Bot 扩展命令的资源限制无效");
  return Math.min(value, maximum);
}

/** Only starts a descendant of the current Supervisor task. Never crosses a host transport. */
function launch(request: Command, cwd: string, turn: AbortSignal, baseEnv: NodeJS.ProcessEnv = process.env) {
  const deadline = AbortSignal.timeout(bounded(request.timeoutMs, timeoutLimit, timeoutLimit));
  const signal = AbortSignal.any([turn, deadline, ...(request.signal ? [request.signal] : [])]);
  signal.throwIfAborted();
  const args = request.arguments ?? [];
  if (typeof request.executable !== "string" || !request.executable || request.executable.length > 4096 ||
      request.executable.includes("\0") || !Array.isArray(args) || args.length > 256 ||
      args.some(arg => typeof arg !== "string" || arg.length > 8192 || arg.includes("\0")) ||
      request.stdin !== undefined && (typeof request.stdin !== "string" || Buffer.byteLength(request.stdin) > outputLimit))
    throw new Error("Bot 扩展命令参数无效");
  const env = { ...baseEnv };
  for (const [key, value] of Object.entries(request.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof value !== "string" || value.length > 8192 || value.includes("\0"))
      throw new Error("Bot 扩展命令环境变量无效");
    env[key] = value;
  }
  const began = performance.now();
  const child = spawn(request.executable, args, { cwd, env, shell: false, detached: true, stdio: "pipe" });
  let closed = false;
  const kill = () => {
    if (closed || !child.pid) return;
    try { process.kill(-child.pid, "SIGKILL"); }
    catch { child.kill("SIGKILL"); }
  };
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  }).finally(() => { closed = true; signal.removeEventListener("abort", kill); });
  void done.catch(() => {});
  child.stdin.on("error", () => {}); // An exited process may close its stdin before the input arrives.
  signal.addEventListener("abort", kill, { once: true });
  if (signal.aborted) kill();
  if (request.stdin !== undefined) child.stdin.end(request.stdin);
  return { child, done, deadline, began, kill };
}

const runtimeNames: Readonly<Record<string, readonly string[]>> = Object.freeze({
  node: ["node"], python: ["python", "python3"], go: ["go"], rust: ["cargo", "rustc", "rustdoc"],
  dotnet: ["dotnet"], "dotnet-aspnetcore": ["dotnet", "dotnet-aspnetcore"], "dotnet-sdk": ["dotnet", "dotnet-sdk"],
});
const runtimeLayout = resolveRuntimeLayout("/pinory", {
  ...process.env,
  PINORY_RUNTIME_DIR: process.env.PINORY_RUNTIME_DIR || "/pinory/runtime",
});
type PackageReadiness = {
  node?: { executable: string; lockFile: string };
  missingNode?: boolean;
  runtime?: string;
};
const packages = new Map<string, Promise<PackageReadiness>>();
let requestPackage: ((root: string) => Promise<PackageReadiness | undefined>) | undefined;

export function setBotPackageLoader(loader: NonNullable<typeof requestPackage>) { requestPackage = loader; }

/** Shared by factories, MCP services, Skill scripts and their subprocesses for this task only. */
export function loadBotPackage(root: string) {
  let pending = packages.get(root);
  if (!pending) {
    pending = requestPackage?.(root).then(value => value ?? {}) ?? Promise.resolve({});
    packages.set(root, pending);
  }
  return pending;
}

function managedExecutable(value: string, packageRoot: string): string {
  if (value.includes("\0") || value.length > 4096) throw new Error("Bot 扩展运行环境的解释器路径无效");
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/pinory/runtime/") && !normalized.split("/").some(part => part === "." || part === ".."))
    return normalized;
  if (isAbsolute(value) || normalized.split("/").some(part => part === ".."))
    throw new Error("Bot 扩展只能使用 Pinory 共享运行时或扩展包内的解释器");
  const candidate = resolve(packageRoot, value);
  const safe = serverFilePath(packageRoot, candidate);
  if (safe !== candidate || !existsSync(candidate) || !statSync(candidate).isFile())
    throw new Error("Bot 扩展包内找不到声明的运行时解释器");
  return candidate;
}

async function resolveRuntime(environment: RuntimeEnvironmentDeclaration, command: string, packageRoot: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { runtime: dependencyRoot, node } = await loadBotPackage(packageRoot);
  const acceptedNames = runtimeNames[environment.language] ?? [environment.language];
  const commandName = basename(command).replace(/\.exe$/i, "").toLowerCase();
  if (!acceptedNames.includes(commandName))
    throw new Error(`Bot 扩展命令「${commandName}」与声明的「${environment.language}」运行时不匹配`);
  const assertExecutable = (path: string) => {
    if (!path.startsWith("/pinory/runtime/") && !path.startsWith(`${packageRoot}/`) &&
      !(dependencyRoot && path.startsWith(`${dependencyRoot}/`)))
      throw new Error("Bot 扩展运行时解析到了隔离空间以外的路径");
  };
  function checked(spec: RuntimeEnvironmentDeclaration) {
    return { ...spec, executable: spec.executable ? managedExecutable(spec.executable, packageRoot) : undefined };
  }
  const launch = await prepareExtensionEnvironment({
    environment: { ...checked(environment), subprocesses: environment.subprocesses &&
      Object.fromEntries(Object.entries(environment.subprocesses).map(([name, spec]) => [name, checked(spec)])) },
    command: commandName, packageRoot, dependencyRoot,
    layout: runtimeLayout, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp" },
    reuseOnly: { node, assertExecutable },
  }).catch(error => {
    if (["EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED", "RUNTIME_INSTALLATION_REQUIRED", "RUNTIME_VERSION_UNAVAILABLE"].includes(error.code))
      throw new Error("这个扩展所需的 Linux 运行环境还没准备好。请作者先在来源项目运行该扩展。", { cause: error });
    throw error;
  });
  signal.throwIfAborted();
  return launch;
}

/** Shared runtime selection for commands and stdio servers in the task. */
export async function prepareBotPackageCommand(request: Command, packageRoot: string, signal: AbortSignal): Promise<Command> {
  signal.throwIfAborted();
  if (!request.environment) return request;
  if (Buffer.byteLength(JSON.stringify(request.environment)) > 16 * 1024)
    throw new Error("Bot 扩展运行环境声明过大");
  const runtime = await resolveRuntime(request.environment, request.executable, packageRoot, signal);
  return { ...request, executable: runtime.executable, env: { ...request.env, ...runtime.env } };
}

export class BotPackageProcesses {
  private readonly active = new Set<Started>();
  private pending = 0;
  private readonly turn: AbortSignal;
  private readonly commandCwd: (request: Command) => string;
  private readonly packageRoot: string;
  private readonly authorize?: CommandAuthorization;
  private readonly origin?: CommandOrigin;
  private readonly baseEnv: NodeJS.ProcessEnv;
  constructor(turn: AbortSignal, commandCwd: (request: Command) => string, packageRoot: string,
    authorize?: CommandAuthorization, origin?: CommandOrigin, baseEnv: NodeJS.ProcessEnv = process.env) {
    this.turn = turn;
    this.commandCwd = commandCwd;
    this.packageRoot = packageRoot;
    this.authorize = authorize;
    this.origin = origin;
    this.baseEnv = baseEnv;
  }

  private async start(request: Command) {
    if (this.active.size + this.pending >= 8) throw new Error("Bot 扩展运行中的命令过多");
    this.pending++;
    try {
      const prepared = await prepareBotPackageCommand(request, this.packageRoot, this.turn);
      this.turn.throwIfAborted();
      if (this.authorize) {
        const command = [prepared.executable, ...(prepared.arguments ?? [])]
          .map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(" ");
        await this.authorize(command, this.origin ?? { source: "plugin" }, this.turn);
      }
      this.turn.throwIfAborted();
      const process = launch(prepared, this.commandCwd(request), this.turn, this.baseEnv);
      this.active.add(process);
      void process.done.then(() => this.active.delete(process), () => this.active.delete(process));
      return process;
    } finally {
      this.pending--;
    }
  }

  async startCommand(request: Command) {
    const { child, done, kill } = await this.start(request);
    await once(child, "spawn");
    const terminate = async () => { kill(); await done.catch(() => {}); };
    return { pid: child.pid, stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, terminate, cleanup: terminate };
  }

  async runCommand(request: Command): Promise<SecurityCommandResult> {
    const maximum = bounded(request.maxOutputBytes, 256 * 1024, outputLimit);
    const { child, done, deadline, began, kill } = await this.start(request);
    if (request.stdin === undefined) child.stdin.end();
    let bytes = 0, truncated = false;
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const append = (target: Buffer[], chunk: Buffer) => {
      const size = Math.min(chunk.length, maximum - bytes);
      if (size) target.push(chunk.subarray(0, size));
      bytes += size;
      if (size < chunk.length) { truncated = true; kill(); }
    };
    child.stdout.on("data", chunk => append(stdout, chunk));
    child.stderr.on("data", chunk => append(stderr, chunk));
    const result = await done;
    this.turn.throwIfAborted();
    request.signal?.throwIfAborted();
    return { ...result, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
      timedOut: deadline.aborted, truncated, backend: "container", durationMs: Math.round(performance.now() - began) };
  }

  async close() {
    const active = [...this.active];
    for (const process of active) process.kill();
    await Promise.allSettled(active.map(process => process.done));
  }
}
