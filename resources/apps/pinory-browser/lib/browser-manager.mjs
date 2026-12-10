import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import { basename, join, posix, resolve } from "node:path";
import { assertNoChallenge, focusPage, taskAwarePause, waitForPageSettled } from "./behavior.mjs";
import { acquireDirectoryLock, adoptDirectoryLock, isProcessAlive, namespaceWasRemoved, executionNamespace } from "./file-lock.mjs";
import { CdpConnection, closePageTarget, connectPage, evaluate, listPageTargets, waitForCdp } from "./cdp.mjs";
import { BrowserCdpEndpoint } from "./browser-cdp-endpoint.mjs";
import { inspectObscura, obscuraLaunch } from "./obscura.mjs";
import { paths } from "./paths.mjs";
import { discoverManagedChromium, inspectManagedChromium } from "./managed-chromium.mjs";
import { fingerprintBuild, supportsFingerprintPlatform } from "./fingerprint-build.mjs";
import { assertAgentControl, clearControlHandoff, clearControlState, isAgentMutationMethod, noteAgentBrowserInput, readControlHandoff } from "./manual-control.mjs";
import { resolveAccountProxy } from "./proxy-gateway.mjs";
import { accountProfileDir, accountProfileLocksDir, assertSessionName, ensureDataDirs, findAccount, requireAccount, isInside, normalizeViewport, readJson, withDataLock, writeJson } from "./storage.mjs";
import { sleep } from "./timing.mjs";
import { startDisplay, stopDisplay, suspendSharedDisplay } from "./display-runtime.mjs";
import { spawnWithinRunner, terminateWithinRunner } from "./runner-boundary.mjs";
import { prepareProfileOwnership, recoverProfileSingletons } from "./profile-ownership.mjs";
import { inspectFingerprintInstallation, browserInstallationError } from "./browser-discovery.mjs";
import { fingerprintCanvasIssue, runtimeFailureContext } from "./runtime-diagnostics.mjs";
import { BrowserActivity } from "./browser-activity.mjs";
import { browserLaunchSettings, launchSettingsConflict, readLaunchSettings } from "./launch-settings.mjs";
import { resolveSystemChromium } from "../../../extension-runtime/runtime-environment.mjs";

const strictPrivatePermissionMask = 0o077;
const strictPrivateDirectoryMode = 0o700;
const warnedTempFallbacks = new Set();
const browserTempFs = { chmodSync, mkdirSync, rmSync, statSync };

export class BrowserManager {
  constructor() {
    ensureDataDirs();
    this.sessions = new Map();
    this.profiles = new Map();
    this.launchingSessions = new Map();
    pruneStaleRuntimes();
    this.restorePersistedRuntimes();
  }

  restorePersistedRuntimes() {
    const persisted = Object.values(readRuntimeRegistry().runtimes ?? {});
    const restored = new Map();
    for (const summary of persisted) {
      const browserPid = Number(summary.pid);
      const oldOwnerPid = Number(summary.ownerPid);
      if ((summary.ownerNamespace ?? summary.ownerHostname) !== executionNamespace()) continue;
      if (summary.mode === "attached" || summary.mode === "obscura" || summary.usesProxyGateway || summary.browserPidVerified !== true) continue;
      if (!isProcessAlive(browserPid) || isProcessAlive(oldOwnerPid)) continue;
      const profileRoot = summary.accountScope === "global" ? paths.globalProfilesDir : paths.profilesDir;
      if (!summary.profileDir || !isInside(profileRoot, summary.profileDir)) continue;
      const profileName = basename(summary.profileDir);
      try {
        let browser = restored.get(summary.profileDir);
        const profileLock = browser ? null : adoptDirectoryLock(join(accountProfileLocksDir(summary.accountScope), `${profileName}.lock`), {
          label: `browser Profile ${profileName}`,
          expectedBrowserPid: browserPid,
          expectedOwnerPid: oldOwnerPid,
          metadata: { session: summary.session, accountId: summary.accountId, profileDir: summary.profileDir, ownerNamespace: executionNamespace() }
        });
        const runtime = {
          ...summary,
          browserPid,
          pid: browserPid,
          child: null,
          profileLock,
          proxyGateway: null,
          policyAccount: summary.disposable ? { id: summary.accountId ?? summary.session, allowedDomains: summary.allowedDomains ?? [] } : null,
          refs: new Map(),
          events: [],
          eventSequence: 0,
          mouse: { x: 10, y: 10 },
          recording: null,
          trace: [],
          ownedTargets: new Set(summary.ownedTargets),
          downloadGuids: new Set(),
          recovered: true
        };
        if (!browser) {
          browser = { owner: runtime, members: new Set(), key: summary.profileDir, signature: summary.launchSignature, stopping: false, closed: false };
          restored.set(summary.profileDir, browser);
          browser.promise = Promise.resolve(browser);
          this.profiles.set(summary.profileDir, browser.promise);
        }
        runtime.browser = browser;
        browser.members.add(runtime);
        this.sessions.set(runtime.session, runtime);
        this.startHealthMonitor(runtime);
        persistRuntime(runtime);
      } catch {
        // Another live worker or a mismatched lock remains authoritative.
      }
    }
  }

  environment(sessionOwner) {
    const managedChromium = inspectManagedChromium();
    const managedChromiumPath = managedChromium.path;
    const systemChromePath = discoverSystemChrome();
    const chromePath = managedChromiumPath || systemChromePath;
    const fingerprintDiscovery = inspectFingerprintInstallation(paths.runtimeRoots);
    const fingerprintPath = fingerprintDiscovery.path;
    const fingerprintSupport = fingerprintBuild();
    const defaultAccount = findAccount("default");
    return {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      platformSupport: {
        officiallySupported: supportsFingerprintPlatform(),
        chrome: {
          available: Boolean(chromePath),
          supportLevel: process.platform === "win32" ? "supported" : "experimental"
        },
        fingerprint: {
          available: Boolean(fingerprintSupport && fingerprintPath),
          supportLevel: fingerprintSupport ? "supported" : "unsupported",
          reason: fingerprintSupport ? undefined : "The pinned fingerprint-chromium build supports Windows x64 and Linux x64 only."
        }
      },
      chrome: chromePath
        ? { available: true, path: chromePath, source: managedChromiumPath ? "runtime" : "system" }
        : { available: false },
      systemChrome: systemChromePath ? { available: true, path: systemChromePath } : { available: false },
      managedChromium,
      obscura: inspectObscura(paths.runtimeRoots),
      fingerprintChromium: fingerprintPath
        ? { ...fingerprintDiscovery, availableVersion: fingerprintSupport?.version }
        : { ...fingerprintDiscovery, expectedPath: join(paths.fingerprintDir, executableName()), version: null, availableVersion: fingerprintSupport?.version },
      proxySupport: {
        credentialFreeProtocols: ["http", "https", "socks4", "socks5"],
        authenticatedGatewayProtocols: ["http", "https"],
        secretSource: "uppercase environment variable referenced by proxyRef",
        failClosed: true,
        bindAddress: "127.0.0.1"
      },
      defaults: {
        backend: "fingerprint",
        accountId: "default",
        accountScope: defaultAccount?.accountScope ?? "project",
        interactionMode: "humanized",
        viewport: { width: 1920, height: 1080 },
        configured: defaultAccount?.mode === "fingerprint"
      },
      storage: {
        projectDataRoot: paths.dataRoot,
        globalDataRoot: paths.globalDataRoot,
        browserRuntimeRoot: paths.runtimeRoot
      },
      // A launch owns its Profile immediately, but is not observable until CDP
      // and the initial page are ready. Panel polling must not probe that gap.
      activeSessions: this.listSessions(sessionOwner),
      persistedRuntimes: Object.values(readRuntimeRegistry().runtimes ?? {}).filter(runtime => !sessionOwner || runtime.sessionOwner === sessionOwner)
    };
  }

  async launch(options) {
    const { session, accountId, accountScope, transientAccount, signal } = options;
    assertSessionName(session);
    throwIfAborted(signal);
    const account = transientAccount ?? options.resolvedAccount ?? (accountId ? requireAccount(accountId, accountScope) : null);
    if (account?.browserPath && !existsSync(account.browserPath)) throw new Error(`configured browserPath does not exist: ${account.browserPath}`);
    validateBrowserUrl(options.url ?? "about:blank", account);
    const key = account ? accountProfileDir(account) : join(paths.profilesDir, `session-${session}`);
    const starting = this.launchingSessions.get(session);
    if (starting) {
      await withAbort(starting.promise, signal);
      return this.reuseSession(this.get(session), options, account);
    }
    const existing = this.sessions.get(session);
    if (existing) return this.reuseSession(existing, options, account);

    const promise = this.launchFresh(options, account, key);
    const pendingSession = { promise };
    this.launchingSessions.set(session, pendingSession);
    try {
      return await promise;
    } finally { if (this.launchingSessions.get(session) === pendingSession) this.launchingSessions.delete(session); }
  }

  launchSettings(options, account, browser) {
    return browserLaunchSettings(account, options, readLaunchSettings(browser?.signature), () =>
      process.platform === "linux" && options.headed === true ? true : resolveHeaded(options.headed));
  }

  reuseSession(runtime, options, account) {
    this.activityTracker().observe(runtime.browser ?? runtime);
    if (runtime.stopping || runtime.browser?.stopping) throw new Error("browser Profile is closing; launch again after it has stopped");
    const requested = this.launchSettings(options, account, runtime.browser);
    if (runtime.browser?.signature !== JSON.stringify(requested)) throw launchSettingsConflict("BROWSER_SESSION_CONFIGURATION_MISMATCH",
      options.sessionName ?? runtime.session, readLaunchSettings(runtime.browser?.signature), requested);
    if (options.interactionMode !== undefined && options.interactionMode !== runtime.interactionMode) throw launchSettingsConflict("BROWSER_SESSION_CONFIGURATION_MISMATCH",
      options.sessionName ?? runtime.session, { interactionMode: runtime.interactionMode }, { interactionMode: options.interactionMode });
    return { ...runtimeSummary(runtime), reused: true };
  }

