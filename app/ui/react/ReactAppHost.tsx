import { currentInterfaceText, useUiText } from "../app/interface-messages";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Maximize, Minimize } from "lucide-react";
import { z } from "zod/v4";
import { renderAppResource, renderAppRuntimeProbe } from "../../shared/app-resource";
import type { AppConnection, AppHostEvent, AppFileDelivery, AppFileHandoffOpen, AppPresentation, AppRuntimeDeclaration, AppRuntimeSnapshot, AppSharePrompt, AppDocumentOpen } from "../../shared/apps";
import { isAppRuntimeSnapshot, missingRequiredRuntimeCapabilities } from "../../../resources/extension-runtime/app-runtime-contract";
import type { AppOpenTarget, PlatformCapabilities } from "../../../resources/extension-runtime/platform-contract";
import { AppEventUnavailable, watchAppEventChannel } from "../app/app-events";
import { getAppBackState, setAppBackState, browserCapabilities, setLaunchDialog, registerAppBack } from "../app/app-platform";
import { servePackagedAssets } from "../app/app-asset-bridge";
import { createClientId } from "../app/client-id";
import { AppFileDialog, type FileDialogRequest } from "./AppFileDialog";
import { AppPreparationStatus, preparationFailureMessage } from "./AppPreparationStatus";
import type { DependencyPreparation } from "../../shared/extension-runtime";
import { MobileAppHostControls } from "./MobileAppHostControls";
import { measureAppLayout } from "../../shared/app-layout";
import { observeHostKeyboard, readHostKeyboardState } from "../app/keyboard-state";
import { observeLayout } from "../app/observe-layout";
import { createAppRuntimeLifecycle, type AppRuntimeLifecycleContext, type AppRuntimePauseReason } from "../../../resources/extension-runtime/app-runtime-lifecycle";
import { defaultAppCallTimeoutMs } from "../../../resources/extension-runtime/app-operation";
import { appDraftCloseReplySchema, appDraftPrepareMethod, appDraftReleaseMethod, appDraftStateMethod, appDraftStateSchema, type AppDraftState } from "../../../resources/extension-runtime/app-draft";
import type { AppDraftView } from "../app/app-workspace-controller";
import { createHostThemeContext, type HostThemeContext } from "../../../resources/extension-runtime/app-theme";
import { WorkspaceAppAppearance } from "./workspace-appearance";
import { extensionLanguage, useExtensionLanguage } from "../app/extension-language";
import { WorkspaceWindowAppControls } from "./WorkspaceWindowAppControls";

type ReactAppHostProps = {
  delivery?: import("./MobileAppHostControls").MobileAppHostControlsProps["delivery"];
  displayName?: string;
  connection: AppConnection;
  projectId: string;
  projectPath: string;
  sessionId?: string;
  agentId?: string;
  sessionPending?: boolean;
  navigation?: Record<string, unknown>;
  dark?: boolean;
  themeRevision?: number;
  active?: boolean;
  unavailable?: boolean;
  operationError?: string;
  transition?: "refresh" | "reload";
  discardOnReload?: boolean;
  platform?: "desktop" | "mobile";
  presentation?: AppPresentation;
  runtime?: AppRuntimeDeclaration;
  mobileImmersive?: boolean;
  overlayOpen?: boolean;
  menuOpen?: boolean;
  dirty?: boolean;
  exclusive?: boolean;
  agentPanel?: boolean;
  refreshKey?: number;
  fileDeliveries?: AppFileDelivery[];
  onReady?: () => void;
  onStartupError?: (message: string) => void;
  onCompose?: (text: string) => void;
  onInvalidated?: (message: string) => void;
  onConnectionRecovered?: (previous: AppConnection, replacement: AppConnection) => void;
  onEventChannelReady?: (connection: AppConnection, signal: AbortSignal) => void;
  onAgentWork?: (work: Record<string, unknown>) => void;
  onDirty?: (dirty: boolean) => void;
  onDraft?: (token: string, state: AppDraftState, view: AppDraftView) => void;
  onReload?: () => void;
  onRefresh?: () => void;
  onClearSession?: () => void;
  onChat?: () => void;
  onMenuOpen?: (open: boolean) => void;
  onClose?: () => void;
  onShareFile?: (prompt: AppSharePrompt) => void;
  onShareFileCancel?: (requestId: string) => void;
  onDetails?: (message?: string) => void;
  onOpenTarget?: (target: AppOpenTarget) => Promise<void>;
  onOpenAgent?: (sessionId?: string, agentId?: string) => Promise<void>;
  onOpenDocument?: (file: AppDocumentOpen, signal: AbortSignal, ownPreviewKey?:string) => Promise<unknown>;
  onOpenFileHandoff?: (value: AppFileHandoffOpen, signal: AbortSignal) => Promise<void>;
  onRequestDisplayMode?: (mode: "inline" | "fullscreen") => Promise<"inline" | "fullscreen">;
};

type ResourceResponse = { contents: Array<{ mimeType?: string; text?: string; _meta?: { ui?: { csp?: { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] } } } }> };
type CapabilityResponse = PlatformCapabilities;

/**
 * Framework-independent AppHost implementation for the React migration.
 * App protocol, sandbox, and server authorization stay identical to the
 * existing host; only the lifecycle owner and rendering layer change.
 */
