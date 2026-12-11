import { sandboxLayout } from "../../core/security/sandbox/registry.ts";
import { resolveContainerRuntime, containerNodeRuntime } from "../../core/security/sandbox/docker.ts";
import { inspectContainerNamespace } from "../../core/security/sandbox/namespace-state.ts";
import { planRuntimeAssetMounts } from "../../core/security/sandbox/runtime-mounts.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { createInterface } from "node:readline";
import { agentDir, resourcesDir, runtimeDir } from "../../core/paths.ts";
import { pathKey } from "../../core/path-utils.ts";
import { observeUserWait } from "../../core/user-wait.ts";
import { BrowserWorkerRequests } from "./worker-requests.ts";
import { browserSessionNamespace, publicBrowserResult } from "./session-routing.ts";
import { authorizeExecutionAsync } from "../../core/execution-policy.ts";
import { authorizeRuntimePreparation } from "../../core/runtime-installation.ts";
import { extensionDependencyMount, ensureExtensionDependencyDirectory } from "../../core/security/sandbox/extension-data-storage.ts";
import { planExtensionCodeMounts } from "../../core/security/worker-client.ts";
import { createExtensionAuthorizer } from "../../core/extension-authorization.ts";
import { currentSecurityContext, withSecurityContext } from "../../core/security/context.ts";
import { getSecurityRuntime } from "../../core/security/runtime.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "../../core/security/runner.ts";
import { effectiveRunnerConfig } from "../../core/security/runner-config.ts";
import { readProjectRuntimeSettings } from "../../core/project-settings.ts";
import { discoverExtensionResources } from "../../core/extension-discovery.ts";
import { createMcpWorkerEnvironment } from "../../core/mcp-worker-env.ts";
import { listProjects } from "../../core/project-store.ts";
import { currentProjectAgent } from "../../core/agent-context.ts";
import { secretBroker, SecretBrokerError } from "../../core/secret-broker.ts";
import { registerMcpRuntime } from "../../core/mcp-runtime-registry.ts";
import { browserTools, browserRoot } from "./plan.ts";
import { selectedBrowserProvider } from "./provider.ts";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { packageMountTarget } from "../../core/security/sandbox/mount-identity.ts";
import { extensionDataPath, extensionDataEnvironment, requireExtensionDataDirectory, prepareExtensionDataDirectories } from "../../../resources/extension-runtime/extension-data.ts";
import { planExtensionDataAccess } from "../../core/extension-data-context.ts";
import { APP_MODULE_IDLE_MS } from "../../core/extension-module-host.ts";
import { checkAppValue } from "../../core/apps/validation.ts";
import { prepareExtensionPackageForWorker } from "../../core/extension-environment.ts";
import { runProjectTask } from "../../core/project-execution-gate.ts";
import type { HostMcpConnection, McpCallOptions } from "../../core/mcp-client.ts";
import type { PrincipalRef } from "../../core/security/types.ts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type BrowserCaller = { panelOwner?: string; sessionId?: string; taskId?: string; extensionId?: string; extensionKind?: "app" | "plugin"; chain?: PrincipalRef[] };
type AuthorizedWorkflowSource = { skill: string; skillScope: "global" | "project"; workflowFile: string; workflowHash: string | null; raw: string };
// Bundled extension and server entrypoints must share ownership as well as source builds.
const shared = globalThis as typeof globalThis & { __pinoryBrowserWorkers?: Map<string, BrowserWorker>; __pinoryBrowserCalls?: Map<string, Set<AbortController>>; __pinoryBrowserRevocations?: Set<(projectDir: string) => void>; __pinoryBrowserReceipts?: Map<AbortController, AuthorizedExecution>; __pinoryBrowserBrokers?: WeakSet<object> };
const workers = shared.__pinoryBrowserWorkers ??= new Map();
const pluginCalls = shared.__pinoryBrowserCalls ??= new Map();
const revocationListeners = shared.__pinoryBrowserRevocations ??= new Set();
const receipts = shared.__pinoryBrowserReceipts ??= new Map<AbortController, AuthorizedExecution>();
const subscribedBrokers = shared.__pinoryBrowserBrokers ??= new WeakSet();
export function onBrowserRevoked(callback: (projectDir: string) => void): () => void { revocationListeners.add(callback); return () => revocationListeners.delete(callback); }
export function hasPendingBrowserCalls(projectDir: string): boolean {
  const prefix = pathKey(projectDir) + "\0";
  return [...pluginCalls.keys()].some(key => key.startsWith(prefix));
}