  async launchFresh(options, account, key) {
    const { session, signal } = options;
    let pending = this.profiles.get(key);
    if (!pending) {
      const settings = this.launchSettings(options, account);
      const signature = JSON.stringify(settings);
      pending = this.launchOwned({ ...options, headed: settings.headed, viewport: settings.viewport, resolvedAccount: account }).then(() => {
        const runtime = this.get(session);
        runtime.browser.key = key;
        runtime.browser.signature = signature;
        runtime.browser.promise = pending;
        persistRuntime(runtime);
        return runtime.browser;
      });
      this.profiles.set(key, pending);
      try { await pending; }
      catch (error) {
        const retained = this.sessions.get(session);
        if (error.sessionRetained && retained?.browser) {
          retained.browser.key = key;
          retained.browser.signature = signature;
          retained.browser.promise = Promise.resolve(retained.browser);
          this.profiles.set(key, retained.browser.promise);
          persistRuntime(retained);
        } else if (this.profiles.get(key) === pending) this.profiles.delete(key);
        throw error;
      }
      return runtimeSummary(this.get(session));
    }
    const browser = await withAbort(pending, signal);
    throwIfAborted(signal);
    if (browser.stopping || browser.closed) throw new Error("browser Profile is closing; wait for the previous sessions to finish");
    const requested = this.launchSettings(options, account, browser);
    if (browser.signature !== JSON.stringify(requested)) throw launchSettingsConflict("BROWSER_PROFILE_CONFIGURATION_MISMATCH",
      options.sessionName ?? session, readLaunchSettings(browser.signature), requested);
    return await this.joinBrowser(browser, options, account);
  }

  async joinBrowser(browser, { session, sessionName, sessionOwner, url = "about:blank", interactionMode, signal }, account) {
    const owner = browser.owner;
    const runtime = {
      session, sessionName, sessionOwner, accountId: owner.accountId, accountScope: owner.accountScope,
      mode: owner.mode, displayBackend: owner.displayBackend,
      browserVersion: owner.browserVersion, knownIssue: owner.knownIssue,
      interactionMode: interactionMode ?? account?.interactionMode ?? "humanized",
      viewport: owner.viewport, cdpUrl: owner.cdpUrl, endpoint: owner.endpoint, executable: owner.executable,
      profileDir: owner.profileDir, pid: owner.pid, browserPid: owner.browserPid,
      usesProxyGateway: owner.usesProxyGateway, browser,
      refs: new Map(), events: [], eventSequence: 0, mouse: { x: 10, y: 10 },
      recording: null, trace: [], ownedTargets: new Set(), downloadGuids: new Set(),
      starting: true, startedAt: new Date().toISOString()
    };
    browser.members.add(runtime);
    suspendSharedDisplay(owner.session);
    this.sessions.set(session, runtime);
    try {
      const opening = this.createTarget(runtime, "about:blank");
      browser.pendingPages ??= new Set(); browser.pendingPages.add(opening);
      let targetId;
      try { targetId = await opening; } finally { browser.pendingPages.delete(opening); }
      this.claimTarget(runtime, targetId);
      throwIfAborted(signal);
      await withAbort(this.ensurePage(session, targetId), signal);
      if (url !== "about:blank") await withAbort(runtime.connection.send("Page.navigate", { url }), signal);
      await withAbort(waitUntilReady(runtime.connection, 20000), signal);
      const [actualUrl, title, viewport] = await withAbort(Promise.all([
        evaluate(runtime.connection, "location.href"), evaluate(runtime.connection, "document.title"),
        evaluate(runtime.connection, "({ width: innerWidth, height: innerHeight })")
      ]), signal);
      runtime.target = { ...runtime.target, url: actualUrl, title };
      runtime.actualViewport = viewport;
      runtime.starting = false;
      this.startHealthMonitor(runtime);
      persistRuntime(runtime);
      return runtimeSummary(runtime);
    } catch (error) {
      if (this.retainCrashedStartup(runtime, error, signal)) throw error;
      if (this.sessions.has(session)) await this.stop(session, { force: true });
      throw error;
    }
  }

  claimTarget(runtime, targetId) {
    if (!this.targetAvailable(runtime, targetId)) throw new Error("page belongs to another browser session");
    runtime.ownedTargets ??= new Set();
    runtime.ownedTargets.add(targetId);
  }

  targetAvailable(runtime, targetId) {
    return ![...this.sessions.values()].some(other => other !== runtime && other.ownedTargets?.has(targetId) &&
      (other.cdpUrl === runtime.cdpUrl || localCdpPort(other.cdpUrl) === localCdpPort(runtime.cdpUrl)));
  }

  async pageTargets(runtime) {
    try {
      const targets = await (runtime.endpoint?.pages() ?? listPageTargets(runtime.cdpUrl));
      if (runtime.browser) runtime.browser.connectionFailed = false;
      return targets.filter(target => runtime.ownedTargets?.has(target.id));
    } catch (error) {
      if (error?.code === "CDP_HTTP_REQUEST_FAILED" && runtime.browser) runtime.browser.connectionFailed = true;
      error.browserRuntime = runtimeFailureContext(runtime);
      throw error;
    }
  }

  retainCrashedStartup(runtime, error, signal) {
    if (error?.code !== "BROWSER_PAGE_CRASHED" || signal?.aborted || runtime?.disposable ||
      !runtime?.connection || runtime.cleaned || !isProcessAlive(runtime.pid)) return false;
    runtime.starting = false;
    runtime.pageCrashed = true;
    this.startHealthMonitor(runtime);
    persistRuntime(runtime);
    error.sessionRetained = true;
    error.browserRuntime = runtimeFailureContext(runtime);
    return true;
  }