export function ReactAppHost(props: ReactAppHostProps) {
  const text = useUiText();
  const { connection: initialConnection, projectId,
    dark = false, active = true, transition, onReady, onCompose, onInvalidated, onDetails, onOpenTarget } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const hostSurface = useRef<HTMLElement>(null);
  const connection = useRef(initialConnection);
  const capabilities = useRef<PlatformCapabilities | undefined>(undefined);
  const runtimeSnapshot = useRef<AppRuntimeSnapshot | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const bridge = useRef<AppBridge | undefined>(undefined);
  const fileSignal = useRef<AbortSignal | undefined>(undefined);
  const fileApi = useRef<(body: Record<string, unknown>) => Promise<any>>(async () => { throw new Error(currentInterfaceText()("appNotReady")); });
  const stableFileApi = useCallback((body: Record<string, unknown>) => fileApi.current(body), []);
  const refreshHostContext = useRef<(() => void) | undefined>(undefined);
  const deliverFiles = useRef<(() => void) | undefined>(undefined);
  const closeFromHost = useRef<(() => Promise<void>) | undefined>(undefined);
  const showLaunch = useRef<((action: "share" | "install") => Promise<void>) | undefined>(undefined);
  const runtimeState = useRef<"starting" | "running" | "paused" | "closing" | "closed" | "failed">("starting");
  const runtimePauseReason = useRef<AppRuntimePauseReason | undefined>(undefined);
  const eventStream = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(false);
  const latest = useRef(props);
  const appTheme = useRef<{ key: string; context: HostThemeContext } | null>(null);
  const appearance = useContext(WorkspaceAppAppearance);
  const interfaceLanguage = useExtensionLanguage("app", initialConnection.definition.packageId, initialConnection.definition.languages);
  const windowControls = useContext(WorkspaceWindowAppControls);
  const currentAppearance = useRef(appearance);
  currentAppearance.current = appearance;
  latest.current = props;
  const callbacks = useRef({ onReady, onCompose, onInvalidated, onDetails, onOpenTarget });
  const [status, setStatus] = useState<"starting" | "running" | "reconnecting" | "failed">("starting");
  const [dataLoading, setDataLoading] = useState(false);
  const [preparation, setPreparation] = useState<DependencyPreparation>();
  const [error, setError] = useState("");
  const [interfaceError, setInterfaceError] = useState("");
  const [blockedDialog, setBlockedDialog] = useState<"prompt" | "confirm" | "alert">();
  useEffect(() => {
    if (!blockedDialog || !active || status !== "running" || dataLoading || transition) return;
    const timer = setTimeout(() => setBlockedDialog(undefined), 8000);
    return () => clearTimeout(timer);
  }, [blockedDialog, active, status, dataLoading, transition]);
  const [invalidated, setInvalidated] = useState(false);
  const [fileRequest, setFileRequest] = useState<FileDialogRequest | undefined>(undefined);
  const [externalLink, setExternalLink] = useState("");
  const [frameStyle, setFrameStyle] = useState<CSSProperties>({});
  const [browserFullscreenActive, setBrowserFullscreenActive] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");

  const readInset = (name: string) => {
    const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  };
  const showMobileControls = active && (props.exclusive === true || props.platform === "mobile" && props.mobileImmersive === true && props.presentation?.mobile === "mobile-immersive");
  const showImmersiveEntry = !props.exclusive && props.platform === "mobile" && !props.mobileImmersive && props.presentation?.mobile === "mobile-immersive"
    && active && !props.unavailable && Boolean(props.onRequestDisplayMode);
  const browserFullscreenAvailable = active && (showMobileControls || windowControls !== null) &&
    props.presentation?.browserFullscreen === "optional" && document.fullscreenEnabled === true;
  const exitBrowserFullscreen = async () => {
    if (document.fullscreenElement !== hostSurface.current) return;
    try { await document.exitFullscreen(); }
    catch { setFullscreenError(text("browserFullscreenExitFailed")); }
  };
  const toggleBrowserFullscreen = async () => {
    if (!browserFullscreenAvailable || !hostSurface.current) return;
    setFullscreenError("");
    try {
      if (document.fullscreenElement === hostSurface.current) await document.exitFullscreen();
      else await hostSurface.current.requestFullscreen();
    } catch { setFullscreenError(text("browserFullscreenDenied")); }
  };
  const updateSafeFrame = () => {
    const p = latest.current;
    const surface = hostSurface.current?.getBoundingClientRect();
    if (!surface) return;
    if (p.presentation?.layout !== "safe") { setFrameStyle({}); return; }
    const controls = p.active !== false && (p.exclusive || p.platform === "mobile" && p.mobileImmersive && p.presentation?.mobile === "mobile-immersive");
    const capsule = controls ? hostSurface.current?.querySelector(".mobile-app-host-capsule")?.getBoundingClientRect() : undefined;
    const left = Math.min(surface.width, Math.max(0, readInset("--ui-safe-left") - surface.x));
    const right = Math.min(surface.width - left, Math.max(0, surface.right - window.innerWidth + readInset("--ui-safe-right")));
    const top = Math.min(surface.height, Math.max(0, readInset("--ui-safe-top") - surface.y, capsule ? capsule.bottom + 9 - surface.y : 0));
    const bottom = Math.min(surface.height - top, Math.max(0, surface.bottom - window.innerHeight + readInset("--ui-safe-bottom")));
    setFrameStyle({ left: left + "px", top: top + "px", width: "calc(100% - " + (left + right) + "px)", height: "calc(100% - " + (top + bottom) + "px)" });
  };
  const viewportContext = () => {
    const p = latest.current;
    const rect = frame.current?.getBoundingClientRect();
    const controls = p.active !== false && (p.exclusive === true || p.platform === "mobile" && p.mobileImmersive === true && p.presentation?.mobile === "mobile-immersive");
    const capsule = controls ? hostSurface.current?.querySelector(".mobile-app-host-capsule")?.getBoundingClientRect() : undefined;
    const visible = window.visualViewport;
    return measureAppLayout({
      frame: { x: rect?.x ?? 0, y: rect?.y ?? 0, width: rect?.width ?? window.innerWidth, height: rect?.height ?? window.innerHeight },
      window: { width: window.innerWidth, height: window.innerHeight },
      safeArea: { top: readInset("--ui-safe-top"), right: readInset("--ui-safe-right"), bottom: readInset("--ui-safe-bottom"), left: readInset("--ui-safe-left") },
      capsule: capsule ? { x: capsule.x, y: capsule.y - 9, width: capsule.width, height: capsule.height + 18 } : undefined,
      visible: visible ? { x: visible.offsetLeft, y: visible.offsetTop, width: visible.width, height: visible.height } : undefined,
      keyboard: readHostKeyboardState(), dpr: window.devicePixelRatio,
      mode: p.presentation?.layout === "safe" ? "safe" : "immersive",
    });
  };
  const lifecycleContext = (): AppRuntimeLifecycleContext => {
    const p = latest.current;
    return {
      active: p.active !== false,
      obscured: p.platform === "mobile" && (p.overlayOpen === true || p.menuOpen === true),
      visible: document.visibilityState !== "hidden",
      browserFullscreen: document.fullscreenElement === hostSurface.current,
      viewport: viewportContext(),
    };
  };
  const hostContext = () => {
    const p = latest.current;
    const declarations = connection.current.definition.hostCapabilities;
    const wantsTheme = declarations?.required?.includes("theme") === true || declarations?.optional?.includes("theme") === true;
    const theme = p.dark ? "dark" : "light";
    const themeKey = `${theme}:${p.themeRevision ?? 0}`;
    if (wantsTheme && !currentAppearance.current && appTheme.current?.key !== themeKey) {
      const root = document.querySelector<HTMLElement>(".app-shell") ?? document.documentElement;
      const computed = getComputedStyle(root);
      appTheme.current = {
        key: themeKey,
        context: createHostThemeContext(theme, true, name => computed.getPropertyValue(name))!,
      };
    }
    const immersive = p.platform === "mobile" && p.active !== false && p.mobileImmersive === true && (p.exclusive === true || p.presentation?.mobile === "mobile-immersive");
    const displayMode = immersive ? "fullscreen" as const : "inline" as const;
    const availableDisplayModes = p.exclusive && p.platform === "mobile" ? ["fullscreen"] : p.platform === "mobile" && p.presentation?.mobile === "mobile-immersive" ? ["inline", "fullscreen"] : ["inline"];
    const context = lifecycleContext();
    return {
      ...(wantsTheme ? currentAppearance.current ?? appTheme.current?.context : {}),
      platform: p.platform === "mobile" ? "mobile" as const : "desktop" as const,
      displayMode, availableDisplayModes, locale: extensionLanguage("app", connection.current.definition.packageId, connection.current.definition.languages),
      safeAreaInsets: context.viewport?.safeArea,
      pinory: JSON.parse(JSON.stringify({
        project: { id: p.projectId, path: p.projectPath }, packageId: connection.current.definition.packageId,
        instanceId: connection.current.instanceId, agentId: p.agentId, sessionId: p.sessionId, sessionPending: p.sessionPending === true,
        ...(p.exclusive ? { exclusive: { agentPanel: p.agentPanel !== false } } : {}),
        config: connection.current.definition.config.effective, active: p.active !== false, obscured: context.obscured,
        visible: context.visible, navigation: p.navigation, refreshKey: p.refreshKey,
        presentation: immersive ? "mobile-immersive" : "workspace", browserFullscreen: context.browserFullscreen,
        viewport: context.viewport, capabilities: capabilities.current,
        ...(p.runtime ? { runtime: { contractVersion: p.runtime.contractVersion, adapter: "web", capabilities: ["viewport", "pauseResume"],
          ...(p.runtime.contractVersion !== "1.0" && { snapshot: runtimeSnapshot.current }), state: runtimeState.current,
          ...(runtimePauseReason.current ? { pauseReason: runtimePauseReason.current } : {}) } } : {}),
        httpBaseUrl: new URL("_api/", location.origin + connection.current.sourceUrl).href,
      })),
    };
  };

  useEffect(() => {
    connection.current = initialConnection;
  }, [initialConnection]);

  useEffect(() => {
    callbacks.current = { onReady, onCompose, onInvalidated, onDetails, onOpenTarget };
  }, [onReady, onCompose, onInvalidated, onDetails, onOpenTarget]);

  useEffect(() => { refreshHostContext.current?.(); }, [appearance, interfaceLanguage, props.dark, props.themeRevision, props.active, props.overlayOpen, props.menuOpen, props.navigation, props.refreshKey,
    props.agentId, props.sessionId, props.sessionPending, props.platform, props.presentation, props.mobileImmersive, props.projectPath]);
  useEffect(() => { deliverFiles.current?.(); }, [props.fileDeliveries]);
  useEffect(() => { updateSafeFrame(); requestAnimationFrame(() => refreshHostContext.current?.()); }, [props.presentation?.layout, showMobileControls]);
  useEffect(() => {
    if (!frame.current) return;
    const update = () => { updateSafeFrame(); requestAnimationFrame(() => refreshHostContext.current?.()); };
    const stopKeyboard = observeHostKeyboard(frame.current, update);
    const stopLayout = observeLayout(hostSurface.current ? [hostSurface.current, frame.current] : [frame.current], update);
    const fullscreenChanged = () => { setBrowserFullscreenActive(document.fullscreenElement === hostSurface.current); update(); };
    const resume = () => { if (document.visibilityState !== "hidden") eventStream.current?.abort(); update(); };
    document.addEventListener("fullscreenchange", fullscreenChanged);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    update();
    return () => {
      stopKeyboard(); stopLayout();
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
    };
  }, []);

  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    controller.current = abort;
    const signal = abort.signal;
    let recoveryTask: Promise<boolean> | undefined;
    let invalidated = false;
    let uiInitialized!: () => void;
    const uiReady = new Promise<void>(resolve => { uiInitialized = resolve; });
    let startupFailed = false;
    let eventStreamConnected = false;
    let eventStreamNeedsRefresh = false;
    let expectedInvalidation = false;
    let modelContext: Record<string, unknown> | undefined;
    let lifecycleReady = false;
    let closeRequestedSent = false;
    let runtimeTeardown: Promise<void> | undefined;
    let readyNotified = false;
    let ownBridge: AppBridge | undefined;
    let initializationTimer: ReturnType<typeof setTimeout> | undefined;
    const clearInitializationTimer = () => {
      if (initializationTimer !== undefined) clearTimeout(initializationTimer);
      initializationTimer = undefined;
    };
    let fileBridgeReady = false;
    let fileBridgeError: Error | undefined;
    const scheduledFiles = new Set<string>();
    let fileDeliveryQueue = Promise.resolve();
    const flushFileDeliveries = () => {
      const deliveries = latest.current.fileDeliveries ?? [];
      if (fileBridgeError) { for (const delivery of [...deliveries]) delivery.complete(fileBridgeError); return; }
      if (!fileBridgeReady || !bridge.current) return;
      for (const delivery of deliveries) {
        if (scheduledFiles.has(delivery.handoffId)) continue;
        scheduledFiles.add(delivery.handoffId);
        fileDeliveryQueue = fileDeliveryQueue.then(async () => {
          if (!latest.current.fileDeliveries?.includes(delivery)) return;
          try {
            const requestSignal = AbortSignal.any([signal, delivery.signal]);
            if (delivery.document) await request("platform", { action: "files", operation: "inspect", path: delivery.document.path }, requestSignal);
            await bridge.current!.request(delivery.document
              ? { method: "pinory/document-open", params: JSON.parse(JSON.stringify(delivery.document)) }
              : { method: "pinory/file-receive", params: { handoffId: delivery.handoffId } }, z.object({}), { signal: requestSignal, timeout: defaultAppCallTimeoutMs });
            delivery.complete();
          } catch (caught) {
            delivery.complete(new Error((caught as { code?: number })?.code === -32601 ? currentInterfaceText()("appCannotReceiveFiles")
              : caught instanceof Error ? caught.message : String(caught)));
          }
        }).finally(() => scheduledFiles.delete(delivery.handoffId));
      }
    };
    deliverFiles.current = flushFileDeliveries;
    let removeBackHandler: (() => void) | undefined;
    let backToken = connection.current.token;
    const bindBackHandler = () => {
      const canGoBack = getAppBackState(backToken);
      removeBackHandler?.();
      backToken = connection.current.token;
      if (canGoBack !== undefined) setAppBackState(backToken, canGoBack);
      removeBackHandler = registerAppBack(backToken, async () => {
        if (signal.aborted || !bridge.current) return false;
        return (await bridge.current.request({ method: "pinory/navigation-back", params: {} }, z.object({ handled: z.boolean() }), { timeout: 5000 })).handled;
      });
    };
    bindBackHandler();
    const runtimeLifecycle = createAppRuntimeLifecycle();
    const fail = (caught: unknown) => {
      clearInitializationTimer();
      if (signal.aborted) return;
      startupFailed = true;
      uiInitialized();
      eventStream.current?.abort();
      const failure = caught instanceof Error ? caught : new Error(String(caught));
      setStatus("failed");
      setError(failure.message);
      runtimeState.current = "failed";
      runtimeLifecycle.fail(failure);
      latest.current.onStartupError?.(failure.message);
      fileBridgeError = new Error(currentInterfaceText()("openTargetAppFailed", { detail: failure.message }));
      flushFileDeliveries();
    };
    const lifecycleTypes = ["ready", "pause", "resume", "visibilitychange", "resize", "orientationchange", "fullscreenchange", "closeRequested", "closed", "error"] as const;
    for (const type of lifecycleTypes) runtimeLifecycle.on(type, event => {
      if (latest.current.runtime && lifecycleReady && bridge.current) {
        void bridge.current.notification({ method: "pinory/notifications/lifecycle", params: event } as never)
          .catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
      }
    });
    const refresh = () => {
      const next = lifecycleContext();
      if (!["closing", "closed", "failed"].includes(runtimeState.current)) {
        const pauseReason = !next.visible ? "background" : !next.active ? "inactive" : next.obscured ? "covered" : undefined;
        runtimeState.current = pauseReason ? "paused" : "running";
        runtimePauseReason.current = pauseReason;
      }
      bridge.current?.setHostContext(hostContext() as never);
      if (lifecycleReady) runtimeLifecycle.update(next);
    };
    refreshHostContext.current = refresh;
    const requestClose = async (reason: "user" | "app") => {
      if (!latest.current.runtime || closeRequestedSent) return;
      closeRequestedSent = true;
      await runtimeLifecycle.hostEvent({ type: "closeRequested", reason });
    };
    const teardownRuntime = () => {
      if (!ownBridge) return Promise.resolve();
      if (runtimeTeardown) return runtimeTeardown;
      runtimeTeardown = (async () => {
        if (latest.current.runtime) {
          runtimeState.current = "closing";
          runtimePauseReason.current = undefined;
          refresh();
          if (!closeRequestedSent) {
            closeRequestedSent = true;
            await runtimeLifecycle.hostEvent({ type: "closeRequested", reason: "teardown" });
          }
        }
        await ownBridge?.teardownResource({}, { timeout: 1000 }).catch(() => {});
        if (latest.current.runtime) { runtimeState.current = "closed"; await runtimeLifecycle.finish(); }
      })();
      return runtimeTeardown;
    };
    closeFromHost.current = async () => {
      if (latest.current.exclusive) return;
      await exitBrowserFullscreen();
      if (!latest.current.dirty) await requestClose("user");
      latest.current.onClose?.();
      if (!latest.current.dirty) await teardownRuntime();
    };
    const chooseFile = async (mode: "open" | "save", requestSignal: AbortSignal, suggestedName?: string) => {
      await exitBrowserFullscreen();
      requestSignal.throwIfAborted();
      if (fileSignal.current) throw new Error(currentInterfaceText()("finishCurrentFileAction"));
      return new Promise<unknown>(resolve => {
        let settled = false;
        const finish = (value: unknown) => {
          if (settled) return;
          settled = true;
          requestSignal.removeEventListener("abort", onAbort);
          fileSignal.current = undefined;
          setFileRequest(undefined);
          resolve(mode === "open" && (value as { status?: string })?.status === "cancelled" ? { cancelled: true } : value);
        };
        const onAbort = () => finish({ status: "cancelled" });
        fileSignal.current = requestSignal;
        setFileRequest({ mode, suggestedName, resolve: finish });
        requestSignal.addEventListener("abort", onAbort, { once: true });
      });
    };

    const waitForRetry = (delay: number) => new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        window.removeEventListener("online", wake);
        window.removeEventListener("pageshow", wake);
        document.removeEventListener("visibilitychange", wake);
        resolve();
      };
      const wake = () => { if (document.visibilityState !== "hidden" && navigator.onLine !== false) done(); };
      if (signal.aborted) { done(); return; }
      signal.addEventListener("abort", done, { once: true });
      window.addEventListener("online", wake);
      window.addEventListener("pageshow", wake);
      document.addEventListener("visibilitychange", wake);
      if (document.visibilityState !== "hidden" && navigator.onLine !== false) timer = setTimeout(done, delay);
    });

    const invalidate = (reason: string) => {
      if (latest.current.transition || invalidated || signal.aborted) return;
      invalidated = true;
      setInvalidated(true);
      setStatus("failed");
      setError(reason);
      runtimeState.current = "failed";
      runtimeLifecycle.fail(reason);
      abort.abort();
      callbacks.current.onInvalidated?.(reason);
    };

    const recoverAppConnection = (reason?: string): Promise<boolean> => {
      if (recoveryTask) return recoveryTask;
      if (signal.aborted || latest.current.transition || invalidated) return Promise.resolve(false);
      const previous = connection.current;
      setStatus("reconnecting");
      setError(reason ?? "");
      recoveryTask = (async () => {
        let retry = 500;
        while (!signal.aborted && !latest.current.transition && !invalidated) {
          try {
            if (document.visibilityState === "hidden" || navigator.onLine === false) await waitForRetry(0);
            if (signal.aborted || latest.current.transition) return false;
            const response = await fetch("/api/apps/open", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId: latest.current.projectId, key: previous.definition.key, resumeToken: previous.resumeToken }),
              signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            });
            const value = await response.json().catch(() => ({})) as AppConnection & { error?: string };
            if (!response.ok) {
              const message = value.error ?? `HTTP ${response.status}`;
              if ([400, 404, 410].includes(response.status)) { invalidate(message); return false; }
              throw new Error(message);
            }
            const replacement = value as AppConnection;
            const release = () => { void fetch("/api/apps/close", {
              method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": replacement.token },
              body: "{}", keepalive: true, signal: AbortSignal.timeout(10_000),
            }).catch(() => {}); };
            if (signal.aborted || latest.current.transition || connection.current.token !== previous.token) { release(); return false; }
            if (replacement.definition.key !== previous.definition.key ||
              previous.revision !== undefined && replacement.revision !== previous.revision ||
              replacement.sourceUrl !== previous.sourceUrl || replacement.assetUrl !== previous.assetUrl) {
              release(); invalidate(currentInterfaceText()("appUpdateNeedsReload")); return false;
            }
            connection.current = replacement;
            bindBackHandler();
            eventStream.current?.abort();
            refresh();
            setError("");
            latest.current.onConnectionRecovered?.(previous, replacement);
            return true;
          } catch (caught) {
            if (signal.aborted || latest.current.transition || invalidated) return false;
            setError(caught instanceof Error ? caught.message : String(caught));
            await waitForRetry(Math.round(retry * (0.8 + Math.random() * 0.4)));
            retry = Math.min(retry * 2, 15_000);
          }
        }
        return false;
      })().finally(() => { recoveryTask = undefined; });
      return recoveryTask;
    };

    const request = async (route: string, body: unknown = {}, requestSignal: AbortSignal = signal, retry = true): Promise<Record<string, any>> => {
      const combined = AbortSignal.any([signal, requestSignal]);
      if (recoveryTask) await recoveryTask;
      combined.throwIfAborted();
      const token = connection.current.token;
      const response = await fetch(`/api/apps/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-pinory-app-connection": token },
        body: JSON.stringify(body),
        signal: combined,
      });
      const value = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>;
      if (!response.ok) {
        if (response.status === 410 && retry) {
          if (token === connection.current.token) await recoverAppConnection(value.error);
          // Only an explicit rejection before dispatch is safe to retry.
          if (token !== connection.current.token && value.code === "APP_CONNECTION_UNAVAILABLE") return request(route, body, combined, false);
        }
        throw new Error(value.error ?? `HTTP ${response.status}`);
      }
      return value;
    };
    fileApi.current = body => request("platform", { action: "files", ...body }, fileSignal.current);
    showLaunch.current = async action => {
      const p = latest.current;
      setLaunchDialog({ launch: await request("platform", { action: "launch", agentId: p.agentId, sessionId: p.sessionId || undefined, sessionPending: p.sessionPending === true }) as never, action });
    };

    const notify = async (event: AppHostEvent) => {
      if (event.type === "dependency-preparation") {
        setPreparation(event.preparation);
        return;
      }
      if (event.type === "agent-work") latest.current.onAgentWork?.({ ...event.work, projectId: latest.current.projectId });
      if (!bridge.current) return;
      if (event.type === "invalidated") {
        if (!latest.current.transition) void recoverAppConnection(currentInterfaceText()("reconnectingApp"));
      } else if (event.type === "notification") {
        await bridge.current.notification(event.notification as never);
      } else if (event.type === "agent-work") {
        await bridge.current.notification({ method: "pinory/notifications/agent-work", params: event.work } as never);
      } else if (event.type === "ui-call") {
        try {
          const result = await bridge.current.callTool({ name: event.name, arguments: event.arguments }, { timeout: 25_000 });
          await request("ui", { requestId: event.requestId, result }, signal);
        } catch (caught) {
          await request("ui", { requestId: event.requestId, error: caught instanceof Error ? caught.message : String(caught) }, signal);
        }
      }
    };

    const publishTools = async (requestSignal: AbortSignal) => {
      let tools: unknown[] = [];
      try {
        if (bridge.current?.getAppCapabilities()?.tools) tools = (await bridge.current.listTools({}, { signal: requestSignal })).tools;
        setInterfaceError("");
      } catch (caught) {
        requestSignal.throwIfAborted();
        if ((caught as { code?: number })?.code !== -32601) throw caught;
        setInterfaceError(caught instanceof Error ? caught.message : String(caught));
      }
      requestSignal.throwIfAborted();
      await request("ui", { tools, ...(modelContext ? { context: modelContext } : {}) }, requestSignal);
    };

    const watchEvents = async () => {
      let retry = 500;
      while (!signal.aborted && !invalidated && !expectedInvalidation && !startupFailed) {
        const stream = new AbortController();
        eventStream.current = stream;
        let receivedPreparation = false;
        const streamToken = connection.current.token;
        let connectedAt: number | undefined;
        try {
          await watchAppEventChannel({
            token: connection.current.token,
            signal: AbortSignal.any([signal, stream.signal]),
            connected: async connectedSignal => {
              // The host replays the current preparation before the ready frame.
              if (!receivedPreparation) setPreparation(undefined);
              latest.current.onEventChannelReady?.(connection.current, connectedSignal);
              await uiReady;
              if (startupFailed || connectedSignal.aborted) return;
              const refreshData = eventStreamConnected || eventStreamNeedsRefresh;
              eventStreamConnected = true;
              eventStreamNeedsRefresh = false;
              connectedAt = Date.now();
              setStatus("running");
              setError("");
              // Exposing tools to the Agent must not hold the App UI in its
              // startup state or break a healthy event connection.
              void publishTools(connectedSignal).catch(caught => {
                if (!connectedSignal.aborted) setInterfaceError(caught instanceof Error ? caught.message : String(caught));
              });
              if (refreshData) void bridge.current?.notification({ method: "pinory/notifications/data-changed", params: {} } as never)
                .catch(caught => { if (!connectedSignal.aborted) setError(caught instanceof Error ? caught.message : String(caught)); });
            },
            event: event => {
              if (event.type === "dependency-preparation") receivedPreparation = true;
              if (event.type === "invalidated" && latest.current.transition) {
                expectedInvalidation = true;
                callbacks.current.onInvalidated?.(currentInterfaceText()("appUpdateNeedsReload"));
              }
              void notify(event).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
            },
          });
        } catch (caught) {
          if (signal.aborted || expectedInvalidation || latest.current.transition) return;
          eventStreamNeedsRefresh = true;
          if (caught instanceof AppEventUnavailable) {
            setStatus("reconnecting");
            await recoverAppConnection(caught.message);
          } else {
            setStatus("reconnecting");
            setError(caught instanceof Error ? caught.message : String(caught));
          }
        } finally {
          if (eventStream.current === stream) eventStream.current = undefined;
          stream.abort();
        }
        if (signal.aborted || invalidated || expectedInvalidation || startupFailed || latest.current.transition) return;
        if (connection.current.token !== streamToken) { retry = 500; continue; }
        if (connectedAt !== undefined && Date.now() - connectedAt >= 30_000) retry = 500;
        await waitForRetry(Math.round(retry * (0.8 + Math.random() * 0.4)));
        retry = Math.min(retry * 2, 15_000);
      }
    };

    const loadResource = async (startup: AppConnection["startup"]): Promise<ResourceResponse> => {
      const { connection: mode, uiSource, resourceUri } = connection.current.definition;
      if (mode !== "page" && uiSource !== "entry") {
        return request("mcp", { method: "resources/read", params: { uri: resourceUri } }) as Promise<ResourceResponse>;
      }
      const html = startup?.html ?? String((await request("platform", { action: "page" })).html ?? "");
      return { contents: [{ mimeType: "text/html;profile=mcp-app", text: html }] };
    };

    const mount = async () => {
      try {
        const startup = connection.current.startup;
        delete connection.current.startup;
        const [baseCapabilities, resource, { AppBridge, PostMessageTransport }] = await Promise.all([
          startup?.capabilities ?? request("platform", { action: "capabilities" }) as Promise<CapabilityResponse>,
          loadResource(startup),
          import("@modelcontextprotocol/ext-apps/app-bridge"),
        ]);
        signal.throwIfAborted();
        const available = browserCapabilities(baseCapabilities);
        for (const name of connection.current.definition.hostCapabilities?.required ?? []) {
          if (!available.capabilities[name].available) {
            throw new Error(currentInterfaceText()("appRequiresCapability", { name, reason: available.capabilities[name].reason ?? currentInterfaceText()("appCapabilityUnavailable") }));
          }
        }
        capabilities.current = available;

        const content = resource.contents.find(item => item.mimeType === "text/html;profile=mcp-app" && typeof item.text === "string");
        if (!content?.text || !frame.current) throw new Error(currentInterfaceText()("appUiInvalid"));

        const runtime = connection.current.definition.runtime;
        if (runtime) {
          const token = createClientId();
          const snapshot = await new Promise<AppRuntimeSnapshot>((resolve, reject) => {
            let settled = false;
            const finish = (error?: Error, value?: AppRuntimeSnapshot) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              window.removeEventListener("message", receive);
              signal.removeEventListener("abort", aborted);
              if (error) reject(error); else resolve(value!);
            };
            const receive = (event: MessageEvent) => {
              if (event.source !== frame.current?.contentWindow) return;
              const data = event.data as { type?: unknown; token?: unknown; snapshot?: unknown } | null;
              if (data?.type !== "pinory:runtime-probe" || data.token !== token) return;
              if (!isAppRuntimeSnapshot(data.snapshot)) return finish(new Error(currentInterfaceText()("appProbeInvalid")));
              finish(undefined, data.snapshot);
            };
            const aborted = () => finish(new Error(currentInterfaceText()("appStartupCancelled")));
            const timer = setTimeout(() => finish(new Error(currentInterfaceText()("appProbeTimedOut"))), 5000);
            window.addEventListener("message", receive);
            signal.addEventListener("abort", aborted, { once: true });
            frame.current!.srcdoc = renderAppRuntimeProbe(
              new URL(connection.current.assetUrl, location.origin).href,
              content._meta?.ui,
              new URL(connection.current.sourceUrl, location.origin).href,
              runtime,
              token,
            );
          });
          runtimeSnapshot.current = snapshot;
          const missing = missingRequiredRuntimeCapabilities(runtime, snapshot);
          if (missing.length) {
            frame.current.srcdoc = "<!doctype html><meta charset=\"utf-8\"><title>Runtime unavailable</title>";
            throw new Error(currentInterfaceText()("appRequiresRuntimeCapabilities", { capabilities: missing.map(({ capability, state }) => state.reason ? `${capability} (${state.reason})` : capability).join(", ") }));
          }
        }

        const nextBridge = new AppBridge(null, { name: "Pinory", version: "0.1.0" }, { message: { text: {}, resourceLink: {} }, openLinks: {}, serverTools: {}, serverResources: {}, updateModelContext: { text: {}, structuredContent: {} } }, { hostContext: hostContext() as never });
        nextBridge.onmessage = async (params, extra) => {
          const text = params.content.map(item => item.type === "text" ? item.text : item.type === "resource_link" ? item.uri : "").filter(Boolean).join("\n");
          const current = latest.current;
          const work = await request("agent", { text, agentId: current.agentId, sessionId: current.sessionId, createSession: current.sessionPending === true || !current.sessionId }, extra.mcpReq.signal);
          return { _meta: { "pinory/requestId": (work as { id?: string }).id, "pinory/sessionId": (work as { sessionId?: string }).sessionId } };
        };
        nextBridge.onreadresource = (params, extra) => request("mcp", { method: "resources/read", params }, extra.mcpReq.signal) as never;
        nextBridge.onlistresources = ((params: never, extra: { mcpReq: { signal: AbortSignal } }) => request("mcp", { method: "resources/list", params }, extra.mcpReq.signal)) as never;
        nextBridge.oncalltool = (async (params: { name: string; arguments?: Record<string, unknown> }, extra: { mcpReq: { signal: AbortSignal } }) => {
          const args = params.arguments ?? {};
          const requestSignal = AbortSignal.any([signal, extra.mcpReq.signal]);
          const result = (value: unknown) => ({ content: [], structuredContent: value });
          if (params.name === "pinory.platform.capabilities") return result(browserCapabilities(await request("platform", { action: "capabilities" }, requestSignal) as PlatformCapabilities));
          if (params.name === "pinory.runtime.capabilities") {
            if (!runtimeSnapshot.current || runtime?.contractVersion === "1.0") throw new Error(currentInterfaceText()("appRuntimeNotDeclared"));
            return result(runtimeSnapshot.current);
          }
          if (params.name === "pinory.navigation.backState") { setAppBackState(connection.current.token, args.canGoBack === true); return result({}); }
          if (params.name === "pinory.navigation.open") {
            if (!latest.current.onOpenTarget) throw new Error(currentInterfaceText()("appCannotOpenApps"));
            await latest.current.onOpenTarget(args as AppOpenTarget); return result({});
          }
          if (params.name === "pinory.navigation.agent") {
            if (!latest.current.onOpenAgent) throw new Error(currentInterfaceText()("appCannotOpenAgent"));
            await exitBrowserFullscreen();
            await latest.current.onOpenAgent(typeof args.sessionId === "string" ? args.sessionId : undefined, typeof args.agentId === "string" ? args.agentId : undefined); return result({});
          }
          if (params.name.startsWith("pinory.launch.")) {
            const p = latest.current;
            const launch = await request("platform", { action: "launch", agentId: p.agentId, sessionId: p.sessionId || undefined, sessionPending: p.sessionPending === true }, requestSignal);
            if (params.name !== "pinory.launch.get") setLaunchDialog({ launch: launch as never, action: params.name === "pinory.launch.install" ? "install" : "share" });
            return result(launch);
          }
          if (params.name === "pinory.files.openDocument" || params.name === "pinory.files.preview") {
            if (!latest.current.onOpenDocument) throw new Error(currentInterfaceText()("appCannotOpenFiles"));
            const file = await request("platform", { action: "files", operation: "inspect", path: args.path }, requestSignal);
            return result(await latest.current.onOpenDocument({ ...file, fragment: typeof args.fragment === "string" ? args.fragment : undefined,
              line: typeof args.line === "number" ? args.line : undefined, chooseApp: args.chooseApp === true,
              intent: params.name === "pinory.files.preview" ? "preview" : "open",
              sourceConnection:connection.current.token, siteEntry:typeof args.siteEntry === "string" ? args.siteEntry : undefined,
              placement: args.placement==="workspace" || args.placement==="auxiliary" ? args.placement : undefined } as AppDocumentOpen, requestSignal,
              params.name === "pinory.files.preview" && args.handler==="self" ? connection.current.definition.key : undefined));
          }
          if (params.name === "pinory.files.selectReference") return result(await chooseFile("open", requestSignal));
          if (params.name === "pinory.files.selectDestination") {
            const name = args.name;
            if (typeof name !== "string" || !name.trim() || name.length > 255 || /[/\\\x00-\x1f]/.test(name) || name === "." || name === "..")
              throw new Error(currentInterfaceText()("fileNameInvalid"));
            return result(await chooseFile("save", requestSignal, name));
          }
          if (params.name === "pinory.files.binary") return result(await request("platform", { action: "files.binary", operation: args.mode, path: args.path, version: args.version }, requestSignal));
          if (params.name === "pinory.files.stat") return result(await request("platform", { action: "files.stat", path: args.path }, requestSignal));
          if (params.name === "pinory.files.locations") return result(await request("platform", { action: "files", operation: "locations" }, requestSignal));
          if (params.name === "pinory.delivery.schedule") {
            return result(await request("platform", { action: "delivery.schedule", input: args }, requestSignal));
          }
          if (["pinory.collaboration.start", "pinory.collaboration.read", "pinory.collaboration.dispatch", "pinory.collaboration.wait", "pinory.collaboration.cancel"].includes(params.name)) {
            return result(await request("platform", { ...args, action: params.name.slice(7) }, requestSignal));
          }
          if (["pinory.activity.update", "pinory.activity.list", "pinory.activity.read", "pinory.activity.cancel"].includes(params.name)) {
            return result(await request("platform", { ...args, action: params.name.slice(7) }, requestSignal));
          }
          if (params.name === "pinory.view.compose") {
            if (typeof args.text !== "string") throw new Error("Invalid compose text");
            latest.current.onCompose?.(args.text); return { content: [] };
          }
          if (params.name === "pinory.view.close") {
            if (latest.current.exclusive) throw new Error(currentInterfaceText()("cannotCloseExclusiveApp"));
            await exitBrowserFullscreen();
            if (!latest.current.dirty) await requestClose("app");
            latest.current.onClose?.();
            if (!latest.current.dirty) await teardownRuntime();
            return { content: [] };
          }
          if (params.name === "pinory.models.list") {
            return result(await request("agent", { listProjectModels: true }, extra.mcpReq.signal));
          }
          if (params.name === "pinory.agent.start" || params.name === "pinory.agent.capture") {
            const p = latest.current;
            const capture = params.name === "pinory.agent.capture";
            const target = args.session as { mode?: string } | undefined;
            const useCurrent = !p.delivery && (p.exclusive || target?.mode === "current" || (capture && target === undefined));
            if (useCurrent && !p.sessionId) throw new Error(currentInterfaceText()("chooseTargetConversation"));
            const destination = useCurrent
              ? { agentId: p.agentId, sessionId: p.sessionId || undefined, createSession: p.sessionPending === true }
              : { session: target ?? { mode: "app", key: "default" } };
            return result(await request("agent", { ...args, session: undefined, ...destination, capture }, extra.mcpReq.signal));
          }
          if (params.name === "pinory.fileHandoff.share") {
            if (!latest.current.onShareFile) throw new Error(currentInterfaceText()("appCannotShareToApps"));
            const raw = args.file;
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid file share request");
            const file = raw as Record<string, unknown>;
            const origin = file.origin;
            if ((origin !== "project" && origin !== "outside") || typeof file.name !== "string" || file.mimeType !== undefined && typeof file.mimeType !== "string") throw new Error("Invalid file share request");
            if (origin === "project" && typeof file.path !== "string" || origin === "outside" && typeof file.contentBase64 !== "string") throw new Error("Invalid file share contents");
            await exitBrowserFullscreen();
            const targetsResult = await request("file-handoff", { action: "targets", origin }, requestSignal);
            const requestId = createClientId();
            const promptFile = { name: file.name, mimeType: typeof file.mimeType === "string" ? file.mimeType : "application/octet-stream",
              ...(typeof file.size === "number" && Number.isFinite(file.size) && file.size >= 0 ? { size: file.size } : {}) };
            const onShareFile = latest.current.onShareFile;
            if (!onShareFile) throw new Error(currentInterfaceText()("appCannotShareFiles"));
            const targetKey = await new Promise<string | null>(resolve => {
              let settled = false;
              const finish = (value: string | null) => {
                if (settled) return;
                settled = true; requestSignal.removeEventListener("abort", onAbort); resolve(value);
              };
              const onAbort = () => { latest.current.onShareFileCancel?.(requestId); finish(null); };
              if (requestSignal.aborted) { onAbort(); return; }
              requestSignal.addEventListener("abort", onAbort, { once: true });
              const downloadUrl = origin === "project" ? "/api/attachments?" + new URLSearchParams({ operation: "download", projectId: latest.current.projectId, path: String(file.path) }) : undefined;
              onShareFile({ requestId, sourceKey: connection.current.definition.key, file: promptFile, downloadUrl,
                targets: targetsResult.targets, resolve: finish });
            });
            if (!targetKey) return result({ cancelled: true });
            if (!latest.current.onOpenFileHandoff) throw new Error(currentInterfaceText()("hostCannotOpenSharedFile"));
            const handoff = await request("file-handoff", { action: "open", origin, name: file.name,
              ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
              ...(origin === "project" ? { path: file.path } : { contentBase64: file.contentBase64 }), targetKey }, requestSignal);
            const token = connection.current.token;
            try { await latest.current.onOpenFileHandoff(handoff as AppFileHandoffOpen, requestSignal); }
            finally { void fetch("/api/apps/file-handoff", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": token },
              body: JSON.stringify({ action: "release", handoffId: handoff.handoffId }), signal: AbortSignal.timeout(10_000) }).catch(() => {}); }
            return result({ cancelled: false, targetKey: handoff.targetKey, name: handoff.name, mimeType: handoff.mimeType, size: handoff.size });
          }
          if (params.name === "pinory.fileHandoff.receive") return result(await request("file-handoff", { action: "receive", ...args }, extra.mcpReq.signal));
          if (params.name === "pinory.agent.release" || params.name === "pinory.agent.reply") {
            if (typeof args.originId !== "string") throw new Error("Missing Agent origin");
            return result(await request("agent", { originId: args.originId, ...(params.name === "pinory.agent.release" ? { release: true } : { text: args.text }) }, extra.mcpReq.signal));
          }
          if (params.name === "pinory.agent.read" || params.name === "pinory.agent.cancel") {
            if (typeof args.requestId !== "string") throw new Error("Missing Agent requestId");
            const work = await request("agent", { requestId: args.requestId, cancel: params.name === "pinory.agent.cancel" }, extra.mcpReq.signal);
            return { content: [{ type: "text", text: JSON.stringify(work) }], structuredContent: work };
          }
          return await request("mcp", { method: "tools/call", params }, extra.mcpReq.signal);
        }) as never;
        nextBridge.onopenlink = async ({ url }) => {
          if (!/^(?:https?:|mailto:|tel:)/i.test(url)) return { isError: true };
          const opened = window.open("about:blank", "_blank");
          if (opened) { opened.opener = null; opened.location.href = url; }
          else setExternalLink(url);
          return {};
        };
        nextBridge.onupdatemodelcontext = async (params, extra) => {
          modelContext = params as Record<string, unknown>;
          if (!signal.aborted) latest.current.onDirty?.(Boolean((params.structuredContent as Record<string, unknown> | undefined)?.dirty));
          await request("ui", { context: params }, extra.mcpReq.signal);
          return {};
        };
        nextBridge.onerror = fail;
        nextBridge.onrequestdisplaymode = async ({ mode }) => {
          const p = latest.current;
          const available = mode === "inline" || mode === "fullscreen" && p.platform === "mobile" && p.presentation?.mobile === "mobile-immersive";
          if (available && p.onRequestDisplayMode) return { mode: await p.onRequestDisplayMode(mode as "inline" | "fullscreen") };
          return { mode: hostContext().displayMode };
        };
        nextBridge.setNotificationHandler("notifications/tools/list_changed", () => {
          void publishTools(signal).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
        });
        nextBridge.setNotificationHandler("pinory/notifications/loading", { params: z.object({ loading: z.boolean() }) }, params => {
          if (!signal.aborted) setDataLoading(params.loading);
        });
        const draftView: AppDraftView = {
          signal,
          prepare: async (params, requestSignal) => (await nextBridge.request({ method: appDraftPrepareMethod, params }, appDraftCloseReplySchema,
            { signal: requestSignal, timeout: Math.max(1, params.expiresAt - Date.now()) })).status,
          release: requestId => { if (!signal.aborted) void nextBridge.notification({ method: appDraftReleaseMethod, params: { requestId } }).catch(() => {}); },
        };
        nextBridge.setNotificationHandler(appDraftStateMethod, { params: appDraftStateSchema }, state => {
          if (!signal.aborted) latest.current.onDraft?.(connection.current.token, state, draftView);
        });
        nextBridge.oninitialized = () => {
          clearInitializationTimer();
          if (signal.aborted) return;
          fileBridgeReady = true;
          flushFileDeliveries();
          lifecycleReady = latest.current.runtime !== undefined;
          refresh();
          if (lifecycleReady) runtimeLifecycle.ready(lifecycleContext());
          if (!readyNotified) { readyNotified = true; callbacks.current.onReady?.(); }
          void nextBridge.sendToolInput({ arguments: {} }).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
          uiInitialized();
        };
        bridge.current = nextBridge;
        ownBridge = nextBridge;
        await nextBridge.connect(new PostMessageTransport(frame.current.contentWindow!, frame.current.contentWindow!));
        signal.throwIfAborted();
        if (connection.current.definition.connection !== "page") {
          // The HTML may load even when its JavaScript fails before SDK initialization.
          // Bound that wait without retrying the App or starting its backend eagerly.
          initializationTimer = setTimeout(() => {
            fail(new Error(currentInterfaceText()("appInitializationTimeout")));
            if (bridge.current === nextBridge) bridge.current = undefined;
            void nextBridge.close();
          }, 30_000);
        }
        setBlockedDialog(undefined);
        window.addEventListener("message", event => {
          if (event.source !== frame.current?.contentWindow || event.data?.type !== "pinory:blocked-dialog") return;
          const method = event.data.method;
          if (method === "prompt" || method === "confirm" || method === "alert") setBlockedDialog(method);
        }, { signal });
        const assetBase = new URL(connection.current.assetUrl, location.origin);
        servePackagedAssets(frame.current.contentWindow!, assetBase, signal);
        if (connection.current.definition.connection === "page") {
          const loaded = () => {
            uiInitialized();
            if (!signal.aborted && !readyNotified) { readyNotified = true; callbacks.current.onReady?.(); }
          };
          frame.current.addEventListener("load", loaded, { once: true, signal });
        }
        frame.current.srcdoc = renderAppResource(content.text, assetBase.href, content._meta?.ui,
          new URL(connection.current.sourceUrl, location.origin).href, runtime, { assetTransport: true, fileTransfers: !latest.current.delivery });
      } catch (caught) {
        if (!mounted.current || signal.aborted) return;
        fail(caught);
        callbacks.current.onDetails?.(caught instanceof Error ? caught.message : String(caught));
      }
    };

    void mount();
    void watchEvents();
    return () => {
      mounted.current = false;
      clearInitializationTimer();
      eventStream.current?.abort();
      abort.abort();
      uiInitialized();
      for (const delivery of [...(latest.current.fileDeliveries ?? [])]) delivery.complete(new Error(currentInterfaceText()("appClosedBeforeDelivery")));
      removeBackHandler?.();
      fileApi.current = async () => { throw new Error(currentInterfaceText()("appAlreadyClosed")); };
      deliverFiles.current = undefined;
      closeFromHost.current = undefined;
      showLaunch.current = undefined;
      refreshHostContext.current = undefined;
      void teardownRuntime().then(() => {
        ownBridge?.close();
        if (bridge.current === ownBridge) bridge.current = undefined;
      });
    };
  }, [projectId, initialConnection.instanceId]);

  return (
    <section ref={hostSurface} className={`app-host${dark ? " dark" : ""}${showMobileControls ? " mobile-app-immersive" : ""}`} style={{ width: "100%", height: "100%" }} aria-busy={Boolean(transition || !preparation?.failure && (preparation || dataLoading || status === "starting" || status === "reconnecting"))}>
      {transition ? <span className="app-host-status" role="status">{text(transition === "reload"
        ? props.discardOnReload && props.dirty ? "reloadingAppWithoutSaving" : "reloadingApp"
        : "refreshingAppView")}</span>
        : preparation?.failure && !invalidated ? <span className="app-host-error app-preparation-error" role="alert">
          {preparationFailureMessage(text, preparation.failure, preparation)}
          {(props.onRefresh || props.onReload) && <button type="button" onClick={props.onRefresh ?? props.onReload}>{text("retryAction")}</button>}
        </span>
        : preparation && status !== "failed" && !invalidated && !props.operationError ? <AppPreparationStatus preparation={preparation} />
        : status === "starting" ? <span className="app-host-status" role="status">{text("loadingApp")}</span>
        : status === "reconnecting" ? <span className="app-host-status" role="status">{text("reconnectingApp")}</span>
        : dataLoading && status !== "failed" && !error && !interfaceError && !props.operationError ? <span className="app-host-status" role="status">{text("loadingAppData")}</span>
        : error || props.operationError || interfaceError ? <span className="app-host-error" role="status">
          {props.operationError ? text("appOperationFailed") : invalidated ? text("appReloadKeepsPage") : status === "failed" ? text("appStartupFailed") : interfaceError ? text("appPartlyUnavailable") : text("appOperationFailed")}
          {(invalidated || status === "failed") && <button type="button" onClick={() => props.onReload?.()}>{text("reloadApp")}</button>}
          <button type="button" onClick={() => onDetails?.(props.operationError || error || interfaceError)}>{text("details")}</button>
        </span> : null}
      {blockedDialog && active && status === "running" && !dataLoading && !transition &&
        <div className="app-dialog-notice" role="status">
          <span>{text(blockedDialog === "prompt" ? "appPromptBlocked" : blockedDialog === "confirm" ? "appConfirmBlocked" : "appAlertBlocked")}</span>
          <button type="button" onClick={() => setBlockedDialog(undefined)}>{text("closeAction")}</button>
        </div>}
      {showImmersiveEntry && <button className="mobile-app-enter-immersive" type="button" aria-label={text("enterFullscreen")} title={text("enterFullscreen")} onClick={() => void props.onRequestDisplayMode?.("fullscreen")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4M16 4h4v4M8 20H4v-4M20 16v4h-4" /></svg></button>}
      {showMobileControls && props.menuOpen && <div className="mobile-app-host-dismiss" aria-hidden="true" onPointerDown={event => { event.stopPropagation(); props.onMenuOpen?.(false); }} />}
      {showMobileControls && <MobileAppHostControls delivery={props.delivery} exclusive={props.exclusive} agentPanel={props.agentPanel} menuOpen={props.menuOpen === true}
        browserFullscreenAvailable={browserFullscreenAvailable} browserFullscreenActive={browserFullscreenActive} busy={transition !== undefined}
        onMenuOpen={open => props.onMenuOpen?.(open)} onWorkspace={() => void props.onRequestDisplayMode?.("inline")}
        onChat={() => props.onChat?.()} onDetails={() => props.onDetails?.()} onReload={() => props.onReload?.()}
        onRefresh={() => props.onRefresh?.()} onClearSession={() => props.onClearSession?.()}
        onInstall={() => void showLaunch.current?.("install")} onBrowserFullscreen={() => void toggleBrowserFullscreen()}
        onClose={() => void closeFromHost.current?.()} />}
      {windowControls && !showMobileControls && browserFullscreenAvailable && !browserFullscreenActive && createPortal(
        <button className="topbar-icon-button" type="button" title={text("browserFullscreen")} aria-label={text("browserFullscreen")} onClick={() => void toggleBrowserFullscreen()}>
          <Maximize size={16} aria-hidden="true" />
        </button>, windowControls)}
      {!showMobileControls && browserFullscreenActive && <button className="app-exit-browser-fullscreen" type="button"
        onClick={() => void exitBrowserFullscreen()}><Minimize size={16} aria-hidden="true" />{text("exitFullscreen")}</button>}
      {fullscreenError && <span className="mobile-app-fullscreen-error" role="status">{fullscreenError}</span>}
      <iframe ref={frame} className="app-host-frame" style={frameStyle} title={props.displayName ?? initialConnection.definition.label} sandbox="allow-scripts allow-forms allow-downloads" referrerPolicy="no-referrer" />
      <AppFileDialog request={fileRequest} api={stableFileApi} />
      {externalLink && <div className="dialog-backdrop" onClick={() => setExternalLink("")}><section className="dialog" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}><header className="dialog-header"><strong>{text("openExternalLink")}</strong><button type="button" onClick={() => setExternalLink("")}>{text("closeAction")}</button></header><div className="dialog-body"><p>{text("externalLinkBlockedHint")}</p><a href={externalLink} target="_blank" rel="noopener noreferrer" onClick={() => setExternalLink("")}>{text("openLink")}</a></div></section></div>}
    </section>
  );
}
