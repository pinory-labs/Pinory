import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { agentDir, resourcesDir, runtimeDir } from "../paths.ts";
import { pathKey } from "../path-utils.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "../security/context.ts";
import { getSecurityRuntime } from "../security/runtime.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "../security/runner.ts";
import { createSystemPrincipal } from "../security/broker.ts";
import { matchesGrant } from "../security/policy.ts";
import { effectiveRunnerConfig } from "../security/runner-config.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { readPluginEnableState, readPluginManifest, readPluginConfigState, resolvePluginSecrets } from "../plugin-manifest.ts";
import { discoverPluginResources } from "../plugin-discovery.ts";
import { createMcpWorkerEnvironment } from "../mcp-worker-env.ts";
import { listProjects } from "../project-store.ts";
import { secretBroker, SecretBrokerError } from "../secret-broker.ts";
import { registerMcpRuntime } from "../mcp-runtime-registry.ts";
import { coreBrowserTools, browserRoot } from "./plan.ts";
import type { HostMcpConnection, McpCallOptions } from "../mcp-client.ts";
import type { PrincipalRef, ResourceSelector } from "../security/types.ts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type BrowserCaller = { sessionId?: string; taskId?: string; pluginId?: string; chain?: PrincipalRef[] };
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; cleanup: () => void; progress?: McpCallOptions["onprogress"] };
// Bundled extension and server entrypoints must share ownership as well as source builds.
const shared = globalThis as typeof globalThis & { __pinoryBrowserWorkers?: Map<string, BrowserWorker>; __pinoryBrowserCalls?: Map<string, Set<AbortController>>; __pinoryBrowserRevocations?: Set<(projectDir: string) => void>; __pinoryBrowserReceipts?: Map<AbortController, AuthorizedExecution>; __pinoryBrowserBrokers?: WeakSet<object> };
const workers = shared.__pinoryBrowserWorkers ??= new Map();
const pluginCalls = shared.__pinoryBrowserCalls ??= new Map();
const revocationListeners = shared.__pinoryBrowserRevocations ??= new Set();
const receipts = shared.__pinoryBrowserReceipts ??= new Map();
const subscribedBrokers = shared.__pinoryBrowserBrokers ??= new WeakSet();
export function onBrowserRevoked(callback: (projectDir: string) => void): () => void { revocationListeners.add(callback); return () => revocationListeners.delete(callback); }