  async launchOwned({ session, sessionName, sessionOwner, accountId, accountScope, mode, url = "about:blank", headed, interactionMode, viewport, signal, transientAccount, resolvedAccount, disposable = false, isolatedProxy }) {
    assertSessionName(session);
    throwIfAborted(signal);
    if (this.sessions.has(session)) throw sessionExists(sessionName ?? session);
    const account = transientAccount ?? resolvedAccount ?? (accountId ? requireAccount(accountId, accountScope) : null);
    const selectedMode = mode ?? account?.mode ?? "chrome";
    if (selectedMode === "fingerprint" && !fingerprintBuild()) {
      throw new Error(`fingerprint-chromium is unavailable for ${process.platform} ${process.arch}; use mode=chrome or install a supported Windows x64/Linux x64 build`);
    }
    const needsDesktop = process.platform === "linux" && headed === true;
    const resolvedHeaded = needsDesktop ? true : resolveHeaded(headed);
    const selectedInteractionMode = interactionMode ?? account?.interactionMode ?? "humanized";
    const selectedViewport = normalizeViewport(viewport ?? account?.viewport);
    validateBrowserUrl(url, account);
    const configuredBrowserPath = account?.browserPath;
    const executable = configuredBrowserPath || (selectedMode === "obscura" ? inspectObscura(paths.runtimeRoots).path : selectedMode === "fingerprint" ? discoverFingerprint() : discoverChrome());
    if (!executable || !existsSync(executable)) {
      if (configuredBrowserPath) throw new Error(`configured browserPath does not exist: ${configuredBrowserPath}`);
      if (selectedMode === "obscura") throw Object.assign(new Error("Obscura is not installed in this runtime; specify its executable in browser settings."), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
      if (selectedMode === "fingerprint") throw browserInstallationError(inspectFingerprintInstallation(paths.runtimeRoots));
      throw Object.assign(new Error("当前执行环境未发现 Chrome/Chromium。先检查 browser_environment 的运行平台、runtime 路径与挂载，或指定已安装程序的 browserPath；确认确实缺少后，由有本机模式和 runtime 写入权限的用户运行 browser_install。"), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
    }
    const profileDir = account ? accountProfileDir(account) : join(paths.profilesDir, `session-${session}`);
    const profileName = account?.profileName ?? `session-${session}`;
    const profileLockPath = join(accountProfileLocksDir(account?.accountScope), `${profileName}.lock`);
    const previousOwner = await prepareProfileOwnership(profileLockPath);
    let profileLock;
    try {
      profileLock = acquireDirectoryLock(profileLockPath, {
        label: `browser Profile ${profileName}`,
        timeoutMs: 0,
        metadata: { session, accountId: account?.id, profileDir, ownerNamespace: executionNamespace() }
      });
    } catch (error) {
      if (error.code !== "RESOURCE_LOCKED") throw error;
      throw Object.assign(new Error(`browser Profile ${profileName} is locked; 该账号正在由另一执行实例使用，或其归属尚无法确认`), {
        code: "BROWSER_PROFILE_BUSY", accountId: account?.id, accountScope: account?.accountScope
      });
    }
    // Drop only records whose execution namespace Core has positively proved
    // absent. Other live Workers' persisted sessions remain authoritative.
    let child;
    let runtime;
    let proxyGateway;
    let desktop;
    try {
      pruneStaleRuntimes();
      const proxy = isolatedProxy ? { proxyServer: isolatedProxy } : await resolveAccountProxy(account);
      proxyGateway = proxy.gateway;
      mkdirSync(profileDir, { recursive: true });
      if (process.platform === "linux") await recoverProfileSingletons(profileDir, { previousOwner });
      const port = await allocatePort();
      const cdpUrl = `http://127.0.0.1:${port}`;
      if (needsDesktop) desktop = await startDisplay(session, selectedViewport);
      const browserEnv = { ...buildBrowserEnv(account, resolveBrowserTempDir()), ...(desktop?.env ?? {}) };
      const launch = { account, selectedMode, executable, profileDir, port, headed: resolvedHeaded, proxyServer: proxy.proxyServer, viewport: selectedViewport, env: browserEnv, signal };
      const { args, env } = selectedMode === "obscura" ? await obscuraLaunch(launch) : { args: buildLaunchArgs(launch), env: browserEnv };
      if (isolatedProxy && selectedMode !== "obscura") args.unshift("--proxy-bypass-list=<-loopback>");
      child = spawnWithinRunner(executable, args, {
        detached: process.platform !== "win32",
        stdio: ["ignore", "ignore", "pipe"],
        env,
        windowsHide: resolvedHeaded === false
      });
      let startupStderr = "";
      child.stderr?.on("data", (chunk) => {
        startupStderr = `${startupStderr}${String(chunk)}`.slice(-8192);
      });
      profileLock.update({ browserPid: child.pid });
      runtime = {
        session, sessionName, sessionOwner,
        accountId: transientAccount ? undefined : account?.id,
        accountScope: transientAccount ? undefined : account?.accountScope,
        mode: selectedMode,
        displayBackend: desktop ? "rfb" : "cdp",
        disposable,
        allowedDomains: disposable ? account?.allowedDomains ?? [] : undefined,
        usesProxyGateway: Boolean(proxyGateway),
        policyAccount: transientAccount ?? null,
        interactionMode: selectedInteractionMode,
        viewport: selectedViewport,
        cdpUrl,
        executable,
        profileDir,
        pid: child.pid,
        child,
        profileLock,
        proxyGateway,
        refs: new Map(),
        events: [],
        eventSequence: 0,
        mouse: { x: 10, y: 10 },
        recording: null,
        trace: [],
        ownedTargets: new Set(),
        downloadGuids: new Set(),
        starting: true,
        startedAt: new Date().toISOString()
      };
      runtime.browser = { owner: runtime, members: new Set([runtime]), stopping: false, closed: false };
      child.once("exit", (code, signal) => void this.handleChildExit(runtime, code, signal));
      this.sessions.set(session, runtime);
      const version = await withAbort(waitForCdpOrExit(cdpUrl, child, 25000, () => startupStderr), signal);
      if (selectedMode === "obscura") {
        const socket = new URL(version.webSocketDebuggerUrl);
        const wsUrl = normalizeCdpUrl(socket.href);
        if (!wsUrl.startsWith("ws:") || localCdpPort(wsUrl) !== String(port)) throw new Error("Invalid managed browser CDP endpoint");
        runtime.endpoint = new BrowserCdpEndpoint(wsUrl);
      }
      runtime.browserVersion = /\b\d+\.\d+\.\d+(?:\.\d+)?\b/.exec(version.Browser ?? "")?.[0];
      runtime.knownIssue = fingerprintCanvasIssue({ mode: selectedMode, version: runtime.browserVersion, disableSpoofing: account?.disableSpoofing });
      const browserPid = runtime.endpoint ? child.pid : await browserProcessId(cdpUrl).catch(() => null);
      if (Number.isInteger(browserPid)) {
        runtime.browserPid = browserPid;
        runtime.pid = browserPid;
        profileLock.update({ browserPid });
      }
      const startupTargets = await withAbort(runtime.endpoint?.pages() ?? listPageTargets(cdpUrl), signal);
      const startupBlank = startupTargets.find((target) => target.url === "about:blank");
      const targetId = startupBlank?.id ?? await withAbort(this.createTarget(runtime, "about:blank"), signal);
      this.claimTarget(runtime, targetId);
      await withAbort(this.ensurePage(session, targetId), signal);
      if (url !== "about:blank") await withAbort(runtime.connection.send("Page.navigate", { url }), signal);
      await withAbort(waitUntilReady(runtime.connection, 20000), signal);
      const [actualUrl, actualTitle] = await withAbort(Promise.all([
        evaluate(runtime.connection, "location.href"),
        evaluate(runtime.connection, "document.title")
      ]), signal);
      runtime.target = { ...runtime.target, url: actualUrl, title: actualTitle };
      runtime.actualViewport = await withAbort(evaluate(runtime.connection, "({ width: innerWidth, height: innerHeight })"), signal);
      runtime.starting = false;
      this.startHealthMonitor(runtime);
      persistRuntime(runtime);
      return runtimeSummary(runtime);
    } catch (error) {
      if (this.retainCrashedStartup(runtime, error, signal)) throw error;
      if (runtime) error.browserRuntime ??= runtimeFailureContext(runtime);
      if (runtime) {
        runtime.stopping = true;
        runtime.connection?.close();
        if (selectedMode !== "obscura") {
          await closeBrowser(runtime.cdpUrl);
          await waitForBrowserClosed(runtime.cdpUrl, 3000);
        }
        if (child && child.exitCode === null) await terminateWithinRunner(child);
        await this.cleanupRuntime(runtime);
      } else {
        proxyGateway?.close();
        profileLock.release();
      }
      try { child?.kill(); } catch { /* Best effort. */ }
      await stopDisplay(session);
      throw error;
    }
  }

  async connect({ session, sessionName, sessionOwner, cdpUrl, accountId, accountScope, interactionMode = "humanized" }) {
    assertSessionName(session);
    if (this.sessions.has(session)) throw sessionExists(sessionName ?? session);
    const normalized = normalizeCdpUrl(cdpUrl);
    const endpoint = normalized.startsWith("ws:") ? (
      [...this.sessions.values()].find(other => other.cdpUrl === normalized && !other.stopping && !other.cleaned)?.endpoint ??
      new BrowserCdpEndpoint(normalized)
    ) : undefined;
    if (!endpoint) await waitForCdp(normalized, 10000);
    const runtime = {
      session, sessionName, sessionOwner,
      accountId,
      accountScope: accountId ? accountScope : undefined,
      mode: "attached",
      interactionMode: interactionMode === "direct" ? "direct" : "humanized",
      cdpUrl: normalized,
      endpoint,
      refs: new Map(),
      events: [],
      eventSequence: 0,
      mouse: { x: 10, y: 10 },
      recording: null,
      trace: [],
      ownedTargets: new Set(),
      downloadGuids: new Set(),
      startedAt: new Date().toISOString()
    };
    this.sessions.set(session, runtime);
    try {
      if (endpoint) runtime.endpointUnsubscribe = endpoint.wire.onClose(() => { void this.cleanupRuntime(runtime); });
      const targets = await (endpoint?.pages() ?? listPageTargets(normalized));
      const available = targets.find(target => this.targetAvailable(runtime, target.id));
      const targetId = available?.id ?? await this.createTarget(runtime, "about:blank");
      this.claimTarget(runtime, targetId);
      await this.ensurePage(session, targetId);
      persistRuntime(runtime);
      return runtimeSummary(runtime);
    } catch (error) {
      await this.cleanupRuntime(runtime);
      throw error;
    }
  }

  get(session) {
    assertSessionName(session);
    const runtime = this.sessions.get(session);
    if (!runtime) throw new Error(`unknown session: ${session}`);
    this.activityTracker().observe(runtime.browser ?? runtime);
    return runtime;
  }

  listSessions(sessionOwner) {
    return [...this.sessions.values()].filter(runtime => !runtime.starting && (!sessionOwner || runtime.sessionOwner === sessionOwner))
      .map(runtime => ({ ...runtimeSummary(runtime), activity: this.activity?.snapshot(runtime.browser ?? runtime) }));
  }

  sessionSummary(session) { return runtimeSummary(this.get(session)); }

  createTarget(runtime, url) {
    return runtime.endpoint?.create(url) ?? createPageTarget(runtime.cdpUrl, url);
  }

  connectTarget(runtime, targetId, hooks) {
    return runtime.endpoint?.page(targetId, hooks) ?? connectPage(runtime.cdpUrl, targetId, hooks);
  }

  closeTarget(runtime, targetId, hooks) {
    return runtime.endpoint?.closePage(targetId, hooks) ?? closePageTarget(runtime.cdpUrl, targetId, hooks);
  }

  activityTracker() {
    return this.activity ??= new BrowserActivity(async browser => {
      const members = browser.members ? [...browser.members] : [browser];
      this.idleClosures = (this.idleClosures ?? 0) + 1;
      try {
        for (const runtime of members) {
          if (this.sessions.get(runtime.session) === runtime && !runtime.cleaned && !runtime.stopping) await this.stop(runtime.session, { force: true });
        }
      } finally { this.idleClosures--; }
    }, { onError: error => { this.idleError = { at: new Date().toISOString(), message: String(error) }; } });
  }

  withActivity(operation, { session, touch = true } = {}) {
    return this.activityTracker().run(() => {
      if (session && this.sessions.has(session)) this.get(session);
      return operation();
    }, { touch });
  }

  noteHumanActivity(session) {
    const runtime = this.sessions.get(session);
    if (runtime && !runtime.cleaned && !runtime.stopping) this.activityTracker().touch(runtime.browser ?? runtime);
  }

  async ensurePage(session, targetId, { skipHandoff = false } = {}) {
    if (!skipHandoff && !targetId) {
      const synchronized = await this.syncManualHandoff(session);
      if (synchronized) return synchronized;
    }
    const runtime = this.get(session);
    if (runtime.connection && (!targetId || runtime.target?.id === targetId)) {
      if (runtime.needsPageInitialization && !runtime.connection.isCrashed?.()) {
        await runtime.connection.send("Runtime.enable");
        await runtime.connection.send("Page.enable");
        await this.configureRuntimeConnection(runtime, runtime.connection);
      }
      return runtime;
    }
    if (!targetId) targetId = (await this.pageTargets(runtime))[0]?.id;
    if (!targetId || !runtime.ownedTargets?.has(targetId)) throw new Error("page does not belong to this browser session");
    const previousConnection = runtime.connection;
    const previousTarget = runtime.target;
    const previousUnsubscribe = runtime.connectionUnsubscribe;
    const previousPageState = { pageCrashed: runtime.pageCrashed, needsPageInitialization: runtime.needsPageInitialization,
      frameSessions: runtime.frameSessions, activeFrameTargetId: runtime.activeFrameTargetId, activeFrameLocator: runtime.activeFrameLocator };
    const page = await this.connectTarget(runtime, targetId, {
      beforeSend: ({ method }) => {
        const epoch = assertAgentControl(runtime.session);
        if (isAgentMutationMethod(method)) noteAgentBrowserInput(runtime.session);
        return epoch;
      },
      afterSend: ({ receipt, method }) => {
        try { assertAgentControl(runtime.session, receipt); }
        catch (error) { error.operationMayHaveCompleted = isAgentMutationMethod(method) || method === "Runtime.evaluate"; throw error; }
      }
    });
    runtime.connection = page.connection;
    if (runtime.browser) runtime.browser.connectionFailed = false;
    runtime.connectionUnsubscribe = runtime.endpoint ? undefined : page.connection.onClose(() => void this.handleConnectionClose(runtime, page.connection));
    runtime.target = page.target;
    runtime.refs = new Map();
    runtime.activeFrameTargetId = null;
    runtime.activeFrameLocator = null;
    runtime.frameSessions = new Map();
    try {
      await this.configureRuntimeConnection(runtime, page.connection);
    } catch (error) {
      runtime.connectionUnsubscribe?.();
      page.connection.close();
      for (const unsubscribe of runtime.eventUnsubscribers ?? []) unsubscribe();
      runtime.eventUnsubscribers = [];
      runtime.connection = previousConnection;
      runtime.connectionUnsubscribe = previousUnsubscribe;
      runtime.target = previousTarget;
      Object.assign(runtime, previousPageState);
      if (previousConnection) {
        try { await this.configureRuntimeConnection(runtime, previousConnection); }
        catch { runtime.needsPageInitialization = true; }
      }
      throw error;
    }
    previousUnsubscribe?.();
    previousConnection?.close();
    return runtime;
  }

  async syncManualHandoff(session) {
    const handoff = readControlHandoff(session);
    if (!handoff) return null;
    const current = this.get(session);
    const targets = await this.pageTargets(current);
    const selected = targets.find((target) => target.id === handoff.targetId);
    if (!selected) {
      clearControlHandoff(session);
      return null;
    }
      validateBrowserUrl(selected.url, current.policyAccount ?? (current.accountId ? findAccount(current.accountId, current.accountScope) : null));
    const runtime = await this.ensurePage(session, selected.id, { skipHandoff: true });
    clearControlHandoff(session);
    return runtime;
  }

  async configureRuntimeConnection(runtime, connection) {
    for (const unsubscribe of runtime.eventUnsubscribers ?? []) unsubscribe();
    runtime.eventUnsubscribers = [];
    const on = (method, handler) => runtime.eventUnsubscribers.push(connection.on(method, handler));
    on("Inspector.targetCrashed", (_params, sessionId) => {
      const frame = sessionId ? [...runtime.frameSessions.values()].find(item => item.sessionId === sessionId) : null;
      if (sessionId && !frame) return;
      if (!sessionId) runtime.pageCrashed = true;
      if (!sessionId || runtime.activeFrameTargetId === frame?.targetId) runtime.refs = new Map();
      this.pushEvent(runtime, sessionId ? "frame_crashed" : "page_crashed", { targetId: frame?.targetId ?? runtime.target?.id });
      persistRuntime(runtime);
    });
    on("Inspector.targetReloadedAfterCrash", (_params, sessionId) => {
      if (sessionId) return;
      runtime.pageCrashed = false;
      runtime.refs = new Map();
      this.pushEvent(runtime, "page_recovered", { targetId: runtime.target?.id });
      persistRuntime(runtime);
    });
    on("Page.frameNavigated", (params, sessionId) => {
      if (sessionId || params.frame?.parentId) return;
      const wasCrashed = runtime.pageCrashed;
      runtime.pageCrashed = false;
      runtime.refs = new Map();
      runtime.mainFrameId = params.frame?.id;
      if (wasCrashed) {
        this.pushEvent(runtime, "page_recovered", { targetId: runtime.target?.id });
        persistRuntime(runtime);
      }
    });
    on("Page.javascriptDialogOpening", (params, sessionId) => {
      runtime.dialog = {
        type: params.type,
        message: params.message,
        defaultPrompt: params.defaultPrompt,
        url: params.url,
        sessionId
      };
      this.pushEvent(runtime, "dialog_opened", runtime.dialog);
    });
    on("Page.javascriptDialogClosed", (params) => {
      this.pushEvent(runtime, "dialog_closed", { result: params.result });
      runtime.dialog = null;
    });
    const downloadStarted = (params) => {
      if (params.frameId !== runtime.mainFrameId && !runtime.frameTreeFrames?.has(params.frameId) && !runtime.frameSessions?.has(params.frameId)) return;
      runtime.downloadGuids ??= new Set(); runtime.downloadGuids.add(params.guid);
      runtime.downloadLeases ??= new Map();
      if (!runtime.downloadLeases.has(params.guid)) runtime.downloadLeases.set(params.guid, this.activityTracker().retain(runtime.browser ?? runtime));
      this.pushEvent(runtime, "download_started", {
      guid: params.guid,
      url: safeEventUrl(params.url),
      suggestedFilename: params.suggestedFilename ? basename(params.suggestedFilename) : undefined
      });
    };
    const downloadProgress = (params) => {
      if (!runtime.downloadGuids?.has(params.guid)) return;
      this.pushEvent(runtime, "download_progress", {
      guid: params.guid,
      state: params.state,
      receivedBytes: params.receivedBytes,
      totalBytes: params.totalBytes
      });
      if (["completed", "canceled"].includes(params.state)) {
        runtime.downloadLeases?.get(params.guid)?.(); runtime.downloadLeases?.delete(params.guid);
        runtime.downloadGuids.delete(params.guid);
      }
    };
    on("Browser.downloadWillBegin", downloadStarted);
    on("Browser.downloadProgress", downloadProgress);
    on("Page.downloadWillBegin", downloadStarted);
    on("Page.downloadProgress", downloadProgress);
    on("Target.targetCreated", (params) => {
      if (params.targetInfo?.type !== "page") return;
      if (runtime.ownedTargets?.has(params.targetInfo.openerId)) this.claimTarget(runtime, params.targetInfo.targetId);
      if (!runtime.ownedTargets?.has(params.targetInfo.targetId)) return;
      this.pushEvent(runtime, "target_created", { targetId: params.targetInfo.targetId, url: safeEventUrl(params.targetInfo.url), title: params.targetInfo.title || "" });
    });
    on("Target.targetDestroyed", (params) => {
      if (!runtime.ownedTargets?.has(params.targetId)) return;
      runtime.ownedTargets.delete(params.targetId);
      this.pushEvent(runtime, "target_destroyed", { targetId: params.targetId });
    });
    on("Target.attachedToTarget", (params, parentSessionId) => {
      if (params.targetInfo?.type !== "iframe") return;
      const frame = {
        targetId: params.targetInfo.targetId,
        sessionId: params.sessionId,
        parentSessionId: parentSessionId ?? null,
        title: params.targetInfo.title,
        url: params.targetInfo.url,
        attachedAt: new Date().toISOString()
      };
      runtime.frameSessions.set(frame.targetId, frame);
      this.pushEvent(runtime, "frame_attached", { targetId: frame.targetId, url: safeEventUrl(frame.url) });
      void this.initializeFrameSession(runtime, frame).catch((error) => {
        runtime.frameSessions.delete(frame.targetId);
        this.pushEvent(runtime, "frame_attach_failed", { targetId: frame.targetId, error: String(error?.message ?? error).slice(0, 300) });
      });
    });
    on("Target.detachedFromTarget", (params) => {
      const frame = [...runtime.frameSessions.values()].find((item) => item.sessionId === params.sessionId);
      if (!frame) return;
      runtime.frameSessions.delete(frame.targetId);
      if (runtime.activeFrameTargetId === frame.targetId) {
        runtime.activeFrameTargetId = null;
        runtime.activeFrameKind = null;
        runtime.activeFrameLocator = null;
        runtime.refs = new Map();
      }
      this.pushEvent(runtime, "frame_detached", { targetId: frame.targetId });
    });
    on("Page.frameDetached", (params) => {
      runtime.frameTreeFrames?.delete(params.frameId);
      if (runtime.activeFrameTargetId !== params.frameId) return;
      runtime.activeFrameTargetId = null;
      runtime.activeFrameKind = null;
      runtime.activeFrameLocator = null;
      runtime.refs = new Map();
      this.pushEvent(runtime, "frame_detached", { targetId: params.frameId });
    });
    await connection.send("Target.setDiscoverTargets", { discover: true });
    await connection.send("Target.setAutoAttach", frameAutoAttachParams());
    runtime.pageCrashed = Boolean(connection.isCrashed?.());
    if (runtime.pageCrashed) {
      runtime.needsPageInitialization = true;
      runtime.refs = new Map();
      this.pushEvent(runtime, "page_crashed", { targetId: runtime.target?.id });
      persistRuntime(runtime);
      return;
    }
    const { frameTree } = await connection.send("Page.getFrameTree");
    runtime.mainFrameId = frameTree?.frame?.id;
    if (runtime.browser && runtime.endpoint) {
      await connection.send("Emulation.setDeviceMetricsOverride", { ...runtime.viewport, deviceScaleFactor: 1, mobile: false });
    }
    if (runtime.mode !== "attached" && !runtime.endpoint) {
      await connection.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      runtime.downloadDir ??= join(paths.downloadsDir, runtime.browser?.owner.session ?? runtime.session);
      mkdirSync(runtime.downloadDir, { recursive: true });
      await connection.send("Browser.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: runtime.downloadDir,
        eventsEnabled: true
      }).catch(async () => {
        await connection.send("Page.setDownloadBehavior", {
          behavior: "allow",
          downloadPath: runtime.downloadDir
        });
      });
    }
    runtime.needsPageInitialization = false;
  }

  async initializeFrameSession(runtime, frame) {
    const connection = runtime.connection;
    await connection.sendTo(frame.sessionId, "Inspector.enable");
    await connection.sendTo(frame.sessionId, "Runtime.enable");
    await connection.sendTo(frame.sessionId, "Page.enable").catch(() => {});
    await connection.sendTo(frame.sessionId, "Target.setAutoAttach", frameAutoAttachParams());
    frame.ready = true;
  }

  pushEvent(runtime, type, data = {}) {
    runtime.events ??= [];
    runtime.eventSequence = Number(runtime.eventSequence ?? 0) + 1;
    runtime.events.push({ id: runtime.eventSequence, at: new Date().toISOString(), ...data, type });
    if (runtime.events.length > 200) runtime.events.splice(0, runtime.events.length - 200);
  }

  events(session, drain = true) {
    const runtime = this.get(session);
    const events = [...(runtime.events ?? [])];
    if (drain) runtime.events.length = 0;
    return { session, events, drained: Boolean(drain) };
  }

  dialogState(session) {
    const runtime = this.get(session);
    return { session, open: Boolean(runtime.dialog), dialog: runtime.dialog ?? null };
  }

  async handleDialog(session, { accept, promptText }) {
    const runtime = this.get(session);
    if (!runtime.dialog) throw new Error("no browser dialog is open");
    const type = runtime.dialog.type;
    const sessionId = runtime.dialog.sessionId;
    await runtime.connection.sendTo(sessionId, "Page.handleJavaScriptDialog", {
      accept: Boolean(accept),
      ...(promptText !== undefined ? { promptText: String(promptText) } : {})
    });
    return { handled: true, accepted: Boolean(accept), type };
  }

  async tabs(session) {
    const runtime = this.get(session);
    const targets = await this.pageTargets(runtime);
    return targets.map((target) => ({ id: target.id, title: target.title, url: target.url, active: runtime.target?.id === target.id }));
  }

  async frames(session) {
    const runtime = await this.ensurePage(session);
    const [treeResponse, targetResponse] = await Promise.all([
      runtime.connection.send("Page.getFrameTree"),
      runtime.connection.send("Target.getTargets")
    ]);
    const iframeTargets = (targetResponse.targetInfos ?? []).filter((target) => target.type === "iframe" && runtime.frameSessions.has(target.targetId));
    const targetById = new Map(iframeTargets.map((target) => [target.targetId, target]));
    const treeFrames = flattenFrameTree(treeResponse.frameTree).slice(1);
    const targetOnlyFrames = iframeTargets
      .filter((target) => !treeFrames.some((frame) => frame.id === target.targetId || (target.url && frame.url === target.url)))
      .map((target) => ({ id: target.targetId, url: target.url, name: target.title, parentId: null, targetOnly: true }));
    const frames = [...treeFrames, ...targetOnlyFrames];
    runtime.frameTreeFrames = new Map(frames.map((frame) => [frame.id, frame]));
    runtime.frameSessionByFrameId = new Map();
    const listedFrameIds = new Set(frames.map((frame) => frame.id));
    return frames.map((frame) => {
      const target = targetById.get(frame.id) ?? iframeTargets.find((item) => item.url && item.url === frame.url);
      const attached = runtime.frameSessions.get(frame.id) ?? (target ? runtime.frameSessions.get(target.targetId) : undefined);
      if (attached) runtime.frameSessionByFrameId.set(frame.id, attached);
      if (attached) {
        attached.url = target?.url || frame.url || attached.url;
        attached.title = target?.title || frame.name || attached.title;
      }
      return {
        id: frame.id,
        url: safeEventUrl(target?.url || frame.url),
        title: target?.title || frame.name || "",
        kind: attached?.ready ? "oopif" : "same-process",
        attached: attached?.ready ?? true,
        active: runtime.activeFrameTargetId === frame.id,
        parentId: listedFrameIds.has(frame.parentId) ? frame.parentId : null
      };
    });
  }

  async switchFrame(session, targetId) {
    const runtime = await this.ensurePage(session);
    if (!targetId) {
      runtime.activeFrameTargetId = null;
      runtime.activeFrameKind = null;
      runtime.activeFrameLocator = null;
      runtime.refs = new Map();
      return { session, context: "main", targetId: runtime.target.id, url: safeEventUrl(runtime.target.url) };
    }
    const listed = await this.frames(session);
    const selected = listed.find((frame) => frame.id === targetId);
    if (!selected?.attached) throw new Error("iframe is not attached or ready; call browser_frames again");
    const internal = runtime.frameTreeFrames.get(targetId);
      validateBrowserUrl(internal?.url, runtime.policyAccount ?? (runtime.accountId ? findAccount(runtime.accountId, runtime.accountScope) : null));
    runtime.activeFrameTargetId = targetId;
    runtime.activeFrameKind = selected.kind;
    runtime.activeFrameLocator = buildFrameLocator(listed, selected);
    runtime.refs = new Map();
    return { session, context: selected.kind, targetId, url: selected.url, title: selected.title };
  }

  async switchFrameLocator(session, locator) {
    if (!locator) return await this.switchFrame(session);
    const listed = await this.frames(session);
    const selected = resolveFrameLocator(listed, locator);
    if (!selected) throw new Error("recorded iframe could not be resolved in the current page");
    return await this.switchFrame(session, selected.id);
  }

  async ensureInteraction(session) {
    const runtime = await this.ensurePage(session);
    if (!runtime.activeFrameTargetId) return runtime;
    let connection;
    const frame = runtime.frameSessionByFrameId?.get(runtime.activeFrameTargetId) ?? runtime.frameSessions.get(runtime.activeFrameTargetId);
    if (frame?.ready) {
      connection = runtime.connection.session(frame.sessionId);
    } else {
      const listed = await this.frames(session);
      const selected = listed.find((item) => item.id === runtime.activeFrameTargetId && item.kind === "same-process");
      if (!selected) {
        runtime.activeFrameTargetId = null;
        runtime.activeFrameKind = null;
        runtime.activeFrameLocator = null;
        runtime.refs = new Map();
        throw new Error("active iframe detached; call browser_frames and select a frame again");
      }
      connection = await createFrameContextConnection(runtime.connection, runtime.activeFrameTargetId);
    }
    return new Proxy(runtime, {
      get(target, property) { return property === "connection" ? connection : Reflect.get(target, property); },
      set(target, property, value) { return Reflect.set(target, property, value); }
    });
  }

  async switchTab(session, targetId) {
    await this.syncManualHandoff(session);
    noteAgentBrowserInput(session);
    const current = this.get(session);
    const targets = await this.pageTargets(current);
    const selected = targets.find((target) => target.id === targetId);
    if (!selected) throw new Error("page target is no longer available");
      validateBrowserUrl(selected.url, current.policyAccount ?? (current.accountId ? findAccount(current.accountId, current.accountScope) : null));
    const runtime = await this.ensurePage(session, targetId);
    await focusPage(runtime.connection);
    const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 3500, quietMs: 300 });
    await assertNoChallenge(runtime.connection);
    const pauseMs = runtime.interactionMode === "direct" ? 0 : await taskAwarePause(runtime.connection, "navigation");
    return { id: runtime.target.id, title: runtime.target.title, url: runtime.target.url, interactionMode: runtime.interactionMode, settled, pauseMs };
  }

  async closePage(session, { returnTargetId, returnUrlContains, timeoutMs = 10000, postCloseWaitMs = 300 } = {}) {
    await this.syncManualHandoff(session);
    noteAgentBrowserInput(session);
    const runtime = await this.ensurePage(session);
    const closingTargetId = runtime.target?.id;
    if (!closingTargetId) throw new Error("active page target is unavailable");
    const before = await this.pageTargets(runtime);
    if (before.length < 2) throw new Error("refusing to close the only page target");
    await this.closeTarget(runtime, closingTargetId, {
      beforeSend: runtime.connection.beforeSend,
      afterSend: runtime.connection.afterSend
    });
    const deadline = Date.now() + Math.max(100, Math.min(120000, Number(timeoutMs) || 10000));
    let remaining = [];
    while (Date.now() < deadline) {
      remaining = await this.pageTargets(runtime);
      if (!remaining.some((target) => target.id === closingTargetId)) break;
      await sleep(100);
    }
    if (remaining.some((target) => target.id === closingTargetId)) throw new Error("page target did not close before timeout");
    const selected = (returnTargetId ? remaining.find((target) => target.id === returnTargetId) : null)
      ?? (returnUrlContains ? remaining.find((target) => target.url.includes(String(returnUrlContains))) : null);
    if (!selected) throw new Error("return page target is no longer available");
    const switched = await this.switchTab(session, selected.id);
    const waitMs = Math.max(0, Math.min(30000, Number(postCloseWaitMs) || 0));
    if (waitMs) await sleep(waitMs);
    return { closed: true, closedTargetId: closingTargetId, returnTargetId: selected.id, title: switched.title, url: switched.url };
  }

  async waitForDownload(session, { guid, fileName, timeoutMs = 30000 } = {}) {
    const runtime = this.get(session);
    const deadline = Date.now() + Math.max(100, Math.min(300000, Number(timeoutMs) || 30000));
    let matchedGuid = guid ? String(guid) : null;
    const expectedName = fileName ? basename(String(fileName)) : null;
    while (Date.now() < deadline) {
      const events = runtime.events ?? [];
      if (!matchedGuid) {
        matchedGuid = events.findLast((event) => event.type === "download_started" && (!expectedName || event.suggestedFilename === expectedName))?.guid ?? null;
      }
      const failed = matchedGuid && events.findLast((event) => event.type === "download_progress" && event.guid === matchedGuid && event.state === "canceled");
      if (failed) throw new Error("browser download was canceled");
      const completed = matchedGuid && events.findLast((event) => event.type === "download_progress" && event.guid === matchedGuid && event.state === "completed");
      const path = expectedName && runtime.downloadDir ? join(runtime.downloadDir, expectedName) : null;
      if (completed && (!path || existsSync(path))) {
        return { completed: true, guid: completed.guid, fileName: expectedName, path: path && existsSync(path) ? path : undefined, receivedBytes: completed.receivedBytes, totalBytes: completed.totalBytes };
      }
      await sleep(100);
    }
    throw new Error("download did not complete before timeout");
  }

  async waitForPopup(session, { urlContains, titleContains, timeoutMs = 10000, switchTo = true } = {}) {
    const runtime = this.get(session);
    const originalTargetId = runtime.target?.id;
    const deadline = Date.now() + Math.max(100, Math.min(120000, Number(timeoutMs) || 10000));
    while (Date.now() < deadline) {
      const targets = await this.pageTargets(runtime);
      const createdIds = [...(runtime.events ?? [])].reverse().filter((event) => event.type === "target_created").map((event) => event.targetId);
      const selected = createdIds.map((id) => targets.find((target) => target.id === id)).find((target) => target && target.id !== originalTargetId &&
        (!urlContains || target.url.includes(String(urlContains))) &&
        (!titleContains || target.title.includes(String(titleContains))));
      if (selected) {
         validateBrowserUrl(selected.url, runtime.policyAccount ?? (runtime.accountId ? findAccount(runtime.accountId, runtime.accountScope) : null));
        if (switchTo) await this.switchTab(session, selected.id);
        return { found: true, switched: Boolean(switchTo), id: selected.id, title: selected.title, url: safeEventUrl(selected.url) };
      }
      await sleep(100);
    }
    throw new Error("popup did not appear before timeout");
  }

  async openPanelTab(session, url) {
    const runtime = this.get(session);
    validateBrowserUrl(url, runtime.policyAccount ?? (runtime.accountId ? findAccount(runtime.accountId, runtime.accountScope) : null));
    const targetId = await this.createTarget(runtime, url);
    this.claimTarget(runtime, targetId);
    persistRuntime(runtime);
    return { targetId };
  }

  async open(session, url, newTab = false) {
    await this.syncManualHandoff(session);
    noteAgentBrowserInput(session);
    const runtime = this.get(session);
         validateBrowserUrl(url, runtime.policyAccount ?? (runtime.accountId ? findAccount(runtime.accountId, runtime.accountScope) : null));
    runtime.activeFrameTargetId = null;
    runtime.activeFrameKind = null;
    runtime.activeFrameLocator = null;
    runtime.refs = new Map();
    if (newTab) {
      assertAgentControl(session);
      const targetId = await this.createTarget(runtime, url);
      this.claimTarget(runtime, targetId);
      try { await this.ensurePage(session, targetId); }
      catch (error) {
        runtime.ownedTargets.delete(targetId);
        await this.closeTarget(runtime, targetId).catch(() => {});
        throw error;
      }
    } else {
      await this.ensurePage(session);
      const wasCrashed = runtime.connection.isCrashed?.();
      const navigation = await runtime.connection.send("Page.navigate", { url });
      if (navigation.errorText) throw new Error("page navigation failed: " + navigation.errorText);
      if (wasCrashed) {
        await runtime.connection.send("Runtime.enable");
        await runtime.connection.send("Page.enable");
        await this.configureRuntimeConnection(runtime, runtime.connection);
      }
    }
    await waitUntilReady(runtime.connection, 20000);
    const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 5000, quietMs: 350 });
    await assertNoChallenge(runtime.connection);
    const pauseMs = runtime.interactionMode === "direct" ? 0 : await taskAwarePause(runtime.connection, "navigation");
    persistRuntime(runtime);
    this.record(session, { type: "open", url, newTab });
    return { targetId: runtime.target?.id, url: await evaluate(runtime.connection, "location.href"), title: await evaluate(runtime.connection, "document.title"), interactionMode: runtime.interactionMode, settled, pauseMs };
  }

  async stop(session, { force = false } = {}) {
    const runtime = this.get(session);
    if (runtime.stopPromise) return runtime.stopPromise;
    runtime.stopPromise = this.stopRuntime(runtime, { force });
    try { return await runtime.stopPromise; }
    finally { if (!runtime.cleaned) runtime.stopPromise = null; }
  }

  async stopRuntime(runtime, { force }) {
    const session = runtime.session;
    if (!force) noteAgentBrowserInput(session);
    if (runtime.browser?.pendingPages?.size) await Promise.allSettled([...runtime.browser.pendingPages]);
    runtime.stopping = true;
    const browser = runtime.browser;
    runtime.releaseOnly = Boolean(browser && [...browser.members].some(other => other !== runtime && !other.stopping && !other.cleaned));
    if (browser && !runtime.releaseOnly) browser.stopping = true;
    try {
      if (runtime.releaseOnly) {
        // A logical session owns its pages, never another session's browser.
        try {
          for (const target of await this.pageTargets(runtime)) await this.closeTarget(runtime, target.id);
        } catch (error) { if (!browser.stopping) throw error; }
      }
      runtime.connection?.close();
      if (runtime.mode !== "attached" && !runtime.releaseOnly) {
        const owner = browser?.owner ?? runtime;
        if (runtime.endpoint) {
          runtime.endpoint.close();
          await terminateWithinRunner(owner.child);
        } else {
          await closeBrowser(runtime.cdpUrl);
          await waitForBrowserClosed(runtime.cdpUrl, 5000);
        }
        if (owner.child && owner.child.exitCode === null) {
          await waitForChildExit(owner.child, 3000);
          if (owner.child.exitCode === null) {
            await terminateWithinRunner(owner.child);
            await waitForChildExit(owner.child, 1500);
          }
        }
        await waitForProcessExit(runtime.pid, 5000);
      }
    } finally {
      if (!await this.cleanupRuntime(runtime)) throw new Error(`browser process is still exiting; Profile remains locked: ${session}; ${JSON.stringify(runtime.cleanupBlocker ?? {})}`);
    }
    return { stopped: true, session };
  }

  async shutdown({ preserveManaged = false } = {}) {
    const runtimes = [...this.sessions.values()];
    let preserved = 0;
    // Serialize releases so the last reference owns physical process cleanup.
    const results = [];
    for (const runtime of runtimes) {
      try {
        if (preserveManaged && canPreserveRuntime(runtime)) {
          this.detachRuntime(runtime);
          preserved += 1;
          results.push({ status: "fulfilled" });
          continue;
        }
        await this.stop(runtime.session, { force: true });
        results.push({ status: "fulfilled" });
      } catch (reason) { results.push({ status: "rejected", reason }); }
    }
    const failures = results.filter((result) => result.status === "rejected").length;
    return { stopped: runtimes.length - preserved - failures, preserved, failures };
  }

  detachRuntime(runtime) {
    if (runtime.cleaned || runtime.stopping) return;
    runtime.connectionUnsubscribe?.();
    runtime.connectionUnsubscribe = null;
    runtime.connection?.close();
    runtime.connection = null;
    this.stopHealthMonitor(runtime);
    for (const unsubscribe of runtime.eventUnsubscribers ?? []) unsubscribe();
    runtime.eventUnsubscribers = [];
    persistRuntime(runtime);
    if (this.sessions.get(runtime.session) === runtime) this.sessions.delete(runtime.session);
    if (!this.sessions.size) this.onIdle?.({ expired: this.idleClosures > 0 });
  }

  startHealthMonitor(runtime) {
    const monitor = runtime.browser ?? runtime;
    this.activityTracker().observe(monitor);
    if (runtime.cleaned || monitor.healthTimer) return;
    monitor.healthFailures = 0;
    monitor.healthTimer = setInterval(async () => {
      if (monitor.healthChecking) return;
      const members = runtime.browser ? [...monitor.members].filter(member => !member.cleaned) : runtime.cleaned ? [] : [runtime];
      if (!members.length) { clearInterval(monitor.healthTimer); monitor.healthTimer = null; return; }
      monitor.healthChecking = true;
      try {
        // Stop can finish before Chromium releases its Profile. Continue cleanup
        // checks without reconnecting or treating the stopping session as usable.
        for (const member of members.filter(member => member.stopping)) await this.cleanupRuntime(member);
        const active = members.find(member => !member.cleaned && !member.stopping);
        if (!active) return;
        // The child exit event and CDP socket already report liveness. Poll
        // only recovered/launcher-less or disconnected processes, and pending
        // cleanup; a healthy owned browser needs no duplicate HTTP request.
        const owner = monitor.owner ?? active;
        if (owner.child?.exitCode === null && (active.connection?.socket || active.endpoint?.wire.socket) && !monitor.connectionFailed) return;
        try {
          const response = await fetch(`${active.cdpUrl}/json/version`, { signal: AbortSignal.timeout(500) });
          monitor.healthFailures = response.ok ? 0 : monitor.healthFailures + 1;
          if (response.ok && active.browser) active.browser.connectionFailed = false;
          await response.body?.cancel().catch(() => {});
        } catch { monitor.healthFailures += 1; }
        if (monitor.healthFailures >= 2) {
          await sleep(2500);
          if (!active.cleaned) await this.cleanupRuntime(active);
        }
      } catch (error) {
        runtime.cleanupBlocker = { phase: "cleanup", error: String(error) };
      } finally {
        monitor.healthChecking = false;
      }
    }, 1000);
    monitor.healthTimer.unref?.();
  }

  stopHealthMonitor(runtime) {
    const monitor = runtime.browser ?? runtime;
    if (runtime.browser && [...monitor.members].some(member => member !== runtime && !member.cleaned && this.sessions.get(member.session) === member)) return;
    this.activity?.forget(monitor);
    if (monitor.healthTimer) clearInterval(monitor.healthTimer);
    monitor.healthTimer = null;
  }

  async handleConnectionClose(runtime, connection) {
    if (runtime.stopping || runtime.cleaned || runtime.connection !== connection) return;
    try {
      await waitForCdp(runtime.cdpUrl, 1200);
      // A caller may already have opened a fresh socket on this connection while
      // the health probe was awaiting HTTP. Do not discard that live connection.
      if (runtime.connection === connection && !connection.socket) runtime.connection = null;
    } catch {
      await sleep(2500);
      if (runtime.stopping || runtime.cleaned || runtime.connection !== connection || connection.socket) return;
      await this.cleanupRuntime(runtime);
    }
  }

  async handleChildExit(runtime, code, signal) {
    if (runtime.browser?.stopping || (!runtime.browser && runtime.stopping)) return;
    runtime.exit = { code, signal, at: new Date().toISOString() };
    if (runtime.starting) {
      runtime.child = null;
      return;
    }
    try {
      await waitForCdp(runtime.cdpUrl, 1200);
      runtime.child = null;
      return;
    } catch {
      runtime.connection?.close();
      const active = runtime.browser ? [...runtime.browser.members].find(member => !member.cleaned) : runtime;
      if (active) await this.cleanupRuntime(active);
    }
  }

  async cleanupRuntime(runtime) {
    if (runtime.cleaned) return true;
    if (runtime.cleanupPromise) return runtime.cleanupPromise;
    runtime.cleanupPromise = this.finishCleanup(runtime);
    try { return await runtime.cleanupPromise; }
    finally {
      runtime.cleanupPromise = null;
      // Failed startup may never have reached startHealthMonitor either.
      if (!runtime.cleaned) this.startHealthMonitor(runtime);
    }
  }

  async finishCleanup(runtime) {
    const browser = runtime.browser;
    const owner = browser?.owner ?? runtime;
    if (runtime.releaseOnly) {
      this.finishSessionCleanup(runtime);
      return true;
    }
    // CDP can disappear while Chromium still owns its Profile lock. Keep both
    // the session and our ownership lock until the actual browser process exits.
    if (runtime.mode !== "attached") {
      await waitForProcessExit(owner.pid, 10000);
      if (isProcessAlive(Number(owner.pid))) { runtime.cleanupBlocker = { phase: "process-exit", pid: owner.pid }; return false; }
      // Windows can retain Chromium's exclusive lock after the main PID exits.
      // Check the actual handle before releasing our Profile ownership lock.
      if (process.platform === "win32" && runtime.profileDir && !await waitForProfileUnlock(runtime.profileDir, 5000,
        error => { runtime.cleanupBlocker = { phase: "profile-unlock", code: error.code, path: error.path }; })) return false;
      if (runtime.disposable && runtime.profileDir) {
        const deadline = Date.now() + 5000;
        for (;;) {
          try { await rm(runtime.profileDir, { recursive: true, force: true }); break; }
          catch (error) {
            runtime.cleanupBlocker = { phase: "profile-remove", code: error.code, path: error.path };
            if (Date.now() >= deadline) return false;
            await sleep(100);
          }
        }
      }
    }
    if (browser) {
      if (!browser.finalizing) browser.finalizing = this.releaseBrowser(owner).then(() => {
        browser.closed = true;
        if (this.profiles.get(browser.key) === browser.promise) this.profiles.delete(browser.key);
        for (const member of [...browser.members]) this.finishSessionCleanup(member);
      }).catch(error => { browser.finalizing = null; throw error; });
      await browser.finalizing;
    } else {
      await this.releaseBrowser(owner);
      this.finishSessionCleanup(runtime);
    }
    return true;
  }

  async releaseBrowser(owner) {
    await stopDisplay(owner.session);
    owner.proxyGateway?.close();
    owner.proxyGateway = null;
    owner.profileLock?.release();
    owner.profileLock = null;
  }

  finishSessionCleanup(runtime) {
    runtime.cleaned = true;
    if (this.sessions.get(runtime.session) === runtime) this.sessions.delete(runtime.session);
    runtime.browser?.members.delete(runtime);
    for (const release of runtime.downloadLeases?.values() ?? []) release();
    runtime.downloadLeases?.clear();
    clearControlState(runtime.session);
    this.stopHealthMonitor(runtime);
    runtime.connectionUnsubscribe?.();
    runtime.connectionUnsubscribe = null;
    runtime.connection?.close();
    runtime.connection = null;
    for (const unsubscribe of runtime.eventUnsubscribers ?? []) unsubscribe();
    runtime.eventUnsubscribers = [];
    runtime.endpointUnsubscribe?.();
    if (runtime.endpoint && ![...this.sessions.values()].some(other => other.endpoint === runtime.endpoint)) runtime.endpoint.close();
    try { removePersistedRuntime(runtime.session); } catch { /* Best effort during process teardown. */ }
    if (!this.sessions.size) this.onIdle?.({ expired: this.idleClosures > 0 });
  }

  trace(session, clear = false) {
    const runtime = this.get(session);
    const actions = structuredClone(runtime.trace ?? []);
    if (clear) runtime.trace = [];
    return { session, actions, cleared: Boolean(clear) };
  }

  record(session, action) {
    const runtime = this.get(session);
    if (containsRuntimeTargetHandle(action)) return;
    const entry = { ...structuredClone(action), recordedAt: new Date().toISOString() };
    runtime.trace ??= [];
    runtime.trace.push(entry);
    if (runtime.trace.length > 500) runtime.trace.splice(0, runtime.trace.length - 500);
    if (runtime.recording) runtime.recording.actions.push(entry);
  }
}