/** One project has one owner. MCP facades release a reference; only this service stops the Worker. */
export class BrowserWorker {
  managed?: ManagedExecutionProcess;
  private starting?: Promise<void>;
  private startQueue: Promise<unknown> = Promise.resolve();
  private stopping?: Promise<void>;
  private requests = new BrowserWorkerRequests(value => this.write(value));
  private streams = new Map<string, (data: Buffer | null) => void>();
  private settingsFingerprint = "";
  private activeTasks = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private browserIdleExpired = false;
  private lastActivityAt = Date.now();
  private activityVersion = 0;
  private idleProbeFailures = 0;
  private idleRetryAt = 0;
  private idleProbe?: { managed: ManagedExecutionProcess; reschedule: boolean };
  private registration?: ReturnType<typeof registerMcpRuntime>;
  readonly projectDir: string;
  private readonly installation?: "shared";
  constructor(projectDir: string, installation?: "shared") { this.projectDir = projectDir; this.installation = installation; }
  async acquire(authorization: AuthorizedExecution, signal?: AbortSignal): Promise<{ release(): void }> {
    this.cancelIdle();
    const operation = this.startQueue.then(async () => {
      await this.ensureStarted(authorization, signal);
      return this.retainTask();
    });
    this.startQueue = operation.catch(() => {});
    return operation;
  }
  retainTask(touch = true): { release(): void } {
    this.cancelIdle();
    if (touch) { this.browserIdleExpired = false; this.activityVersion++; this.idleProbeFailures = 0; this.idleRetryAt = 0; }
    this.activeTasks++;
    let released = false;
    return { release: () => { if (!released) { released = true; this.activeTasks = Math.max(0, this.activeTasks - 1); if (touch) { this.lastActivityAt = Date.now(); this.activityVersion++; } this.scheduleIdle(); } } };
  }
  private cancelIdle() { if (this.idleTimer) clearTimeout(this.idleTimer); this.idleTimer = undefined; }
  private scheduleIdle() {
    this.cancelIdle();
    if (!this.managed || this.installation) return;
    if (this.idleProbe?.managed === this.managed) { this.idleProbe.reschedule = true; return; }
    if (this.activeTasks || this.streams.size || this.starting || this.stopping) return;
    const managed = this.managed;
    const activityVersion = this.activityVersion;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      const probe = { managed, reschedule: false }; this.idleProbe = probe;
      let retry = false;
      void this.request("pinory/idle", {}, { timeout: 5000 }).then(async state => {
        if (this.managed !== managed || this.activityVersion !== activityVersion) return;
        this.idleProbeFailures = 0; this.idleRetryAt = 0;
        if (state.sessions === 0 && state.jobs === 0 && !this.activeTasks && !this.requests.size && !this.streams.size && !this.starting && !this.stopping) await this.stop();
      }).catch(() => {
        // A transient response failure must not discard the only retirement
        // timer. Back off only this idle Worker; no healthy-resource polling.
        if (this.managed === managed && this.activityVersion === activityVersion) {
          this.idleRetryAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(4, this.idleProbeFailures++));
          retry = true;
        }
      }).finally(() => {
        if (this.idleProbe !== probe) return;
        this.idleProbe = undefined;
        if (this.managed === managed && (retry || probe.reschedule || this.activityVersion !== activityVersion)) this.scheduleIdle();
      });
    }, Math.max(0, this.idleRetryAt - Date.now(), this.browserIdleExpired ? 0 : this.lastActivityAt + APP_MODULE_IDLE_MS - Date.now()));
    this.idleTimer.unref();
  }
  isStartingWithoutProcess(): boolean { return Boolean(this.starting && !this.managed); }
  private async ensureStarted(authorization: AuthorizedExecution, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.stopping) await this.stopping;
    const limits = authorization.result.snapshot.effectiveConstraints;
    const fingerprint = JSON.stringify([readProjectRuntimeSettings(this.projectDir).executionMode, limits.runner, limits.network,
      limits.roots, limits.globalAccess, limits.maxMemoryBytes, limits.maxProcesses, limits.containerImage, limits.containerUser,
      limits.runner === "isolated-strict" || limits.runner === "container" ? effectiveRunnerConfig() : undefined]);
    if (this.managed) {
      if (this.settingsFingerprint !== fingerprint) {
        await this.waitForRequestsIdle(signal);
        await this.stop();
      }
      if (this.managed) return;
    }
    if (this.starting) { await this.starting; if (this.settingsFingerprint !== fingerprint) { await this.waitForRequestsIdle(signal); await this.stop(); } else return; }
    this.starting = this.launch(authorization, fingerprint);
    try { await this.starting; } finally { this.starting = undefined; }
  }
  private async launch(authorization: AuthorizedExecution, fingerprint: string) {
    const constraints = authorization.result.snapshot.effectiveConstraints;
    const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, this.projectDir);
    const mapped = sandboxLayout(backend).filesystem === "mapped";
    const sandboxed = sandboxLayout(backend).compiledWorker;
    const namespaceRuntime = backend === "container" ? resolveContainerRuntime() : undefined;
    const projectPath = mapped ? "/workspace" : this.projectDir;
    const app = discoverExtensionResources({ cwd: this.projectDir, agentDir, kind: "app" }).find(r => r.manifest.id === "pinory-browser");
    if (!app || app.error) throw new Error("浏览器 App 已停用或不可用");
    const preparedData = prepareExtensionDataDirectories({ projectDir: this.projectDir, id: "pinory-browser", kind: "app", agentDir, resourcesDir,
      dataScopes: app.manifest.dataScopes, installationScope: app.scope });
    const allocated = constraints.globalAccess === "deny" ? { ...preparedData, global: undefined, globalDefaults: undefined } : preparedData;
    const access = planExtensionDataAccess(allocated, backend, this.projectDir, projectPath);
    const data = access.data;
    const browserDataRoot = requireExtensionDataDirectory(data, "project");
    // The browser Worker is the runtime of the verified browser App. In a
    // mapped sandbox it must execute from the same package identity used by
    // every other extension Worker; exposing the broad resources tree would
    // make the Supervisor hide the App package and leave the Worker unable to
    // resolve its own entrypoint.
    let browserPackageRoot = browserRoot;
    let browserDependencyModulesRoot: string | undefined;
    let packageFingerprint: string | undefined;
    let dependencyUses: Awaited<ReturnType<typeof prepareExtensionPackageForWorker>>["dependencyUses"];
    if (mapped && sandboxLayout(backend).runtimePlatform === "linux") {
      const packageAuthorization = { ...authorization, result: { ...authorization.result, snapshot: { ...authorization.result.snapshot,
        effectiveConstraints: { ...authorization.result.snapshot.effectiveConstraints, runner: backend,
          extensionStorage: { id: "pinory-browser", kind: "app" as const, packagePath: browserRoot, data: allocated } } } } };
      const preparedPackage = await prepareExtensionPackageForWorker({ projectDir: this.projectDir, extensionId: "pinory-browser",
        extensionKind: "app", agentDir, packageRoot: browserRoot, authorization: packageAuthorization });
      browserPackageRoot = preparedPackage.packageRoot;
      browserDependencyModulesRoot = preparedPackage.dependencyModulesRoot;
      packageFingerprint = preparedPackage.packageFingerprint;
      dependencyUses = preparedPackage.dependencyUses;
    }
    const packageTarget = mapped ? packageMountTarget(browserRoot) : browserRoot;
    const workerEntry = mapped ? posix.join(packageTarget, "mcp", "worker.mjs") : join(packageTarget, "mcp", "worker.mjs");
    const workerJoin = mapped ? posix.join : join;
    const workerAgentDir = sandboxed
      ? workerJoin(browserDataRoot, "worker-home", ".pi")
      : agentDir;
    const env = createMcpWorkerEnvironment(undefined, {
      PINORY_PROJECT_DIR: projectPath,
      PINORY_AGENT_DIR: workerAgentDir,
      PINORY_RUNTIME_DIR: mapped ? "/pinory/runtime" : runtimeDir,
      ...extensionDataEnvironment("pinory-browser", "app", data),
      PINORY_BROWSER_GLOBAL_ACCOUNTS: data.global ? "1" : "0",
      PINORY_BROWSER_GLOBAL_ACCOUNT_WRITE_ALLOWED: browserAccountCapabilities(this.projectDir, constraints).globalWritable ? "1" : "0",
      ...(sandboxed ? { PINORY_BROWSER_GLOBAL_SKILLS_DIR: mapped ? "/pinory/global-skills" : join(agentDir, "skills") } : {}),
      PINORY_REQUIRE_RUNNER: "1", PINORY_RUNNER_MANAGED: "1", PINORY_BROWSER_CORE_SERVICE: "1",
      PINORY_SECRET_BROKER_TRANSPORT: "stdio"
    });
    env.PINORY_RUNTIME_INSTALL_ALLOWED = this.installation ? "1" : "0";
    delete env.PINORY_BROWSER_STAGING_DIR;
    if (sandboxed) {
      const workerHome = workerJoin(browserDataRoot, "worker-home");
      const workerTemp = workerJoin(workerHome, "Temp");
      mkdirSync(join(allocated.project!, "worker-home", "Temp"), { recursive: true });
      Object.assign(env, { HOME: workerHome, USERPROFILE: workerHome, TEMP: workerTemp, TMP: workerTemp, TMPDIR: workerTemp,
        PINORY_HOME: workerHome, PINORY_RUNTIME_HOME: workerHome,
        PINORY_CACHE_DIR: workerJoin(workerHome, "cache"), XDG_CACHE_HOME: workerJoin(workerHome, "cache", "xdg"),
        XDG_CONFIG_HOME: workerJoin(workerHome, ".config"), XDG_DATA_HOME: workerJoin(workerHome, ".local", "share"),
        PI_CODING_AGENT_DIR: workerAgentDir, PI_CODING_AGENT_SESSION_DIR: workerJoin(workerAgentDir, "sessions"),
        PINORY_RESOURCES_DIR: mapped ? "/pinory/resources" : resourcesDir,
        // Browser package code is mounted at a stable hashed package path.
        // Resolve its shared Pinory dependencies through the image/runtime
        // root instead of assuming a host-relative node_modules directory.
        PINORY_NODE_MODULES_DIR: "/pinory/node_modules" });
      if (mapped) env.PATH = "/usr/local/bin:/usr/bin:/bin";
    }
    // Running uses read-only programs. Only a separately authorized, short-lived
    // preparation process receives write access to this component's directories.
    const assets = sandboxed ? planRuntimeAssetMounts(runtimeDir, backend, this.installation === "shared" ? [
      { directory: "browsers", access: "write" }, { directory: "downloads/pinory-browser", access: "write" }
    ] : [{ directory: "browsers", access: "read" }]) : undefined;
    // The App owns its private program layout; Core only assigns/mounts the
    // existing extension dependency storage. Ordinary Workers receive it RO.
    const assigned = extensionDependencyMount(this.projectDir, "pinory-browser", "app", backend, mapped);
    const dependencyMount = assigned.volume || ensureExtensionDependencyDirectory(this.projectDir, assigned.path)
      ? assigned.mount : undefined;
    if (dependencyMount) env.PINORY_EXTENSION_DEPENDENCY_DIR = dependencyMount.target;
    this.managed = await new ExecutionRunner(getSecurityRuntime(this.projectDir).broker).start({
      executable: sandboxLayout(backend).nodeExecutable,
      arguments: [workerEntry],
      cwd: this.projectDir, env,
      persistentService: true,
      dependencyUses,
      // This is the receipt for the concrete browser operation, not a second MCP approval.
      authorization: { ...authorization, result: { ...authorization.result, snapshot: { ...authorization.result.snapshot,
        effectiveConstraints: { ...constraints, runner: backend, allowedEnvironment: Object.keys(env),
          // The Runner performs the host-to-sandbox translation exactly once.
          // Keep this verified storage contract in host form so its generic
          // extension mount planner can map project/global data correctly.
          extensionStorage: { id: "pinory-browser", kind: "app", packagePath: browserRoot, data: allocated } } } } },
      readOnlyMounts: sandboxed ? [...planExtensionCodeMounts(browserPackageRoot, backend, browserRoot, browserDependencyModulesRoot, packageFingerprint),
        { source: resourcesDir, target: mapped ? "/pinory/resources" : resourcesDir }, ...access.readOnlyMounts, ...assets!.readOnlyMounts,
        ...(dependencyMount ? [dependencyMount] : []),
        ...(existsSync(join(agentDir, "skills")) ? [{ source: join(agentDir, "skills"), target: mapped ? "/pinory/global-skills" : join(agentDir, "skills") }] : [])] : undefined,
      writableMounts: sandboxed ? [...access.writableMounts, ...assets!.writableMounts] : undefined
    });
    this.settingsFingerprint = fingerprint;
    const managed = this.managed;
    managed.control?.update({ kind: "service", label: "pinory-browser/browser", extension: { kind: "app", id: "pinory-browser" },
      activity: () => ({ busy: this.activeTasks > 0 || this.requests.size > 0, requests: this.requests.size, streams: this.streams.size }),
      checkActivity: async () => {
        // Read-only owner probe, without a request lease or an idle timestamp touch.
        const state = await this.request("pinory/idle", {}, { timeout: 5000 });
        return { busy: this.activeTasks > 0 || this.requests.size > 0 || state.jobs > 0,
          requests: this.requests.size, streams: this.streams.size };
      }, stop: () => this.stop() });
    if (!this.installation) this.registration = registerMcpRuntime({ id: `pinory-browser:${pathKey(this.projectDir)}`, ownerId: "pinory-browser", cwd: this.projectDir,
      pluginId: "pinory-browser", extensionKind: "app", pluginPath: browserRoot, serverName: "browser", transport: "stdio", executable: process.execPath, stop: () => this.stop() });
    this.registration?.update({ pid: managed.processPid ?? managed.child.pid, status: "running" });
    const registration = this.registration;
    const lines = createInterface({ input: managed.child.stdout });
    lines.on("line", line => {
      if (Buffer.byteLength(line) > 16 * 1024 * 1024) { void this.stop(); return; }
      try {
        const message = JSON.parse(line);
        if (message.method === "pinory/idle") {
          if (message.params?.sessions === 0) { this.browserIdleExpired = message.params.expired === true; this.scheduleIdle(); }
          return;
        }
        if (message.method === "pinory/namespace.inspect") {
          const id = message.params?.id, namespace = message.params?.namespace;
          if (typeof id !== "string" || typeof namespace !== "string") return;
          const observedAt = typeof message.params.observedAt === "string" ? message.params.observedAt : undefined;
          void (namespaceRuntime ? inspectContainerNamespace(namespaceRuntime, namespace, undefined, containerNodeRuntime().target, observedAt) : Promise.resolve("unknown")).then(state => {
            if (this.managed === managed) this.write({ jsonrpc: "2.0", method: "pinory/namespace.result", params: { id, state } });
          });
          return;
        }
        if (message.method === "pinory/secret.request") {
          void dispatchBrowserSecret(message.params).then(value => this.write({ jsonrpc: "2.0", method: "pinory/secret.result", params: { id: message.params.id, ...value } })); return;
        }
        if (message.method === "pinory/display.data") {
          const callback = this.streams.get(message.params.id);
          if (message.params.closed) { this.streams.delete(message.params.id); this.scheduleIdle(); }
          callback?.(message.params.closed ? null : Buffer.from(message.params.data, "base64")); return;
        }
        if (message.method === "notifications/progress") { this.requests.progress(message.params); return; }
        this.requests.receive(message);
      } catch { /* Malformed worker output is never a host command. */ }
    });
    // Drain stderr; only sanitized tool error reports are returned to callers.
    managed.child.stderr.on("data", () => {});
    managed.child.once("exit", () => {
      void managed.cleanup();
      void registration?.unregister("crashed", "Browser Worker exited");
      if (this.managed && this.managed !== managed) return;
      this.cancelIdle();
      if (this.managed === managed) this.managed = undefined;
      this.requests.disconnect(); for (const cb of this.streams.values()) cb(null); this.streams.clear();
    });
    await this.request("pinory/ready", {}, { timeout: 30000 });
  }
  request(method: string, params: Record<string, unknown>, options: McpCallOptions = {}): Promise<any> {
    if (!this.managed) return Promise.reject(new Error("浏览器服务未启动"));
    return this.requests.request(method, params, options);
  }
  async currentRequest(method: string, params: Record<string, unknown>, options: McpCallOptions = {}, touch = true): Promise<any> {
    const lease = this.retainTask(touch);
    try { return await this.request(method, params, options); } finally { lease.release(); }
  }
  private async waitForRequestsIdle(signal?: AbortSignal): Promise<void> {
    while (this.activeTasks > 0 || this.requests.size > 0) {
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, 25);
        const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error("浏览器任务已取消")); };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
  private write(value: unknown) { this.managed?.child.stdin.write(`${JSON.stringify(value)}\n`); }
  async openStream(id: string, session: string, viewer: string, callback: (data: Buffer | null) => void) {
    this.cancelIdle();
    this.streams.set(id, callback);
    try { await this.currentRequest("pinory/display.open", { id, session, viewer }, {}, false); } catch (error) { this.streams.delete(id); this.scheduleIdle(); throw error; }
  }
  sendStream(id: string, data: Buffer) { this.write({ jsonrpc: "2.0", method: "pinory/display.input", params: { id, data: data.toString("base64") } }); }
  closeStream(id: string) { this.streams.delete(id); this.write({ jsonrpc: "2.0", method: "pinory/display.close", params: { id } }); this.scheduleIdle(); }
  async stop() {
    this.cancelIdle();
    if (this.stopping) return this.stopping;
    this.stopping = this.finishStop();
    try { await this.stopping; } finally { this.stopping = undefined; }
  }
  private async finishStop() {
    if (this.starting) { try { await this.starting; } catch { /* Failed startup still needs cleanup. */ } }
    const managed = this.managed;
    try {
      if (managed) await this.request("pinory/shutdown", {}, { timeout: 20000 });
    } catch { /* Revocation and failed shutdown still require bounded termination. */ }
    finally {
      if (this.managed === managed) this.managed = undefined;
      await managed?.terminate();
      await this.registration?.unregister("stopped");
    }
  }
}