/** One project has one owner. MCP facades release a reference; only this service stops the Worker. */
class BrowserWorker {
  managed?: ManagedExecutionProcess;
  private starting?: Promise<void>;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private streams = new Map<string, (data: Buffer | null) => void>();
  private settingsFingerprint = "";
  private idleTimer?: NodeJS.Timeout;
  private registration?: ReturnType<typeof registerMcpRuntime>;
  readonly projectDir: string;
  constructor(projectDir: string) { this.projectDir = projectDir; }
  async start(authorization: AuthorizedExecution): Promise<void> {
    const limits = authorization.result.snapshot.effectiveConstraints;
    const fingerprint = JSON.stringify([readProjectRuntimeSettings(this.projectDir).executionProfile, limits.runner, limits.network,
      limits.roots, limits.maxMemoryBytes, limits.maxProcesses, limits.containerImage, limits.containerUser,
      limits.runner === "isolated-strict" || limits.runner === "container" ? effectiveRunnerConfig() : undefined]);
    if (this.managed) {
      if (this.settingsFingerprint !== fingerprint) throw new Error("浏览器运行位置已改变；请结束当前浏览器任务后再启动新环境");
      return;
    }
    if (this.starting) { await this.starting; if (this.settingsFingerprint !== fingerprint) throw new Error("浏览器运行位置正在切换"); return; }
    this.starting = this.launch(authorization, fingerprint);
    try { await this.starting; } finally { this.starting = undefined; }
  }
  private async launch(authorization: AuthorizedExecution, fingerprint: string) {
    const constraints = authorization.result.snapshot.effectiveConstraints;
    const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, this.projectDir);
    const mapped = backend === "container" || backend === "linux-sandbox";
    const sandboxed = mapped || backend === "macos-sandbox";
    const projectPath = mapped ? "/workspace" : this.projectDir;
    const env = createMcpWorkerEnvironment(undefined, {
      PIAGENTUI_PROJECT_DIR: projectPath,
      PIAGENTUI_AGENT_DIR: sandboxed ? `${projectPath}/.pi/data/browser-service-agent` : agentDir,
      PIAGENTUI_RUNTIME_DIR: sandboxed ? `${projectPath}/.pi/data/pi-browser-automation/browser-runtime` : runtimeDir,
      ...(sandboxed ? { PINORY_BROWSER_GLOBAL_ACCOUNTS: "0", PINORY_BROWSER_GLOBAL_SKILLS_DIR: mapped ? "/pinory/global-skills" : join(agentDir, "skills") } : {}),
      PIAGENTUI_REQUIRE_RUNNER: "1", PINORY_RUNNER_MANAGED: "1", PINORY_BROWSER_CORE_SERVICE: "1"
    });
    if (sandboxed) { env.TEMP = "/tmp"; env.TMP = "/tmp"; env.HOME = "/tmp"; }
    this.managed = await new ExecutionRunner(getSecurityRuntime(this.projectDir).broker).start({
      executable: mapped ? "node" : process.execPath,
      arguments: [mapped ? "/pinory/resources/browser/mcp/server.mjs" : join(browserRoot, "mcp", "server.mjs")],
      cwd: this.projectDir, env,
      // This is the receipt for the concrete browser operation, not a second MCP approval.
      authorization: { ...authorization, result: { ...authorization.result, snapshot: { ...authorization.result.snapshot,
        effectiveConstraints: { ...constraints, runner: backend, allowedEnvironment: Object.keys(env) } } } },
      readOnlyMounts: sandboxed ? [{ source: resourcesDir, target: "/pinory/resources" },
        ...(existsSync(join(agentDir, "skills")) ? [{ source: join(agentDir, "skills"), target: "/pinory/global-skills" }] : [])] : undefined
    });
    this.settingsFingerprint = fingerprint;
    const managed = this.managed;
    this.registration = registerMcpRuntime({ id: `pinory-browser:${pathKey(this.projectDir)}`, ownerId: "pinory-browser", cwd: this.projectDir,
      pluginId: "pinory-browser", pluginPath: browserRoot, serverName: "browser", transport: "stdio", executable: process.execPath, stop: () => this.stop() });
    this.registration.update({ pid: managed.processPid ?? managed.child.pid, status: "running" });
    const lines = createInterface({ input: managed.child.stdout });
    lines.on("line", line => {
      if (Buffer.byteLength(line) > 16 * 1024 * 1024) { void this.stop(); return; }
      try {
        const message = JSON.parse(line);
        if (message.method === "pinory/secret.request") {
          void dispatchBrowserSecret(message.params).then(value => this.write({ jsonrpc: "2.0", method: "pinory/secret.result", params: { id: message.params.id, ...value } })); return;
        }
        if (message.method === "pinory/display.data") { this.streams.get(message.params.id)?.(message.params.closed ? null : Buffer.from(message.params.data, "base64")); return; }
        if (message.method === "notifications/progress") { this.pending.get(Number(message.params.progressToken))?.progress?.(message.params); return; }
        const pending = this.pending.get(Number(message.id)); if (!pending) return;
        this.pending.delete(Number(message.id)); clearTimeout(pending.timer); pending.cleanup();
        if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
      } catch { /* Malformed worker output is never a host command. */ }
    });
    // Drain stderr; only sanitized tool error reports are returned to callers.
    managed.child.stderr.on("data", () => {});
    managed.child.once("exit", () => {
      if (this.managed === managed) this.managed = undefined;
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.cleanup(); pending.reject(new Error("浏览器服务已断开；任务未自动重试")); }
      this.pending.clear(); for (const cb of this.streams.values()) cb(null); this.streams.clear();
      void managed.cleanup();
      void this.registration?.unregister("crashed", "Browser Worker exited");
    });
    await this.request("initialize", {}, { timeout: 30000 });
  }
  request(method: string, params: Record<string, unknown>, options: McpCallOptions = {}): Promise<any> {
    if (!this.managed) return Promise.reject(new Error("浏览器服务未启动"));
    options.signal?.throwIfAborted();
    const id = this.nextId++;
    clearTimeout(this.idleTimer);
    return new Promise((resolveValue, reject) => {
      const cancel = () => {
        this.write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        const pending = this.pending.get(id); this.pending.delete(id); clearTimeout(pending?.timer); pending?.cleanup(); reject(new Error("浏览器操作已取消；未自动重试"));
      };
      const timer = setTimeout(cancel, options.maxTotalTimeout ?? options.timeout ?? 120000);
      options.signal?.addEventListener("abort", cancel, { once: true });
      this.pending.set(id, { resolve: resolveValue, reject, timer, progress: options.onprogress,
        cleanup: () => options.signal?.removeEventListener("abort", cancel) });
      this.write({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { ...(params._meta as object ?? {}), progressToken: id } } });
    });
  }
  private write(value: unknown) { this.managed?.child.stdin.write(`${JSON.stringify(value)}\n`); }
  async openStream(id: string, session: string, viewer: string, callback: (data: Buffer | null) => void) {
    this.streams.set(id, callback);
    try { await this.request("pinory/display.open", { id, session, viewer }); } catch (error) { this.streams.delete(id); throw error; }
  }
  sendStream(id: string, data: Buffer) { this.write({ jsonrpc: "2.0", method: "pinory/display.input", params: { id, data: data.toString("base64") } }); }
  closeStream(id: string) { this.streams.delete(id); this.write({ jsonrpc: "2.0", method: "pinory/display.close", params: { id } }); }
  scheduleIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(async () => {
      if (this.pending.size || this.streams.size || !this.managed) return;
      try { const idle = await this.request("pinory/idle", {}); if (idle.sessions === 0 && this.pending.size === 0) await this.stop(); } catch {}
    }, 120000); this.idleTimer.unref();
  }
  async stop() { clearTimeout(this.idleTimer); const managed = this.managed; this.managed = undefined; await managed?.terminate(); await this.registration?.unregister("stopped"); }
}