export async function waitForProfileUnlock(profileDir, timeoutMs = 5000, onError) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(join(profileDir, "lockfile"), "r+"); closeSync(fd);
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return true;
      onError?.(error);
      if (!["EBUSY", "EACCES", "EPERM"].includes(error.code) || Date.now() >= deadline) return false;
      await sleep(100);
    }
  }
}

function containsRuntimeTargetHandle(value) {
  if (typeof value === "string") return value.startsWith("targethandle:");
  if (Array.isArray(value)) return value.some(containsRuntimeTargetHandle);
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some(containsRuntimeTargetHandle);
}

function canPreserveRuntime(runtime) {
  return runtime.mode !== "attached" && !runtime.endpoint &&
    runtime.disposable !== true &&
    runtime.usesProxyGateway !== true &&
    Number.isInteger(Number(runtime.browserPid)) &&
    Number.isInteger(Number(runtime.pid)) &&
    isProcessAlive(Number(runtime.pid)) &&
    Boolean(runtime.browser?.owner.profileLock ?? runtime.profileLock);
}

function buildFrameLocator(frames, selected) {
  const chain = [];
  let current = selected;
  while (current) {
    const peers = frames.filter((item) => item.parentId === current.parentId && item.kind === current.kind && item.url === current.url && item.title === current.title);
    chain.unshift({
      kind: current.kind,
      url: current.url,
      title: current.title || undefined,
      ordinal: Math.max(0, peers.findIndex((item) => item.id === current.id))
    });
    current = current.parentId ? frames.find((item) => item.id === current.parentId) : null;
  }
  return { version: 1, chain };
}