function worker(projectDir: string) {
  const key = pathKey(resolve(projectDir)); let value = workers.get(key);
  if (!value) { value = new BrowserWorker(resolve(projectDir)); workers.set(key, value); } return value;
}
function callerChain(projectDir: string, caller: BrowserCaller): PrincipalRef[] {
  if (!caller.extensionId) return [...(currentSecurityContext()?.chain ?? caller.chain ?? [{ kind: "project", id: projectDir }, { kind: "app", id: "pinory-browser", label: "浏览器" }])];
  const kind = caller.extensionKind ?? "plugin";
  const resource = discoverExtensionResources({ cwd: projectDir, agentDir }).find(r => r.kind === kind && r.manifest.id === caller.extensionId);
  if (!resource || resource.error) throw new Error(`扩展已停用或卸载：${kind}:${caller.extensionId}`);
  const manifest = resource.manifest;
  const file = manifest.manifestPath ?? resource.path;
  const fingerprint = createHash("sha256").update(readFileSync(file)).update(String(statSync(file).mtimeMs)).digest("hex");
  return [{ kind: "project", id: projectDir }, { kind, id: caller.extensionId, label: manifest.name, version: manifest.version, fingerprint }];
}
type Provider = NonNullable<ReturnType<typeof selectedBrowserProvider>>;
export async function authorizeBrowser(projectDir: string, operation: string, args: Record<string, unknown>, caller: BrowserCaller = {}, signal?: AbortSignal, authorizedWorkflowSource?: AuthorizedWorkflowSource, detached = false, provider?: Provider) {
  const chain = callerChain(projectDir, caller);
  if (provider && caller.extensionId) {
    const inherited = currentSecurityContext()?.chain;
    if (inherited?.length) {
      const origin = chain.at(-1)!;
      chain.splice(0, chain.length, ...inherited);
      if (chain.at(-1)?.id === origin.id && chain.at(-1)?.kind === origin.kind) chain.pop();
      chain.push(origin);
    }
  }
  const broker = getSecurityRuntime(projectDir).broker;
  if (!subscribedBrokers.has(broker)) {
    subscribedBrokers.add(broker);
    broker.onGrantRevoked(grant => {
      for (const [controller, receipt] of receipts) if (pathKey(receipt.request.principal.projectPath ?? "") === pathKey(projectDir) && receipt.result.matchedRuleIds.includes(grant.id)) controller.abort();
      if (["browser.control", "browser.*", "*"].includes(grant.capability)) for (const notify of revocationListeners) notify(projectDir);
    });
  }
  if (!provider && operation === "workflow_resume" && typeof args.runId === "string") {
    if (!/^[a-f0-9]{32}$/.test(args.runId)) throw new Error("无效的 Workflow 运行编号");
    const run = JSON.parse(readFileSync(join(extensionDataPath(projectDir, "pinory-browser", "app"), "workflow-runs", `${args.runId}.json`), "utf8"));
    args = { ...args, ...run.source, session: args.session ?? run.session };
  }
  if (["workflow_replay", "workflow_resume"].includes(operation) && typeof args.skill === "string") {
    // Authenticate the actual Skill file/hash before it becomes permission provenance.
    const source = authorizedWorkflowSource ?? await resolveBrowserWorkflowSource(projectDir, operation, args);
    if (!source?.workflowHash || source.skill !== args.skill || source.workflowHash !== args.workflowHash) {
      throw new Error("Skill 工作流 hash 不匹配，未启动执行");
    }
    chain.push({ kind: "skill", id: source.skill, label: source.skill, fingerprint: source.workflowHash });
  }
  const w = detached || provider ? undefined : worker(projectDir);
  const identity = w?.managed ? await w.currentRequest("pinory/identity", { session: args.session }, {}, false) : {};
  const scopedArgs = identity.session && typeof args.session === "string" ? { ...args, accountId: identity.accountId, accountScope: identity.accountScope } : args;
  let origin = identity.origin ?? "";
  if (typeof args.url === "string") {
    try { origin = new URL(args.url).origin; } catch { throw new Error("浏览器地址必须是完整有效的 URL"); }
  }
  const envKeys = Object.keys(createMcpWorkerEnvironment());
  const authorize = provider ? createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: provider.id, extensionKind: "app", expectedPath: provider.packagePath })
    : caller.extensionId ? createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: caller.extensionId, extensionKind: caller.extensionKind ?? "plugin" }) : authorizeExecutionAsync;
  return await withSecurityContext({ ...currentSecurityContext(), projectDir, chain }, () => authorize({ projectDir, capability: "browser-control", source: caller.extensionId ? caller.extensionKind ?? "plugin" : "pi",
    operation, resourceKind: "browser", resource: `${provider ? `provider:${provider.id}/` : ""}${scopedArgs.accountScope ?? "project"}/${scopedArgs.accountId ?? args.session ?? "default"}${origin ? `@${origin}` : ""}`,
    sessionId: caller.sessionId, taskId: caller.taskId, chain, signal,
    ...(detached ? { background: true, waitTimeoutMs: 0 } : {}),
    constraints: { cwd: projectDir, roots: currentSecurityContext()?.constraints?.roots ?? (readProjectRuntimeSettings(projectDir).executionMode === "project-isolated" ? [projectDir] : [projectDir, agentDir, runtimeDir]), network: "allow", allowedEnvironment: envKeys,
      timeoutMs: 3660000, maxOutputBytes: 16 * 1024 * 1024 }
  }));
}