function worker(projectDir: string) {
  const key = pathKey(resolve(projectDir)); let value = workers.get(key);
  if (!value) { value = new BrowserWorker(resolve(projectDir)); workers.set(key, value); } return value;
}
function callerChain(projectDir: string, caller: BrowserCaller): PrincipalRef[] {
  if (!caller.pluginId) return [...(currentSecurityContext()?.chain ?? caller.chain ?? [{ kind: "project", id: projectDir }, { kind: "runtime", id: "pinory-browser", label: "Pinory 浏览器" }])];
  const resource = discoverPluginResources({ cwd: projectDir, agentDir }).find(r => readPluginManifest(r.path).id === caller.pluginId);
  if (!resource || !readPluginEnableState(projectDir, agentDir, caller.pluginId).loadEnabled) throw new Error(`插件已停用或卸载：${caller.pluginId}`);
  const manifest = readPluginManifest(resource.path);
  const file = manifest.manifestPath ?? resource.path;
  const fingerprint = createHash("sha256").update(readFileSync(file)).update(String(statSync(file).mtimeMs)).digest("hex");
  return [{ kind: "project", id: projectDir }, { kind: "plugin", id: caller.pluginId, label: manifest.name, version: manifest.version, fingerprint }];
}
export async function authorizeBrowser(projectDir: string, operation: string, args: Record<string, unknown>, caller: BrowserCaller = {}, signal?: AbortSignal) {
  if (readProjectRuntimeSettings(projectDir).executionProfile === "isolated-strict" && args.accountScope === "global") throw new Error("严格浏览器 Runner 当前只挂载项目账号；全局 Profile 未授权挂载，已拒绝执行。请使用项目账号或本机模式。");
  const chain = callerChain(projectDir, caller);
  const broker = getSecurityRuntime(projectDir).broker;
  if (!subscribedBrokers.has(broker)) {
    subscribedBrokers.add(broker);
    broker.onGrantRevoked(grant => {
      for (const [controller, receipt] of receipts) if (pathKey(receipt.request.principal.projectPath ?? "") === pathKey(projectDir) && receipt.result.matchedRuleIds.includes(grant.id)) controller.abort();
      if (["browser.control", "browser.*", "*"].includes(grant.capability)) for (const notify of revocationListeners) notify(projectDir);
    });
  }
  if (operation === "workflow_resume" && typeof args.runId === "string") {
    if (!/^[a-f0-9]{32}$/.test(args.runId)) throw new Error("无效的 Workflow 运行编号");
    const run = JSON.parse(readFileSync(join(projectDir, ".pi/data/pi-browser-automation/workflow-runs", `${args.runId}.json`), "utf8"));
    args = { ...args, ...run.source, session: args.session ?? run.session };
  }
  if (["workflow_replay", "workflow_resume"].includes(operation) && typeof args.skill === "string") {
    // Authenticate the actual Skill file/hash before it becomes permission provenance.
    const { pathToFileURL } = await import("node:url");
    const pathsModule = await import(pathToFileURL(join(browserRoot, "lib", "paths.mjs")).href);
    const workflowModule = await import(pathToFileURL(join(browserRoot, "lib", "workflow.mjs")).href);
    const source = pathsModule.withBrowserContext({ projectDir, agentDir }, () => workflowModule.inspectWorkflowSkill(args));
    if (!source.valid || source.workflowHash !== args.workflowHash) throw new Error("Skill 工作流 hash 不匹配，未启动执行");
    chain.push({ kind: "skill", id: args.skill, label: args.skill, fingerprint: source.workflowHash });
  }
  assertLegacyBrowserDenies(projectDir, operation, chain, caller);
  const w = worker(projectDir);
  const identity = w.managed ? await w.request("pinory/identity", { session: args.session }) : {};
  const scopedArgs = identity.session && typeof args.session === "string" ? { ...args, accountId: identity.accountId, accountScope: identity.accountScope } : args;
  let origin = identity.origin ?? "";
  if (typeof args.url === "string") {
    try { origin = new URL(args.url).origin; } catch { throw new Error("浏览器地址必须是完整有效的 URL"); }
  }
  const envKeys = Object.keys(createMcpWorkerEnvironment());
  return await withSecurityContext({ ...currentSecurityContext(), projectDir, chain }, () => authorizeExecutionAsync({ projectDir, capability: "browser-control", source: caller.pluginId ? "plugin" : "pi",
    operation, resourceKind: "browser", resource: `${scopedArgs.accountScope ?? "project"}/${scopedArgs.accountId ?? args.session ?? "default"}${origin ? `@${origin}` : ""}`,
    sessionId: caller.sessionId, taskId: caller.taskId, chain, signal,
    constraints: { cwd: projectDir, roots: currentSecurityContext()?.constraints?.roots ?? (readProjectRuntimeSettings(projectDir).executionProfile === "isolated-strict" ? [projectDir] : [projectDir, agentDir, runtimeDir]), network: "allow", allowedEnvironment: envKeys,
      timeoutMs: 3660000, maxOutputBytes: 16 * 1024 * 1024 }
  }));
}