function resolveFrameLocator(frames, locator) {
  if (locator?.version !== 1 || !Array.isArray(locator.chain) || locator.chain.length === 0) return null;
  let parentId = null;
  let selected = null;
  for (const step of locator.chain) {
    let candidates = frames.filter((item) => item.parentId === parentId && item.kind === step.kind && item.url === step.url);
    if (step.title) {
      const titled = candidates.filter((item) => item.title === step.title);
      if (titled.length) candidates = titled;
    }
    selected = candidates[Math.max(0, Number(step.ordinal) || 0)] ?? null;
    if (!selected) return null;
    parentId = selected.id;
  }
  return selected;
}

function flattenFrameTree(tree, parentId = null) {
  if (!tree?.frame) return [];
  const frame = { ...tree.frame, parentId };
  return [frame, ...(tree.childFrames ?? []).flatMap((child) => flattenFrameTree(child, frame.id))];
}

async function createFrameContextConnection(connection, frameId) {
  const owner = await connection.send("DOM.getFrameOwner", { frameId });
  await connection.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: owner.backendNodeId }).catch(() => {});
  const [box, world] = await Promise.all([
    connection.send("DOM.getBoxModel", { backendNodeId: owner.backendNodeId }),
    connection.send("Page.createIsolatedWorld", {
      frameId,
      worldName: "pi-browser-frame",
      grantUniveralAccess: false
    })
  ]);
  const quad = box.model?.content ?? box.model?.border;
  if (!Array.isArray(quad) || quad.length < 8) throw new Error("iframe owner has no usable box model");
  const offset = {
    x: Math.min(quad[0], quad[2], quad[4], quad[6]),
    y: Math.min(quad[1], quad[3], quad[5], quad[7])
  };
  return connection.context(world.executionContextId, offset);
}