export async function resolveBrowserWorkflowSource(projectDir: string, operation: string, args: Record<string, unknown>): Promise<AuthorizedWorkflowSource | undefined> {
  const file = await resolveBrowserWorkflowFile(projectDir, operation, args);
  if (!file) return;
  const { resolvedPath: _hostPath, ...source } = file;
  return source;
}

/** The host path is available only to Core when matching the selected Skill's mount. */
export async function resolveBrowserWorkflowFile(projectDir: string, operation: string, args: Record<string, unknown>): Promise<(AuthorizedWorkflowSource & { resolvedPath: string }) | undefined> {
  if (!["workflow_skill_inspect", "workflow_replay", "workflow_resume"].includes(operation)) return;
  let workflowArgs = args;
  if (operation === "workflow_resume") {
    if (typeof args.runId !== "string" || !/^[a-f0-9]{32}$/.test(args.runId)) throw new Error("无效的 Workflow 运行编号");
    const run = JSON.parse(readFileSync(join(extensionDataPath(projectDir, "pinory-browser", "app"), "workflow-runs", args.runId + ".json"), "utf8"));
    workflowArgs = { ...args, ...run.source, session: args.session ?? run.session };
  }
  if (typeof workflowArgs.skill !== "string") return;
  const { pathToFileURL } = await import("node:url");
  const pathsModule = await import(pathToFileURL(join(browserRoot, "lib", "paths.mjs")).href);
  const workflowModule = await import(pathToFileURL(join(browserRoot, "lib", "workflow.mjs")).href);
  const resolved = pathsModule.withBrowserContext({ projectDir, agentDir }, () => workflowModule.resolveWorkflowSkillSource(workflowArgs));
  if (operation !== "workflow_skill_inspect" && !resolved.valid) {
    throw new Error("Skill 工作流无效，未启动执行：" + (resolved.validationErrors ?? []).slice(0, 5).join("; "));
  }
  if (operation !== "workflow_skill_inspect" && resolved.workflowHash !== workflowArgs.workflowHash) {
    throw workflowModule.workflowSkillHashMismatch({ suppliedHash: workflowArgs.workflowHash, actualHash: resolved.workflowHash,
      skill: resolved.skill, skillScope: resolved.skillScope, workflowFile: resolved.workflowFile });
  }
  return {
    skill: resolved.skill,
    skillScope: resolved.skillScope,
    workflowFile: resolved.workflowFile,
    workflowHash: resolved.workflowHash,
    raw: resolved.raw,
    resolvedPath: resolved.resolvedPath,
  };
}