// Keep explicit legacy denials at the old alias boundary; never promote an old allow.
export function assertLegacyBrowserDenies(projectDir: string, operation: string, chain: PrincipalRef[], caller: BrowserCaller = {}) {
  const resources: ResourceSelector[] = [{ kind: "path", path: `browser:${operation}`, access: "write" }, { kind: "mcp", server: "browser", tool: operation }];
  const principal = createSystemPrincipal({ projectId: projectDir, projectPath: projectDir, sessionId: caller.sessionId, taskId: caller.taskId,
    chain: [...chain, { kind: "plugin", id: "pi-browser-automation" }] });
  const denied = getSecurityRuntime(projectDir).broker.listGrants().find(grant => grant.effect === "deny" && !grant.revokedAt
    && resources.some(resource => matchesGrant({ ...grant, principalFingerprint: undefined, resourceFingerprint: grant.resourcePattern ? undefined : grant.resourceFingerprint },
      { capability: "mcp.invoke", operation: "invoke", principal, resource, source: "mcp" }, new Date())));
  if (denied) throw new Error(`旧浏览器工具拒绝规则仍有效：${denied.reason ?? denied.id}`);
}
export async function browserCall(projectDir: string, name: string, args: Record<string, unknown> = {}, caller: BrowserCaller = {}, options: McpCallOptions = {}): Promise<CallToolResult> {
  if (!coreBrowserTools().some(t => t.name === name)) throw new Error(`未知浏览器工具：${name}`);
  const controller = new AbortController(); const key = `${pathKey(projectDir)}\0${caller.pluginId ?? ""}`;
  const active = pluginCalls.get(key) ?? new Set<AbortController>(); active.add(controller); pluginCalls.set(key, active);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const secretRuntime = `browser-call:${randomUUID()}`;
  let secretRegistered = false;
  try {
    const authorization = await authorizeBrowser(projectDir, name, args, caller, signal);
    receipts.set(controller, authorization);
    // Recheck lifecycle after the user has approved a pending request.
    const currentChain = callerChain(projectDir, caller);
    if (caller.pluginId && currentChain.find(p => p.kind === "plugin")?.fingerprint !== authorization.request.principal.chain.find(p => p.kind === "plugin")?.fingerprint) throw new Error("等待审批期间插件版本已改变，原浏览器授权失效");
    signal.throwIfAborted();
    const w = worker(projectDir); await w.start(authorization);
    const projectId = listProjects().find(p => pathKey(p.path) === pathKey(projectDir))?.id;
    let secretEnv: Record<string, string> | undefined;
    const brokerUrl = process.env.PIAGENTUI_SECRET_BROKER_URL ?? process.env.PINORY_SECRET_BROKER_URL;
    if (projectId && brokerUrl) {
      let permissions: any[] = [{ provider: "*", actions: ["browser_type"] }];
      if (caller.pluginId) {
        const resource = discoverPluginResources({ cwd: projectDir, agentDir }).find(r => readPluginManifest(r.path).id === caller.pluginId)!;
        const manifest = readPluginManifest(resource.path);
        permissions = resolvePluginSecrets(manifest.secrets, readPluginConfigState(projectDir, caller.pluginId, manifest).effective)?.permissions ?? [];
      }
      const token = secretBroker().registerRuntime({ projectId, projectPath: projectDir, pluginId: caller.pluginId ?? "pinory-browser", runtimeId: secretRuntime, permissions });
      secretRegistered = true;
      if (caller.taskId) secretBroker().registerTask(secretRuntime, caller.taskId);
      secretEnv = { PIAGENTUI_SECRET_BROKER_URL: brokerUrl, PIAGENTUI_SECRET_BROKER_RUNTIME_ID: secretRuntime, PIAGENTUI_SECRET_BROKER_TOKEN: token,
        PIAGENTUI_SECRET_BROKER_PROJECT_ID: projectId, PIAGENTUI_SECRET_BROKER_PLUGIN_ID: caller.pluginId ?? "pinory-browser" };
    }
    const callTimeout = options.maxTotalTimeout ?? options.timeout ?? (/^workflow_(replay|resume)$/.test(name) ? 3660000 : /probe|seed_search/.test(name) ? 600000 : 120000);
    return await w.request("tools/call", { name, arguments: args, _meta: { piagentuiSecretTaskId: caller.taskId, pinorySecretEnv: secretEnv } },
      { ...options, signal, maxTotalTimeout: Math.min(callTimeout, authorization.result.snapshot.effectiveConstraints.timeoutMs ?? callTimeout) });
  } finally { receipts.delete(controller); if (secretRegistered) secretBroker().revokeRuntime(secretRuntime); active.delete(controller); if (!active.size) pluginCalls.delete(key); worker(projectDir).scheduleIdle(); }
}
export function browserMcpConnection(projectDir: string, caller: BrowserCaller = {}): HostMcpConnection {
  return { backend: "pi", pid: undefined, connect: async () => {}, listTools: async () => coreBrowserTools() as any,
    callTool: async (params, options) => browserCall(projectDir, params.name, params.arguments, { ...caller, taskId: typeof params._meta?.piagentuiSecretTaskId === "string" ? params._meta.piagentuiSecretTaskId : caller.taskId }, options),
    close: async () => {} };
}
export async function browserPanelCall(projectDir: string, viewer: string, action: string, payload: Record<string, unknown> = {}, signal?: AbortSignal): Promise<any> {
  const w = worker(projectDir);
  // Passive polling never starts a Worker or repeats an approval.
  const passive = ["pointer", "wheel", "key", "navigate", "history", "new_tab", "close_tab", "bootstrap", "refresh", "renew_control", "close_panel", "release_control", "select_session", "switch_tab"].includes(action);
  if (!w.managed && passive) return { ok: true, runtimes: [], tabs: [], view: null, message: "任务使用浏览器后，画面会显示在这里" };
  if (!passive) {
    const metadata = w.managed ? await w.request("pinory/panel", { sessionId: viewer, action: "metadata" }) : {};
    const authorization = await authorizeBrowser(projectDir, `display.${action}`, { ...payload, session: metadata.session, accountId: metadata.runtime?.accountId }, { sessionId: viewer }, signal); await w.start(authorization);
  }
  return w.request("pinory/panel", { sessionId: viewer, action, payload }, { signal, timeout: 15000 });
}
export const browserStreams = {
  open: (projectDir: string, id: string, session: string, viewer: string, cb: (data: Buffer | null) => void) => worker(projectDir).openStream(id, session, viewer, cb),
  input: (projectDir: string, id: string, data: Buffer) => worker(projectDir).sendStream(id, data),
  close: (projectDir: string, id: string) => worker(projectDir).closeStream(id)
};
export function revokeBrowserPlugin(projectDir: string, pluginId: string): void {
  for (const controller of pluginCalls.get(`${pathKey(projectDir)}\0${pluginId}`) ?? []) controller.abort();
  const runtime = getSecurityRuntime(projectDir);
  runtime.approvals.cancelWhere(r => r.principal.chain.some(p => p.kind === "plugin" && p.id === pluginId));
  for (const grant of runtime.broker.listGrants()) if (grant.sourcePluginId === pluginId) runtime.broker.revokeGrant(grant.id, "插件已停用或卸载");
}
export async function stopBrowserServices(projectDir?: string): Promise<void> {
  for (const [key, w] of workers) if (!projectDir || pathKey(projectDir) === key) {
    for (const notify of revocationListeners) notify(w.projectDir);
    await w.stop(); workers.delete(key);
  }
}

async function dispatchBrowserSecret({ token, path, body }: { token: string; path: string; body: unknown }) {
  try {
    switch (path) {
      case "/api/_secret-broker/task/start": return { status: 200, body: { task: secretBroker().startTask(token, body) } };
      case "/api/_secret-broker/task/end": secretBroker().finishTask(token, body); return { status: 200, body: { success: true } };
      case "/api/_secret-broker/request": return { status: 202, body: { request: secretBroker().createPending(token, body) } };
      case "/api/_secret-broker/consume": return { status: 200, body: await secretBroker().consume(token, body) };
      case "/api/_secret-broker/release": secretBroker().release(token, body); return { status: 200, body: { success: true } };
      default: throw new Error("Unknown Secret Broker method");
    }
  } catch (error) { return { status: error instanceof SecretBrokerError ? error.statusCode : 400, body: { error: error instanceof Error ? error.message : "Secret Broker failed" } }; }
}