function frameAutoAttachParams() {
  return {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{ type: "iframe", exclude: false }]
  };
}

function safeEventUrl(value) {
  try {
    const url = new URL(String(value));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

export function buildLaunchArgs({ account, selectedMode, profileDir, port, headed, proxyServer, viewport }) {
  const selectedViewport = normalizeViewport(viewport ?? account?.viewport);
  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-component-update",
    `--window-size=${selectedViewport.width},${selectedViewport.height}`
  ];
  if (!headed) args.push("--headless=new");
  if (isContainerRoot() || process.platform === "linux" && existsSync("/.dockerenv") && process.env.PINORY_RUNNER_MANAGED === "1") args.push("--no-sandbox");
  if (account?.locale) args.push(`--lang=${account.locale}`, `--accept-lang=${account.locale},en`);
  if (proxyServer) {
    args.push(
      `--proxy-server=${proxyServer}`,
      "--disable-quic",
      "--disable-non-proxied-udp",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    );
  }
  if (selectedMode === "fingerprint") {
    const seed = account?.fingerprintSeed;
    if (account?.timezone) args.push(`--timezone=${account.timezone}`);
    if (!Number.isInteger(seed)) throw new Error("fingerprint mode requires an account with fingerprintSeed");
    args.push(
      `--fingerprint=${seed}`,
      `--fingerprint-platform=${account.fingerprintPlatform ?? (process.platform === "linux" ? "linux" : "windows")}`,
      "--fingerprint-brand=Chrome",
      "--disable-non-proxied-udp"
    );
    if (account.hardwareConcurrency !== undefined) args.push(`--fingerprint-hardware-concurrency=${account.hardwareConcurrency}`);
    const disabledSpoofing = new Set(account.disableSpoofing ?? ["canvas"]);
    if (account.gpuMode === "real") disabledSpoofing.add("gpu");
    if (disabledSpoofing.size) args.push(`--disable-spoofing=${[...disabledSpoofing].join(",")}`);
  }
  args.push("about:blank");
  return args;
}

export function buildBrowserEnv(account, browserTempDir, sourceEnv = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(sourceEnv ?? {})) {
    if (value === undefined || isSensitiveEnvironmentName(key)) continue;
    if (account?.proxyRef && key.toLowerCase() === String(account.proxyRef).toLowerCase()) continue;
    env[key] = value;
  }
  if (account?.timezone) env.TZ = account.timezone;
  const resolvedTempDir = browserTempDir ?? resolveBrowserTempDir({ env: sourceEnv });
  env.TMPDIR = resolvedTempDir;
  env.TEMP = resolvedTempDir;
  env.TMP = resolvedTempDir;
  return env;
}