export async function browserCall(projectDir: string, name: string, args: Record<string, unknown> = {}, caller: BrowserCaller = {}, options: McpCallOptions = {}): Promise<CallToolResult> {
  return await runProjectTask(projectDir, () => observeUserWait(() => {}, () => callBrowser(projectDir, name, args, caller, options)), options.signal);
}

export function browserAccountCapabilities(projectDir: string, constraints = currentSecurityContext()?.constraints) {
  const globalAccess = constraints?.globalAccess;
  return {
    globalReadable: globalAccess !== "deny",
    globalWritable: readProjectRuntimeSettings(projectDir).executionMode === "host-unrestricted" && !constraints?.readOnly && globalAccess !== "read" && globalAccess !== "deny"
  };
}
export function browserRuntimeCapabilities(projectDir: string, constraints = currentSecurityContext()?.constraints) {
  const canInstall = browserAccountCapabilities(projectDir, constraints).globalWritable
    && !constraints?.readOnly && constraints?.runner !== "container" && constraints?.runner !== "isolated-strict";
  return { canInstall, ...(!canInstall ? { reason: "浏览器 App 不能直接写入共享 runtime。可使用已安装的浏览器；如缺少当前系统版本，请让项目 Agent 通过 manage_runtime 查询或申请安装。" } : {}) };
}
function assertBrowserInstallation(projectDir: string, name: string, constraints = currentSecurityContext()?.constraints) {
  if (!["browser_install", "fingerprint_install"].includes(name)) return;
  const capabilities = browserRuntimeCapabilities(projectDir, constraints);
  if (!capabilities.canInstall) {
    throw Object.assign(new Error(capabilities.reason), { code: "BROWSER_RUNTIME_READ_ONLY" });
  }
}
function assertAccountMutation(projectDir: string, name: string, args: Record<string, unknown>, constraints = currentSecurityContext()?.constraints) {
  if (["account_save", "account_delete"].includes(name) && args.accountScope === "global" && !browserAccountCapabilities(projectDir, constraints).globalWritable) {
    throw Object.assign(new Error("当前项目只能使用全局浏览器账号；创建、修改或删除全局账号需要本机模式权限。可创建项目账号。"), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
  }
}

async function callBrowser(projectDir: string, name: string, args: Record<string, unknown>, caller: BrowserCaller, options: McpCallOptions): Promise<CallToolResult> {
  const tool = browserTools().find(t => t.name === name);
  if (!tool) throw new Error(`未知浏览器工具：${name}`);
  // Both App SDK and MCP facades enter here. Reject hidden Worker options
  // before authorization, namespace decoration, or starting any process.
  try { checkAppValue(args, tool.inputSchema); }
  catch { throw Object.assign(new Error(`浏览器工具 ${name} 的参数不符合工具声明，未执行。`), { code: "BROWSER_TOOL_ARGUMENTS_INVALID" }); }
  assertAccountMutation(projectDir, name, args);
  assertBrowserInstallation(projectDir, name);
  caller = { ...caller, sessionId: currentSecurityContext()?.sessionId ?? caller.sessionId };
  const namespace = browserSessionNamespace(caller);
  const publicSession = args.session;
  args = namespace.arguments(args);
  const selection = selectedBrowserProvider(projectDir);
  const provider = selection?.entry ? selection : undefined;
  if (currentSecurityContext()?.browserProviderId) throw new Error("A browser provider cannot delegate back to itself");
  if (provider && ["browser_install", "fingerprint_install", "workflow_resume"].includes(name)) {
    throw new Error("This operation is not supported by the external browser provider contract v1");
  }
  if (name === "workflow_resume" && typeof args.runId === "string" && /^[a-f0-9]{32}$/.test(args.runId)) {
    const run = JSON.parse(readFileSync(join(extensionDataPath(projectDir, "pinory-browser", "app"), "workflow-runs", `${args.runId}.json`), "utf8"));
    if (!namespace.owns(run.session)) throw new Error("该浏览器任务属于另一个 Agent 会话");
  }
  const controller = new AbortController(); const key = `${pathKey(projectDir)}\0${caller.extensionKind ?? "plugin"}\0${caller.extensionId ?? ""}`;
  const active = pluginCalls.get(key) ?? new Set<AbortController>(); active.add(controller); pluginCalls.set(key, active);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const secretRuntime = `browser-call:${randomUUID()}`;
  let secretRegistered = false;
  let installer: BrowserWorker | undefined;
  let workerLease: { release(): void } | undefined;
  try {
    const workflowSource = name === "workflow_skill_inspect" ? undefined : await resolveBrowserWorkflowSource(projectDir, name, args);
    let authorization = await authorizeBrowser(projectDir, name, args, caller, signal, workflowSource, false, provider);
    assertAccountMutation(projectDir, name, args, authorization.result.snapshot.effectiveConstraints);
    assertBrowserInstallation(projectDir, name, authorization.result.snapshot.effectiveConstraints);
    const sourceForWorker = workflowSource ?? await resolveBrowserWorkflowSource(projectDir, name, args);
    if (provider?.entry) {
      receipts.set(controller, authorization);
      signal.throwIfAborted();
      if (selectedBrowserProvider(projectDir)?.binding !== provider.binding) throw new Error("Browser provider changed before dispatch");
      const limits = authorization.result.snapshot.effectiveConstraints;
      const deadline = Math.min(options.maxTotalTimeout ?? options.timeout ?? (name === "workflow_replay" ? 3660000 : 120000), limits.timeoutMs ?? 3660000);
      const context = { ...currentSecurityContext(), projectDir, chain: authorization.request.principal.chain, constraints: limits,
        browserProviderId: provider.id, appConnectionId: undefined, extensionCallId: undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(deadline)]) };
      const { callExtensionModuleJson } = await import("../../core/extension-module-host.ts");
      const operation = { projectDir, extensionId: provider.id, extensionKind: "app" as const, packagePath: provider.packagePath,
        entry: provider.entry, handler: "callBrowser", mode: "json" as const, context, boundary: { dataScopes: ["project" as const] } };
      const result = await withSecurityContext(context, () => callExtensionModuleJson(operation,
        { version: 1, name, arguments: args, ...(sourceForWorker && { workflowSource: sourceForWorker }) }, () => {
          if (selectedBrowserProvider(projectDir)?.binding !== provider.binding) throw new Error("Browser provider changed before dispatch");
          if (caller.extensionId) callerChain(projectDir, caller);
        }));
      return publicBrowserResult(CallToolResultSchema.parse(result), typeof publicSession === "string" ? new Map([[String(args.session), publicSession]]) : new Map());
    }
    if (name === "fingerprint_install" || name === "browser_install") {
      if (args.confirm !== true) throw new Error("安装浏览器需要 confirm=true");
      const directories = ["browsers", "downloads/pinory-browser"];
      authorization = await authorizeRuntimePreparation(projectDir, directories, authorization, signal);
      installer = new BrowserWorker(projectDir, "shared");
      args = { confirm: true };
    }
    receipts.set(controller, authorization);
    // Recheck lifecycle after the user has approved a pending request.
    const currentChain = callerChain(projectDir, caller);
    if (caller.extensionId && currentChain.find(p => p.kind === (caller.extensionKind ?? "plugin"))?.fingerprint !== authorization.request.principal.chain.find(p => p.kind === (caller.extensionKind ?? "plugin"))?.fingerprint) throw new Error("等待审批期间插件版本已改变，原浏览器授权失效");
    signal.throwIfAborted();
    const w = installer ?? worker(projectDir);
    workerLease = await w.acquire(authorization, signal);
    const projectId = listProjects().find(p => pathKey(p.path) === pathKey(projectDir))?.id;
    let secretEnv: Record<string, string> | undefined;
    const brokerUrl = process.env.PINORY_SECRET_BROKER_URL;
    if (projectId && brokerUrl) {
      // Native browser calls run in the same Agent capability context as MCP
      // workers.  The caller identifies the extension for audit/ownership;
      // it does not have to repeat a credential declaration in its manifest.
      const permissions = [{ provider: "*", actions: ["*"] }];
      const token = secretBroker().registerRuntime({ projectId, projectPath: projectDir, pluginId: caller.extensionId ?? "pinory-browser", runtimeId: secretRuntime, permissions,
        agentId: currentProjectAgent(projectDir)?.agentId, chain: authorization.request.principal.chain, sessionId: caller.sessionId });
      secretRegistered = true;
      if (caller.taskId) secretBroker().registerTask(secretRuntime, caller.taskId);
      secretEnv = { PINORY_SECRET_BROKER_URL: brokerUrl, PINORY_SECRET_BROKER_RUNTIME_ID: secretRuntime, PINORY_SECRET_BROKER_TOKEN: token,
        PINORY_SECRET_BROKER_PROJECT_ID: projectId, PINORY_SECRET_BROKER_PLUGIN_ID: caller.extensionId ?? "pinory-browser" };
    }
    const callTimeout = options.maxTotalTimeout ?? options.timeout ?? (/^workflow_(replay|resume)$/.test(name) ? 3660000 : /probe|seed_search|_install$/.test(name) ? 600000 : 120000);
    const result = await withSecurityContext({ ...currentSecurityContext(), projectDir, sessionId: caller.sessionId ?? currentSecurityContext()?.sessionId }, () =>
      w.request("pinory/tool.call", { name, arguments: args, ...(sourceForWorker ? { workflowSource: sourceForWorker } : {}), _meta: { pinorySecretTaskId: caller.taskId, pinorySecretEnv: secretEnv } },
        { ...options, signal, maxTotalTimeout: Math.min(callTimeout, authorization.result.snapshot.effectiveConstraints.timeoutMs ?? callTimeout) }));
    if (name === "browser_environment" && result.structuredContent && !result.isError) {
      result.structuredContent.accountCapabilities = browserAccountCapabilities(projectDir, authorization.result.snapshot.effectiveConstraints);
      result.structuredContent.runtimeCapabilities = browserRuntimeCapabilities(projectDir, authorization.result.snapshot.effectiveConstraints);
    }
    return publicBrowserResult(result, typeof publicSession === "string" ? new Map([[String(args.session), publicSession]]) : new Map());
  } finally { workerLease?.release(); await installer?.stop(); receipts.delete(controller); if (secretRegistered) secretBroker().revokeRuntime(secretRuntime); active.delete(controller); if (!active.size) pluginCalls.delete(key); }
}
export function browserMcpConnection(projectDir: string, caller: BrowserCaller = {}): HostMcpConnection {
  return { backend: "pi", pid: undefined, connect: async () => {}, listTools: async () => browserTools() as any,
    callTool: async (params, options) => browserCall(projectDir, params.name, params.arguments, { ...caller, taskId: typeof params._meta?.pinorySecretTaskId === "string" ? params._meta.pinorySecretTaskId : caller.taskId }, options),
    close: async () => {} };
}
export async function browserPanelCall(projectDir: string, viewer: string, action: string, payload: Record<string, unknown> = {}, signal?: AbortSignal, caller: BrowserCaller = {}): Promise<any> {
  return await runProjectTask(projectDir, () => runBrowserPanelCall(projectDir, viewer, action, payload, signal, caller), signal);
}
async function runBrowserPanelCall(projectDir: string, viewer: string, action: string, payload: Record<string, unknown>, signal: AbortSignal | undefined, caller: BrowserCaller): Promise<any> {
  const w = worker(projectDir);
  // Passive polling never starts a Worker or repeats an approval.
  const passive = ["pointer", "wheel", "key", "navigate", "history", "new_tab", "close_tab", "bootstrap", "refresh", "renew_control", "close_panel", "release_control", "select_session", "switch_tab"].includes(action);
  if (!w.managed && passive) return { ok: true, session: null, runtime: null, display: null, starting: w.isStartingWithoutProcess(),
    lease: { active: false, heldByCurrentPanel: false }, runtimes: [], tabs: [], view: null, message: "任务使用浏览器后，画面会显示在这里" };
  if (!passive) {
    const metadata = w.managed ? await w.currentRequest("pinory/panel", { sessionId: viewer, action: "metadata" }, {}, false) : {};
    const authorization = await authorizeBrowser(projectDir, `display.${action}`, { ...payload, session: metadata.session, accountId: metadata.runtime?.accountId }, { ...caller, sessionId: viewer }, signal);
    const lease = await w.acquire(authorization, signal);
    try { return await w.request("pinory/panel", { sessionId: viewer, action, payload }, { signal, timeout: 15000 }); }
    finally { lease.release(); }
  }
  const touch = ["pointer", "wheel", "key", "navigate", "history", "new_tab", "close_tab", "select_session", "switch_tab"].includes(action);
  return w.currentRequest("pinory/panel", { sessionId: viewer, action, payload }, { signal, timeout: 15000 }, touch);
}
export const browserStreams = {
  open: (projectDir: string, id: string, session: string, viewer: string, cb: (data: Buffer | null) => void) => worker(projectDir).openStream(id, session, viewer, cb),
  input: (projectDir: string, id: string, data: Buffer) => worker(projectDir).sendStream(id, data),
  close: (projectDir: string, id: string) => worker(projectDir).closeStream(id)
};
export async function revokeBrowserPlugin(projectDir: string, pluginId: string, kind: "app" | "plugin" = "plugin"): Promise<void> {
  for (const controller of pluginCalls.get(`${pathKey(projectDir)}\0${kind}\0${pluginId}`) ?? []) controller.abort();
  for (const [controller, receipt] of receipts) if (pathKey(receipt.request.principal.projectPath ?? "") === pathKey(projectDir)
    && receipt.request.principal.chain.some(p => p.kind === kind && p.id === pluginId)) controller.abort();
  const runtime = getSecurityRuntime(projectDir);
  runtime.approvals.cancelWhere(r => r.principal.chain.some(p => p.kind === kind && p.id === pluginId));
  for (const grant of runtime.broker.listGrants()) if (grant.owner?.kind === kind && grant.owner.id === pluginId) runtime.broker.revokeGrant(grant.id, "扩展已停用或卸载");
  if (kind === "app" && pluginId === "pinory-browser") await stopBrowserServices(projectDir);
}
export async function stopBrowserServices(projectDir?: string, preservePendingStarts = false): Promise<void> {
  for (const [key, w] of workers) if (!projectDir || pathKey(projectDir) === key) {
    // A first start may itself be waiting for this boundary transition to
    // create its requested container. It has no old process or Profile lease
    // to release, so let that start continue in the new generation.
    if (preservePendingStarts && w.isStartingWithoutProcess()) continue;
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