function isSensitiveEnvironmentName(name) {
  return /(?:^|_)(?:API_)?(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIALS?|AUTH(?:ORIZATION)?)(?:_|$)/i.test(name)
    || /PINORY.*BROKER/i.test(name);
}

export function resolveBrowserTempDir({
  platform = process.platform,
  env = process.env,
  uid = process.getuid?.(),
  fsOps = browserTempFs,
  warn = console.warn
} = {}) {
  const explicit = nonEmptyEnvironmentPath(env.PINORY_BROWSER_TMP_DIR);
  if (platform !== "linux") {
    return normalizeTempPath(explicit ?? env.TMPDIR ?? env.TEMP ?? env.TMP ?? tmpdir(), platform);
  }

  if (explicit) {
    const explicitPath = normalizeTempPath(explicit, platform);
    try {
      ensureStrictPrivateTempRoot(explicitPath, platform, fsOps);
      return explicitPath;
    } catch (error) {
      throw new Error(`PINORY_BROWSER_TMP_DIR must support strict 0700 permissions: ${explicitPath}: ${formatError(error)}`);
    }
  }

  const inheritedCandidates = uniqueEnvironmentPaths([env.TMPDIR, env.TEMP, env.TMP], platform);
  const failures = [];
  for (const candidate of inheritedCandidates) {
    const probe = probeStrictPrivatePermissions(candidate, platform, fsOps);
    if (probe.ok) return candidate;
    failures.push(`${candidate}: ${probe.error}`);
  }

  if (!Number.isInteger(uid) || uid < 0) {
    throw new Error("Cannot resolve the Linux uid for the Chromium temporary directory");
  }
  const fallback = `/tmp/pinory-browser-${uid}`;
  try {
    ensureStrictPrivateTempRoot(fallback, platform, fsOps);
  } catch (error) {
    throw new Error(`Cannot prepare the Chromium temporary directory ${fallback}: ${formatError(error)}`);
  }

  const warningKey = `${inheritedCandidates.join("\u0000")}\u0000${fallback}`;
  if (failures.length > 0 && !warnedTempFallbacks.has(warningKey)) {
    warnedTempFallbacks.add(warningKey);
    warn(`pinory-browser: inherited temporary directory does not preserve mode 0700; using ${fallback} for Chromium only (${failures.join("; ")})`);
  }
  return fallback;
}

function ensureStrictPrivateTempRoot(directory, platform, fsOps) {
  fsOps.mkdirSync(directory, { recursive: true, mode: strictPrivateDirectoryMode });
  fsOps.chmodSync(directory, strictPrivateDirectoryMode);
  assertStrictPrivateMode(directory, fsOps.statSync(directory).mode);
  const probe = probeStrictPrivatePermissions(directory, platform, fsOps);
  if (!probe.ok) throw new Error(probe.error);
}

function probeStrictPrivatePermissions(directory, platform, fsOps) {
  const probePath = pathApi(platform).join(directory, `.pi-browser-tmp-check-${process.pid}-${randomUUID()}`);
  let created = false;
  let result;
  try {
    fsOps.mkdirSync(probePath, { mode: strictPrivateDirectoryMode });
    created = true;
    assertStrictPrivateMode(probePath, fsOps.statSync(probePath).mode);
    result = { ok: true };
  } catch (error) {
    result = { ok: false, error: formatError(error) };
  } finally {
    if (created) {
      try {
        fsOps.rmSync(probePath, { recursive: true, force: true });
      } catch (error) {
        result = { ok: false, error: `cannot remove permission probe ${probePath}: ${formatError(error)}` };
      }
    }
  }
  return result;
}

function assertStrictPrivateMode(directory, mode) {
  if ((mode & strictPrivatePermissionMask) === 0) return;
  const actual = (mode & 0o777).toString(8).padStart(3, "0");
  throw new Error(`directory permissions are ${actual}, expected group/other bits to be 0: ${directory}`);
}

function uniqueEnvironmentPaths(values, platform) {
  return [...new Set(values
    .map(nonEmptyEnvironmentPath)
    .filter(Boolean)
    .map((value) => normalizeTempPath(value, platform)))];
}

function nonEmptyEnvironmentPath(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function normalizeTempPath(value, platform) {
  return pathApi(platform).resolve(String(value));
}

function pathApi(platform) {
  return platform === "linux" ? posix : { join, resolve };
}

function formatError(error) {
  return error instanceof Error ? error.message : String(error);
}

export function discoverChrome() {
  return discoverManagedChromium() || discoverSystemChrome();
}

export function discoverSystemChrome() {
  return resolveSystemChromium() ?? null;
}

export function discoverFingerprint() {
  return inspectFingerprintInstallation(paths.runtimeRoots).path ?? null;
}

export function resolveHeaded(value, env = process.env) {
  if (value === true) {
    if (process.platform !== "win32" && !hasDisplayServer(env)) {
      throw new Error("headed browser requested but no DISPLAY or WAYLAND_DISPLAY is available; omit headed or set headed=false in Linux/Docker");
    }
    return true;
  }
  if (value === false) return false;
  return process.platform === "win32" || hasDisplayServer(env);
}

function hasDisplayServer(env) {
  return Boolean(String(env.DISPLAY ?? "").trim() || String(env.WAYLAND_DISPLAY ?? "").trim());
}

export function isContainerRoot() {
  if (process.platform !== "linux" || process.getuid?.() !== 0) return false;
  if (existsSync("/.dockerenv")) return true;
  try {
    return /(?:docker|containerd|kubepods|podman)/i.test(readFileSync("/proc/1/cgroup", "utf8"));
  } catch {
    return false;
  }
}

async function waitForCdpOrExit(cdpUrl, child, timeoutMs, getStderr) {
  let cleanup = () => {};
  const exited = new Promise((_, reject) => {
    const onExit = (code, signal) => {
      // On Windows Chrome may exit successfully after handing off to its browser process.
      if (process.platform === "win32" && code === 0 && !signal) return;
      reject(new Error(startupFailureMessage(cdpUrl, code, signal, getStderr())));
    };
    child.once("exit", onExit);
    cleanup = () => child.off("exit", onExit);
  });
  try {
    return await Promise.race([waitForCdp(cdpUrl, timeoutMs).catch((error) => {
      throw new Error(startupFailureMessage(cdpUrl, null, null, getStderr(), error));
    }), exited]);
  } finally {
    cleanup();
  }
}

function startupFailureMessage(cdpUrl, code, signal, stderr, cause) {
  const status = code === null && signal === null
    ? `CDP endpoint did not open at ${cdpUrl}`
    : `browser process exited before CDP opened (code=${code ?? "unknown"}, signal=${signal ?? "none"})`;
  const detail = sanitizeStartupStderr(stderr);
  return `${status}${cause ? `: ${cause instanceof Error ? cause.message : String(cause)}` : ""}${detail ? `; stderr tail: ${detail}` : ""}`;
}

function sanitizeStartupStderr(value) {
  return String(value ?? "")
    .replace(/(authorization|cookie|token|password|secret|api[_-]?key)(\s*[:=]\s*)\S+/gi, "$1$2[redacted]")
    .replace(/\/\/[^\s/:@]+:[^\s/@]+@/g, "//[redacted]@")
    .trim()
    .slice(-8192);
}

function executableName() {
  return process.platform === "win32" ? "chrome.exe" : "chrome";
}

async function allocatePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function createPageTarget(cdpUrl, url) {
  const response = await fetch(`${cdpUrl}/json/new?${encodeURIComponent(url)}`, { method: "PUT", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`failed to create browser target: HTTP ${response.status}`);
  const target = await response.json();
  if (!target?.id) throw new Error("Chrome did not return a target id");
  return target.id;
}

async function waitUntilReady(connection, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = await evaluate(connection, "document.readyState", { timeoutMs: Math.max(1, deadline - Date.now()) });
      if (state === "interactive" || state === "complete") return;
    } catch (error) {
      if (["BROWSER_PAGE_CRASHED", "CDP_COMMAND_TIMEOUT", "CDP_CONNECTION_CLOSED", "MANUAL_CONTROL_ACTIVE"].includes(error?.code)) throw error;
      // Navigation can temporarily destroy the execution context.
    }
    await sleep(200);
  }
  throw new Error("page did not become ready before timeout");
}

export function validateBrowserUrl(value, account) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid URL");
  }
  if (!["http:", "https:", "about:"].includes(url.protocol)) throw new Error("only http, https, and about URLs are allowed");
  if (url.protocol === "about:" && url.href !== "about:blank") throw new Error("only about:blank is allowed");
  if (url.username || url.password) throw new Error("browser URLs must not contain credentials");
  if (url.protocol !== "about:" && account?.allowedDomains?.length && !account.allowedDomains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
    throw new Error(`domain is not allowed for account ${account.id}`);
  }
}

function normalizeCdpUrl(value) {
  const url = new URL(String(value));
  if (["127.0.0.1", "localhost"].includes(url.hostname) && !url.username && !url.password) {
    if (url.protocol === "http:") return url.origin;
    if (url.protocol === "ws:" && /^\/devtools\/browser(?:\/[^/]+)?$/.test(url.pathname) && !url.search && !url.hash) {
      url.hostname = "127.0.0.1";
      return url.href;
    }
  }
  throw new Error("only local HTTP CDP endpoints or browser WebSocket endpoints are allowed");
}

function localCdpPort(value) {
  const url = new URL(value);
  return url.port || "80";
}

async function browserProcessId(cdpUrl) {
  const version = await waitForCdp(cdpUrl, 2000);
  const connection = new CdpConnection(version.webSocketDebuggerUrl);
  try {
    await connection.connect(1500);
    const result = await connection.send("SystemInfo.getProcessInfo", {}, 1500);
    const processInfo = result?.processInfo?.find((item) => item.type === "browser");
    return Number.isInteger(processInfo?.id) ? processInfo.id : null;
  } finally { connection.close(); }
}

async function closeBrowser(cdpUrl) {
  let connection;
  try {
    const version = await waitForCdp(cdpUrl, 1000);
    connection = new CdpConnection(version.webSocketDebuggerUrl);
    await connection.connect(1500);
    await connection.send("Browser.close", {}, 1500);
  } catch {
    // Browser may already be gone.
  } finally { connection?.close(); }
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error(signal.reason instanceof Error ? signal.reason.message : "operation cancelled");
  error.name = "AbortError";
  throw error;
}

async function withAbort(promise, signal) {
  if (!signal) return await promise;
  throwIfAborted(signal);
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      const error = new Error(signal.reason instanceof Error ? signal.reason.message : "operation cancelled");
      error.name = "AbortError";
      reject(error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function waitForBrowserClosed(cdpUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${cdpUrl}/json/version`, { signal: AbortSignal.timeout(300) });
      if (!response.ok) return;
    } catch {
      return;
    }
    await sleep(100);
  }
}

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null) return;
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    sleep(timeoutMs)
  ]);
}

async function waitForProcessExit(pid, timeoutMs) {
  const processId = Number(pid);
  if (!Number.isInteger(processId) || processId <= 0) return;
  const deadline = Date.now() + timeoutMs;
  while (isProcessAlive(processId) && Date.now() < deadline) await sleep(100);
}

function runtimeSummary(runtime) {
  return {
    session: runtime.session,
    sessionName: runtime.sessionName,
    sessionOwner: runtime.sessionOwner,
    accountId: runtime.accountId,
    accountScope: runtime.accountScope,
    mode: runtime.mode,
    browserVersion: runtime.browserVersion,
    knownIssue: runtime.knownIssue,
    disposable: runtime.disposable === true || undefined,
    recovered: runtime.recovered === true || undefined,
    allowedDomains: runtime.disposable ? runtime.allowedDomains ?? [] : undefined,
    usesProxyGateway: runtime.usesProxyGateway === true || undefined,
    interactionMode: runtime.interactionMode ?? "humanized",
    viewport: runtime.viewport,
    actualViewport: runtime.actualViewport,
    pageStatus: runtime.browser?.connectionFailed ? "disconnected" : runtime.pageCrashed || runtime.connection?.isCrashed?.() ? "crashed" : runtime.connection ? "connected" : "unverified",
    cdpUrl: runtime.cdpUrl,
    pid: runtime.pid,
    ownerPid: process.pid,
    ownerHostname: hostname(),
    ownerNamespace: executionNamespace(),
    browserPidVerified: Number.isInteger(runtime.browserPid),
    executable: runtime.executable ? basename(runtime.executable) : undefined,
    profileDir: runtime.profileDir,
    ownedTargets: [...(runtime.ownedTargets ?? [])],
    launchSignature: runtime.browser?.signature,
    target: runtime.target ? { id: runtime.target.id, title: runtime.target.title, url: runtime.target.url } : undefined,
    recording: runtime.recording ? { name: runtime.recording.name, actionCount: runtime.recording.actions.length } : undefined,
    startedAt: runtime.startedAt
  };
}

function sessionExists(session) {
  const error = new Error(`browser session already exists: ${session}`);
  error.code = "BROWSER_SESSION_EXISTS";
  error.session = session;
  return error;
}

function readRuntimeRegistry() {
  return readJson(paths.runtimesFile, { version: 1, runtimes: {} });
}

function persistRuntime(runtime) {
  withDataLock(paths.runtimesLockDir, "browser runtime registry", () => {
    const registry = readRuntimeRegistry();
    registry.runtimes[runtime.session] = runtimeSummary(runtime);
    writeJson(paths.runtimesFile, registry);
  });
}

function removePersistedRuntime(session) {
  withDataLock(paths.runtimesLockDir, "browser runtime registry", () => {
    const registry = readRuntimeRegistry();
    if (!registry.runtimes[session]) return;
    delete registry.runtimes[session];
    writeJson(paths.runtimesFile, registry);
  });
}

function pruneStaleRuntimes() {
  withDataLock(paths.runtimesLockDir, "browser runtime registry", () => {
    const registry = readRuntimeRegistry();
    let changed = false;
    for (const [session, runtime] of Object.entries(registry.runtimes ?? {})) {
      const namespace = runtime.ownerNamespace ?? runtime.ownerHostname;
      if (namespace && namespace !== executionNamespace() && !namespaceWasRemoved(namespace)) continue;
      const verifiedBrowserAlive = runtime.browserPidVerified === true && isProcessAlive(Number(runtime.pid));
      const ownerAlive = Number.isInteger(runtime.ownerPid) && isProcessAlive(runtime.ownerPid);
      if (!namespaceWasRemoved(namespace) && (verifiedBrowserAlive || ownerAlive)) continue;
      if (runtime.disposable && runtime.profileDir && isInside(paths.profilesDir, runtime.profileDir)) {
        try { rmSync(runtime.profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }); } catch { /* Leave it for the next prune. */ }
      }
      delete registry.runtimes[session];
      changed = true;
    }
    if (changed) writeJson(paths.runtimesFile, registry);
  });
}
