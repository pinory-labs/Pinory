<template>
  <section ref="hostSurface" class="app-host" :class="{ dark, 'mobile-app-immersive': showMobileControls }">
    <span v-if="transition" class="app-host-status" role="status">{{ transition === 'reload' ? '正在重载应用…' : '正在刷新界面…' }}</span>
    <span v-else-if="runtimeState === 'starting'" class="app-host-status" role="status">正在加载应用…</span>
    <span v-else-if="reconnecting" class="app-host-status" role="status">正在恢复应用连接…</span>
    <span v-else-if="error || operationError || interfaceError" class="app-host-error" role="status">{{ operationError ? '应用操作失败' : invalidated ? '应用需要重载，页面内容已保留' : interfaceError ? '应用部分功能不可用' : '应用操作失败' }} <button v-if="invalidated" type="button" @click="emit('reload')">重载应用</button><button type="button" @click="emit('details', operationError || error || interfaceError)">查看详情</button></span>
    <button v-if="showImmersiveEntry" class="mobile-app-enter-immersive" type="button" aria-label="进入全屏" title="进入全屏" @click="void enterImmersive()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4M16 4h4v4M8 20H4v-4M20 16v4h-4" /></svg>
    </button>
    <div v-if="showMobileControls && menuOpen" class="mobile-app-host-dismiss" aria-hidden="true" @pointerdown.stop="emit('menuOpen', false)"></div>
    <MobileAppHostControls v-if="showMobileControls" :exclusive="exclusive" :agent-panel="agentPanel" :menu-open="menuOpen" :browser-fullscreen-available="browserFullscreenAvailable" :browser-fullscreen-active="browserFullscreenActive" :busy="transition !== undefined" @menu-open="emit('menuOpen', $event)" @workspace="returnToWorkspace" @chat="openChat" @details="openDetails" @reload="reloadApp" @refresh="emit('refresh')" @clear-session="emit('clearSession')" @install="void showLaunch('install')" @browser-fullscreen="void toggleBrowserFullscreen()" @close="void closeAppFromHost()" />
    <span v-if="fullscreenError" class="mobile-app-fullscreen-error" role="status">{{ fullscreenError }}</span>
    <iframe ref="frame" class="app-host-frame" :style="frameStyle" :title="connection.definition.label" sandbox="allow-scripts allow-forms allow-downloads" referrerpolicy="no-referrer"></iframe>
    <AppFileDialog :request="fileRequest" :api="fileApi" />
    <DialogFrame v-if="sharedFilePanel" title="共享文件与文件夹" subtitle="把服务器原件加入参与项目；不是发送副本。" @close="finishSharedFiles"><WorkspaceAccessPanel :project-id="projectId" shares-only :initial-path="sharedFilePanel.path" /><template #footer><button type="button" @click="finishSharedFiles">完成</button></template></DialogFrame>
    <CollaborationCenter selector-only :project-id="projectId" :session-id="sessionId??''" :view="collaborationDialog?'select':null" :selection="null" @view="value=>{if(!value)cancelCollaborationSelection()}" @selection="acceptCollaborationSelection" />
    <DialogFrame v-if="externalLink" title="打开外部链接" :subtitle="externalLink" @close="externalLink = ''">
      <p>浏览器阻止了自动打开，请点击下面的链接继续。</p>
      <a :href="externalLink" target="_blank" rel="noopener noreferrer" @click="externalLink = ''">打开链接</a>
    </DialogFrame>
  </section>
</template>
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { z } from "zod/v4";
import type { AppConnection, AppHostEvent, AppPresentation, AppRuntimeDeclaration, AppSharePrompt, AppFileDelivery, AppFileHandoffOpen } from "../../shared/apps";
import { renderAppResource } from "../../shared/app-resource";
import { createAppRuntimeLifecycle, type AppRuntimeLifecycleContext, type AppRuntimeLifecycleEvent, type AppRuntimePauseReason } from "../../../resources/extension-runtime/app-runtime-lifecycle";
import MobileAppHostControls from "./MobileAppHostControls.vue";
import AppFileDialog, { type FileDialogRequest } from "./AppFileDialog.vue";
import DialogFrame from "./DialogFrame.vue";
import CollaborationCenter from "./CollaborationCenter.vue";
import WorkspaceAccessPanel from "./WorkspaceAccessPanel.vue";
import type { CollaborationSelection } from "../../shared/collaboration";
import { measureAppLayout } from "../../shared/app-layout";
import { observeHostKeyboard, readHostKeyboardState } from "../app/keyboard-state";
import { AppEventUnavailable, watchAppEventChannel } from "../app/app-events";
import { browserCapabilities, registerAppBack, appBackStates, launchDialog } from "../app/app-platform";
import { createClientId } from "../app/client-id";
import type { AppOpenTarget, PlatformCapabilities, PlatformFile } from "../../../resources/extension-runtime/platform-contract";
const props = defineProps<{ connection: AppConnection; exclusive?: boolean; agentPanel?: boolean; projectId: string; projectPath: string; sessionId?: string; sessionPending?: boolean; navigation?: Record<string, unknown>; dark?: boolean; active?: boolean; refreshKey?: number; unavailable?: boolean; operationError?: string; transition?: "refresh" | "reload"; platform?: "desktop" | "mobile"; presentation?: AppPresentation; runtime?: AppRuntimeDeclaration; mobileImmersive?: boolean; overlayOpen?: boolean; menuOpen?: boolean; dirty?: boolean; fileDeliveries?: AppFileDelivery[]; openDocument?: (file: import("../../shared/apps").AppDocumentOpen, signal: AbortSignal) => Promise<unknown>; openTarget?: (target: AppOpenTarget) => Promise<void>; openAgent?: (sessionId?: string) => Promise<void>; openFileHandoff?: (value: AppFileHandoffOpen, signal: AbortSignal) => Promise<void>; requestDisplayMode?: (mode: "inline" | "fullscreen") => Promise<"inline" | "fullscreen"> }>();
const emit = defineEmits<{ ready: []; close: []; compose: [text: string]; dirty: [value: boolean]; invalidated: [message: string]; connectionRecovered: [previous: AppConnection, replacement: AppConnection]; details: [message?: string]; agentWork: [work: Record<string, unknown>]; shareFile: [prompt: AppSharePrompt]; shareFileCancel: [requestId: string]; chat: []; reload: []; refresh: []; clearSession: []; menuOpen: [value: boolean] }>();
const frame = ref<HTMLIFrameElement | null>(null), hostSurface = ref<HTMLElement | null>(null), error = ref("");
const connection = shallowRef(props.connection);
const collaborationDialog=ref(false);
const sharedFilePanel=shallowRef<{path?:string;resolve:(value:unknown)=>void;signal:AbortSignal;abort:()=>void}>();
function finishSharedFiles(){const pending=sharedFilePanel.value;sharedFilePanel.value=undefined;if(pending){pending.signal.removeEventListener('abort',pending.abort);pending.resolve({status:'closed'});}}
function manageSharedFiles(path:string|undefined,signal:AbortSignal){if(sharedFilePanel.value)throw new Error("请先完成共享设置");signal.throwIfAborted();return new Promise(resolve=>{sharedFilePanel.value={path,resolve,signal,abort:finishSharedFiles};signal.addEventListener('abort',finishSharedFiles,{once:true});});}
onBeforeUnmount(finishSharedFiles);
let collaborationChoice: {resolve:(value:unknown)=>void;reject:(error:unknown)=>void;signal:AbortSignal;abort:()=>void}|undefined;
function cancelCollaborationSelection(){const pending=collaborationChoice;collaborationChoice=undefined;collaborationDialog.value=false;if(pending){pending.signal.removeEventListener("abort",pending.abort);pending.resolve({cancelled:true});}}
async function acceptCollaborationSelection(selection:CollaborationSelection|null){const pending=collaborationChoice;if(!pending||!selection)return;collaborationChoice=undefined;collaborationDialog.value=false;pending.signal.removeEventListener("abort",pending.abort);try{const response=await fetch('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},signal:pending.signal,body:JSON.stringify({action:'collaborationGrant',projectId:props.projectId,source:{kind:'app',id:connection.value.definition.packageId},selection})});const body=await response.json();if(!response.ok||body.error)throw new Error(body.error??"协作确认失败");pending.resolve({...body,selection});}catch(error){pending.reject(error);}}
function chooseCollaboration(signal:AbortSignal){if(collaborationChoice)throw new Error("请先完成当前协作选择");signal.throwIfAborted();collaborationDialog.value=true;return new Promise<unknown>((resolve,reject)=>{const abort=()=>{collaborationChoice=undefined;collaborationDialog.value=false;reject(signal.reason);};collaborationChoice={resolve,reject,signal,abort};signal.addEventListener('abort',abort,{once:true});});}
onBeforeUnmount(cancelCollaborationSelection);
const invalidated = ref(false), reconnecting = ref(false);
const interfaceError = ref("");
const externalLink = ref("");
const browserFullscreenActive = ref(false), fullscreenError = ref("");
const runtimeState = ref<"starting" | "running" | "paused" | "closing" | "closed" | "failed">("starting");
const runtimePauseReason = ref<AppRuntimePauseReason | undefined>();
const showMobileControls = computed(() => props.active !== false && (props.exclusive === true || props.platform === "mobile" && props.mobileImmersive === true && props.presentation?.mobile === "mobile-immersive"));
const showImmersiveEntry = computed(() => !props.exclusive && props.platform === "mobile" && props.mobileImmersive !== true && props.presentation?.mobile === "mobile-immersive" && props.active !== false && props.unavailable !== true && Boolean(props.requestDisplayMode));
const browserFullscreenAvailable = computed(() => showMobileControls.value && props.presentation?.browserFullscreen === "optional" && document.fullscreenEnabled === true && typeof hostSurface.value?.requestFullscreen === "function");
function invalidate(message: string) {
  // Reload replaces this connection by design. The old stream may report
  // invalidation while the transition is visible; that is expected work.
  if (props.transition) return;
  invalidated.value = true; reconnecting.value = false; error.value = message; runtimeState.value = "failed"; runtimeLifecycle.fail(message); controller.abort(); emit("invalidated", message);
}
const controller = new AbortController();
const capabilities = ref<PlatformCapabilities>();
const frameStyle = ref<Record<string, string>>({});
const fileRequest = shallowRef<FileDialogRequest>();
let fileSignal: AbortSignal | undefined;
const fileApi = (body: Record<string, unknown>) => api("platform", { action: "files", ...body }, fileSignal);
async function chooseFile(mode: "open" | "save", args: Record<string, unknown>, signal: AbortSignal) {
  if (fileRequest.value) throw new Error("请先完成当前文件操作");
  await exitBrowserFullscreen();
  signal.throwIfAborted();
  return new Promise<unknown>(resolve => {
    const finish = (value: unknown) => {
      signal.removeEventListener("abort", abort); fileRequest.value = undefined; fileSignal = undefined;
      resolve(mode === "open" && (value as {status?: string})?.status === "cancelled" ? { cancelled: true } : value);
    };
    const abort = () => finish({status: "cancelled"});
    fileSignal = signal;
    fileRequest.value = { mode, file: args.file as PlatformFile | undefined, accept: typeof args.accept === "string" ? args.accept : undefined, resolve: finish };
    signal.addEventListener("abort", abort, { once: true });
  });
}
let removeBackHandler: (() => void) | undefined;
async function showLaunch(action: "share" | "install") {
  const launch = await api("platform", {action: "launch", sessionId:props.sessionId || undefined, sessionPending:props.sessionPending === true});
  launchDialog.value = {launch, action};
  return launch;
}
let bridge: AppBridge | undefined, mounted = true;
let eventStreamAbort: AbortController | undefined;
let recoveryTask: Promise<boolean> | undefined;
let modelContext: Record<string, unknown> | undefined;
let backToken: string | undefined;
function waitForRetry(delay: number): Promise<void> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer); controller.signal.removeEventListener("abort", done);
      window.removeEventListener("online", wake); window.removeEventListener("pageshow", wake); document.removeEventListener("visibilitychange", wake);
      resolve();
    };
    const wake = () => { if (document.visibilityState !== "hidden" && navigator.onLine !== false) done(); };
    if (controller.signal.aborted) { done(); return; }
    controller.signal.addEventListener("abort", done, { once: true });
    window.addEventListener("online", wake); window.addEventListener("pageshow", wake); document.addEventListener("visibilitychange", wake);
    if (document.visibilityState !== "hidden" && navigator.onLine !== false) timer = setTimeout(done, delay);
  });
}
function bindBackHandler() {
  const canGoBack = backToken ? appBackStates.value[backToken] : undefined;
  removeBackHandler?.();
  backToken = connection.value.token;
  if (canGoBack !== undefined) appBackStates.value[backToken] = canGoBack;
  removeBackHandler = registerAppBack(connection.value.token, async () => {
    if (!bridge || !mounted) return false;
    return (await bridge.request({ method: "pinory/navigation-back", params: {} }, z.object({handled: z.boolean()}), {timeout: 5000})).handled;
  });
}
bindBackHandler();
watch(() => props.connection.token, () => {
  if (props.connection.token === connection.value.token) return;
  connection.value = props.connection;
  bindBackHandler();
  eventStreamAbort?.abort();
  refreshHostContext();
});
let removeHostListeners: (() => void) | undefined;
const runtimeLifecycle = createAppRuntimeLifecycle();
let closeRequestedSent = false;
let runtimeTeardown: Promise<void> | undefined;
function onFullscreenChange() {
  browserFullscreenActive.value = document.fullscreenElement === hostSurface.value;
  refreshHostContext();
}
async function exitBrowserFullscreen() {
  if (document.fullscreenElement === hostSurface.value) {
    try { await document.exitFullscreen(); }
    catch { fullscreenError.value = "无法退出浏览器全屏，请使用浏览器的退出全屏操作。"; }
  }
}
async function returnToWorkspace() {
  await exitBrowserFullscreen();
  await props.requestDisplayMode?.("inline");
}
async function openChat() { await exitBrowserFullscreen(); emit("chat"); }
async function openDetails() { await exitBrowserFullscreen(); emit("details"); }
async function reloadApp() { await exitBrowserFullscreen(); emit("reload"); }
async function requestClose(reason: "user" | "app") {
  if (!props.runtime || closeRequestedSent) return;
  closeRequestedSent = true;
  await runtimeLifecycle.hostEvent({ type: "closeRequested", reason });
}
async function closeAppFromHost() {
  if (props.exclusive) return;
  await exitBrowserFullscreen();
  if (!props.dirty) await requestClose("user");
  // Let the workspace own dirty-state confirmation. Clean Apps can be torn
  // down immediately; dirty Apps wait for the workspace confirmation.
  emit("close");
  if (!props.dirty) await teardownRuntime();
}
function teardownRuntime() {
  if (!bridge) return Promise.resolve();
  if (runtimeTeardown) return runtimeTeardown;
  runtimeTeardown = (async () => {
    if (props.runtime) {
      runtimeState.value = "closing";
      runtimePauseReason.value = undefined;
      refreshHostContext();
      if (!closeRequestedSent) {
        closeRequestedSent = true;
        await runtimeLifecycle.hostEvent({ type: "closeRequested", reason: "teardown" });
      }
    }
    await bridge!.teardownResource({}, { timeout: 1000 }).catch(() => {});
    if (props.runtime) { runtimeState.value = "closed"; await runtimeLifecycle.finish(); }
  })();
  return runtimeTeardown;
}
async function toggleBrowserFullscreen() {
  if (!browserFullscreenAvailable.value || !hostSurface.value) return;
  fullscreenError.value = "";
  try {
    if (document.fullscreenElement === hostSurface.value) await document.exitFullscreen();
    else await hostSurface.value.requestFullscreen();
  } catch {
    fullscreenError.value = "浏览器未允许全屏，应用仍可继续使用。";
  }
}
async function enterImmersive() { await props.requestDisplayMode?.("fullscreen"); }
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
function readInset(name: string) {
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}
function viewportContext() {
  const rect = frame.value?.getBoundingClientRect();
  const capsule = showMobileControls.value ? hostSurface.value?.querySelector(".mobile-app-host-capsule")?.getBoundingClientRect() : undefined;
  const visible = window.visualViewport;
  return measureAppLayout({ frame: { x: rect?.x ?? 0, y: rect?.y ?? 0, width: rect?.width ?? window.innerWidth, height: rect?.height ?? window.innerHeight },
    window: {width: window.innerWidth, height: window.innerHeight},
    safeArea: {top: readInset("--ui-safe-top"), right: readInset("--ui-safe-right"), bottom: readInset("--ui-safe-bottom"), left: readInset("--ui-safe-left")},
    capsule: capsule ? { x: capsule.x, y: capsule.y - 9, width: capsule.width, height: capsule.height + 18 } : undefined,
    visible: visible ? { x: visible.offsetLeft, y: visible.offsetTop, width: visible.width, height: visible.height } : undefined,
    keyboard: readHostKeyboardState(), dpr: window.devicePixelRatio, mode: props.presentation?.layout === "safe" ? "safe" : "immersive" });
}
function updateSafeFrame() {
  const surface = hostSurface.value?.getBoundingClientRect();
  if (!surface) return;
  if (props.presentation?.layout !== "safe") { frameStyle.value = {}; return; }
  const capsule = showMobileControls.value ? hostSurface.value?.querySelector(".mobile-app-host-capsule")?.getBoundingClientRect() : undefined;
  const left = Math.min(surface.width, Math.max(0, readInset("--ui-safe-left") - surface.x));
  const right = Math.min(surface.width - left, Math.max(0, surface.right - window.innerWidth + readInset("--ui-safe-right")));
  const top = Math.min(surface.height, Math.max(0, readInset("--ui-safe-top") - surface.y, capsule ? capsule.bottom + 9 - surface.y : 0));
  const bottom = Math.min(surface.height - top, Math.max(0, surface.bottom - window.innerHeight + readInset("--ui-safe-bottom")));
  frameStyle.value = { left: `${left}px`, top: `${top}px`, width: `calc(100% - ${left+right}px)`, height: `calc(100% - ${top+bottom}px)` };
}
function lifecycleContext(): AppRuntimeLifecycleContext {
  const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
  const obscured = props.platform === "mobile" && (props.overlayOpen === true || props.menuOpen === true);
  return { active: props.active !== false, obscured, visible, browserFullscreen: document.fullscreenElement === hostSurface.value, viewport: viewportContext() };
}
let lifecycleReady = false;
async function notifyLifecycle(event: AppRuntimeLifecycleEvent) {
  if (!props.runtime || !bridge || !lifecycleReady) return;
  try { await bridge.notification({ method: "pinory/notifications/lifecycle", params: event } as any); }
  catch (caught) { error.value = caught instanceof Error ? caught.message : String(caught); }
}
const lifecycleTypes: AppRuntimeLifecycleEvent["type"][] = ["ready", "pause", "resume", "visibilitychange", "resize", "orientationchange", "fullscreenchange", "closeRequested", "closed", "error"];
for (const type of lifecycleTypes) runtimeLifecycle.on(type, event => notifyLifecycle(event));
function pauseReasonFor(context: AppRuntimeLifecycleContext): AppRuntimePauseReason | undefined {
  if (context.visible === false) return "background";
  if (context.active === false) return "inactive";
  if (context.obscured === true) return "covered";
  return undefined;
}
function syncLifecycle() {
  if (runtimeState.value === "closing" || runtimeState.value === "closed" || runtimeState.value === "failed") return;
  const next = lifecycleContext();
  const nextReason = pauseReasonFor(next);
  if (nextReason) { runtimeState.value = "paused"; runtimePauseReason.value = nextReason; }
  else { runtimeState.value = "running"; runtimePauseReason.value = undefined; }
}
const hostContext = () => {
  const immersive = props.platform === "mobile" && props.active !== false && props.mobileImmersive === true && (props.exclusive === true || props.presentation?.mobile === "mobile-immersive");
  const displayMode = immersive ? "fullscreen" as const : "inline" as const;
  const availableDisplayModes = props.exclusive && props.platform === "mobile" ? ["fullscreen"] as ("inline" | "fullscreen")[] : props.platform === "mobile" && props.presentation?.mobile === "mobile-immersive" ? ["inline", "fullscreen"] as ("inline" | "fullscreen")[] : ["inline"] as ("inline" | "fullscreen")[];
  const context = lifecycleContext();
  const insets = context.viewport?.safeArea;
  const safeAreaInsets = insets ? { top: insets.top ?? 0, right: insets.right ?? 0, bottom: insets.bottom ?? 0, left: insets.left ?? 0 } : undefined;
  return ({ theme: props.dark ? "dark" as const : "light" as const, platform: props.platform === "mobile" ? "mobile" as const : "desktop" as const, displayMode, availableDisplayModes, locale: "zh-CN", safeAreaInsets,
  "pinory": json({ project: { id: props.projectId, path: props.projectPath }, packageId: connection.value.definition.packageId, instanceId: connection.value.instanceId,
    sessionId: props.sessionId, sessionPending: props.sessionPending === true, ...(props.exclusive ? { exclusive: { agentPanel: props.agentPanel !== false } } : {}),
    config: connection.value.definition.config.effective, active: props.active !== false, obscured: context.obscured, visible: context.visible, navigation: props.navigation, refreshKey: props.refreshKey,
    presentation: immersive ? "mobile-immersive" : "workspace", browserFullscreen: context.browserFullscreen, viewport: context.viewport, capabilities: capabilities.value,
    ...(props.runtime ? { runtime: { contractVersion: props.runtime.contractVersion, adapter: "web", capabilities: ["viewport", "pauseResume"], state: runtimeState.value, ...(runtimePauseReason.value ? { pauseReason: runtimePauseReason.value } : {}) } } : {}),
    httpBaseUrl: new URL("_api/", location.origin + connection.value.sourceUrl).href }) });
};
function refreshHostContext() {
  syncLifecycle();
  if (bridge) bridge.setHostContext(hostContext());
  if (lifecycleReady) runtimeLifecycle.update(lifecycleContext());
}
async function api(route: string, body: unknown = {}, signal?: AbortSignal, retry = true): Promise<any> {
  const requestSignal = AbortSignal.any([controller.signal, signal ?? AbortSignal.timeout(120_000)]);
  const waitForRecovery = async (task: Promise<boolean>) => {
    requestSignal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(requestSignal.reason);
      requestSignal.addEventListener("abort", abort, { once: true });
      task.then(() => { requestSignal.removeEventListener("abort", abort); resolve(); }, error => { requestSignal.removeEventListener("abort", abort); reject(error); });
    });
    requestSignal.throwIfAborted();
  };
  if (recoveryTask) await waitForRecovery(recoveryTask);
  requestSignal.throwIfAborted();
  const token = connection.value.token;
  const response = await fetch(`/api/apps/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": token }, body: JSON.stringify(body), signal: requestSignal });
  const value = await response.json();
  if (!response.ok) {
    if (response.status === 410 && retry) {
      // Only an explicit rejection before dispatch is safe to retry. A failed
      // write with an unknown outcome must never be sent twice.
      if (token === connection.value.token) await waitForRecovery(recoverAppConnection(value.error));
      if (token !== connection.value.token && value.code === "APP_CONNECTION_UNAVAILABLE") return api(route, body, requestSignal, false);
    }
    throw new Error(value.error ?? `HTTP ${response.status}`);
  }
  return value;
}
function recoverAppConnection(reason?: string): Promise<boolean> {
  if (recoveryTask) return recoveryTask;
  if (!mounted || controller.signal.aborted || props.transition || invalidated.value) return Promise.resolve(false);
  const previous = connection.value;
  reconnecting.value = true;
  error.value = reason ?? "";
  recoveryTask = (async () => {
    let retry = 500;
    while (mounted && !controller.signal.aborted && !props.transition && !invalidated.value) {
      try {
        if (document.visibilityState === "hidden" || navigator.onLine === false) await waitForRetry(0);
        if (!mounted || controller.signal.aborted || props.transition) return false;
        const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: props.projectId, key: previous.definition.key, resumeToken: previous.resumeToken }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        const value = await response.json().catch(() => ({})) as AppConnection & { error?: string };
        if (!response.ok) {
          const message = value.error ?? `HTTP ${response.status}`;
          if ([400, 404, 410].includes(response.status)) { invalidate(message); return false; }
          throw new Error(message);
        }
        const replacement = value as AppConnection;
        const release = () => { void fetch("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": replacement.token }, body: "{}", keepalive: true, signal: AbortSignal.timeout(10_000) }).catch(() => {}); };
        if (!mounted || controller.signal.aborted || props.transition || connection.value.token !== previous.token) { release(); return false; }
        if (replacement.definition.key !== previous.definition.key ||
          previous.revision !== undefined && replacement.revision !== previous.revision || replacement.sourceUrl !== previous.sourceUrl || replacement.assetUrl !== previous.assetUrl) {
          release();
          invalidate("应用已更新，请重载后继续");
          return false;
        }
        connection.value = replacement;
        bindBackHandler();
        refreshHostContext();
        eventStreamAbort?.abort();
        error.value = "";
        emit("connectionRecovered", previous, replacement);
        return true;
      } catch (caught) {
        if (!mounted || controller.signal.aborted || props.transition || invalidated.value) return false;
        error.value = caught instanceof Error ? caught.message : String(caught);
        const jitter = 0.8 + Math.random() * 0.4;
        await waitForRetry(Math.round(retry * jitter));
        retry = Math.min(retry * 2, 15_000);
      }
    }
    return false;
  })().finally(() => { recoveryTask = undefined; });
  return recoveryTask;
}
async function publishTools(signal?: AbortSignal) {
  let tools: unknown[] = [];
  try {
    if (bridge!.getAppCapabilities()?.tools) tools = (await bridge!.listTools({}, { signal })).tools;
    interfaceError.value = "";
  } catch (caught) {
    signal?.throwIfAborted();
    if ((caught as { code?: number })?.code !== -32601) throw caught;
    // A misdeclared UI interface is an App bug, not a network outage. Keep
    // backend calls/notifications working and expose the specific diagnostic.
    interfaceError.value = caught instanceof Error ? caught.message : String(caught);
  }
  signal?.throwIfAborted();
  await api("ui", { tools, ...(modelContext ? { context: modelContext } : {}) }, signal);
}
async function openSharedFile(body: Record<string, unknown>, signal: AbortSignal) {
  if (!props.openFileHandoff) throw new Error("宿主暂不支持打开分享文件");
  await exitBrowserFullscreen();
  const result = await api("file-handoff", body, signal);
  const token = connection.value.token;
  try {
    await props.openFileHandoff(result, signal);
    return result;
  } finally {
    // Use an independent request: the source may have been cancelled or closed.
    void fetch("/api/apps/file-handoff", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": token },
      body: JSON.stringify({ action: "release", handoffId: result.handoffId }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
}
const fileBridgeReady = ref(false);
const fileBridgeError = ref<Error>();
const scheduledFiles = new Set<string>();
let fileDeliveryQueue = Promise.resolve();
watch(() => [fileBridgeReady.value, props.fileDeliveries] as const, () => {
  if (fileBridgeError.value) {
    for (const delivery of [...(props.fileDeliveries ?? [])]) delivery.complete(fileBridgeError.value);
    return;
  }
  if (!fileBridgeReady.value || !bridge) return;
  for (const delivery of props.fileDeliveries ?? []) {
    if (scheduledFiles.has(delivery.handoffId)) continue;
    scheduledFiles.add(delivery.handoffId);
    fileDeliveryQueue = fileDeliveryQueue.then(async () => {
      if (!props.fileDeliveries?.includes(delivery)) return;
      try {
        const signal = AbortSignal.any([controller.signal, delivery.signal]);
        if (delivery.document) await api("platform", { action: "files", operation: "inspect", path: delivery.document.path }, signal);
        await bridge!.request(delivery.document ? { method: "pinory/document-open", params: JSON.parse(JSON.stringify(delivery.document)) } : { method: "pinory/file-receive", params: { handoffId: delivery.handoffId } }, z.object({}), { signal, timeout: 60_000 });
        delivery.complete();
      } catch (error) {
        delivery.complete(new Error((error as { code?: number })?.code === -32601 ? "此应用暂不支持接收文件，请选择其它应用" : error instanceof Error ? error.message : String(error)));
      }
    }).finally(() => scheduledFiles.delete(delivery.handoffId));
  }
}, { immediate: true });
async function consume(event: AppHostEvent) {
  if (!bridge) return;
  if (event.type === "invalidated") {
    if (!props.transition) void recoverAppConnection("正在恢复应用连接…");
    return;
  }
  if (event.type === "notification") await bridge.notification(event.notification as any);
  if (event.type === "agent-work") { emit("agentWork", { ...event.work, projectId: props.projectId }); await bridge.notification({ method: "pinory/notifications/agent-work", params: event.work } as any); }
  if (event.type === "ui-call") {
    try { await api("ui", { requestId: event.requestId, result: await bridge.callTool({ name: event.name, arguments: event.arguments }, { timeout: 25_000 }) }); }
    catch (caught) { await api("ui", { requestId: event.requestId, error: caught instanceof Error ? caught.message : String(caught) }); }
  }
}
async function watchEvents() {
  if (eventStreamStarted) return;
  eventStreamStarted = true;
  let retry = 500;
  let expectedInvalidation = false;
  while (mounted && !invalidated.value && !expectedInvalidation) {
    const stream = new AbortController();
    eventStreamAbort = stream;
    const streamToken = connection.value.token;
    let connectedAt: number | undefined;
    try {
      await watchAppEventChannel({ token: connection.value.token, signal: AbortSignal.any([controller.signal, stream.signal]),
        connected: async signal => {
          await publishTools(signal);
          // Host/view connectivity and ordinary data requests are independent
          // of the Agent's MCP transport, including while that transport retries.
          if (eventStreamConnected || eventStreamNeedsRefresh) {
            await bridge?.notification({ method: "pinory/notifications/data-changed", params: {} } as any);
          }
          eventStreamConnected = true;
          eventStreamNeedsRefresh = false;
          connectedAt = Date.now();
          signal.throwIfAborted();
          error.value = ""; reconnecting.value = false;
        }, event: event => {
          if (event.type === "invalidated" && props.transition) expectedInvalidation = true;
          void consume(event).catch(caught => { error.value = String(caught); });
        } });
    } catch (caught) {
      if (!mounted || controller.signal.aborted || expectedInvalidation || props.transition) return;
      eventStreamNeedsRefresh = true;
      if (caught instanceof AppEventUnavailable) {
        reconnecting.value = true;
        await recoverAppConnection(caught.message);
      } else {
        reconnecting.value = true; error.value = caught instanceof Error ? caught.message : String(caught);
      }
    } finally {
      if (eventStreamAbort === stream) eventStreamAbort = undefined;
      stream.abort();
    }
    if (!mounted || controller.signal.aborted || invalidated.value || expectedInvalidation || props.transition) return;
    if (connection.value.token !== streamToken) { retry = 500; continue; }
    if (connectedAt !== undefined && Date.now() - connectedAt >= 30_000) retry = 500;
    const jitter = 0.8 + Math.random() * 0.4;
    await waitForRetry(Math.round(retry * jitter));
    retry = Math.min(retry * 2, 15_000);
  }
}
let eventStreamStarted = false;
let eventStreamConnected = false;
let eventStreamNeedsRefresh = false;
async function mount() {
  const startup = new AbortController();
  const startupSignal = AbortSignal.any([controller.signal, startup.signal]);
  // Workspace state is reactive; browser/bridge boundaries need plain JSON.
  const initial = connection.value.startup ? json(connection.value.startup) as NonNullable<AppConnection["startup"]> : undefined;
  // Startup inputs belong only to this mount, never to a reconnect or refresh.
  delete connection.value.startup;
  let resource: any;
  try {
    const ready = await Promise.all([
      (initial ? Promise.resolve(initial.capabilities) : api("platform", {action: "capabilities"}, startupSignal)).then(value => {
        const available = browserCapabilities(value);
        for (const name of connection.value.definition.hostCapabilities?.required ?? []) {
          if (!available.capabilities[name].available) throw new Error(`此应用需要 ${name}：${available.capabilities[name].reason ?? "当前不可用"}`);
        }
        return available;
      }),
      connection.value.definition.connection === "page" || connection.value.definition.uiSource === "entry"
        ? (initial?.html !== undefined ? Promise.resolve({ html: initial.html }) : api("platform", {action: "page"}, startupSignal))
          .then(value => ({ contents: [{ mimeType: "text/html;profile=mcp-app", text: value.html }] }))
        : api("mcp", { method: "resources/read", params: { uri: connection.value.definition.resourceUri } }, startupSignal)
    ]);
    controller.signal.throwIfAborted();
    capabilities.value = ready[0]; resource = ready[1];
  } catch (error) { startup.abort(); throw error; }
  bridge = new AppBridge(null, { name: "Pinory", version: "0.1.0" }, { openLinks: {}, serverTools: {}, serverResources: {}, message: { text: {}, resourceLink: {} }, updateModelContext: { text: {}, structuredContent: {} } }, { hostContext: hostContext() });
  bridge.oncalltool = async (params, extra) => {
    const args = params.arguments ?? {}, signal = AbortSignal.any([controller.signal, extra.mcpReq.signal]);
    const result = (value: any) => ({content: [], structuredContent: value});
    if (params.name === "pinory.platform.capabilities") return result(browserCapabilities(await api("platform", {action:"capabilities"}, signal)));
    if (params.name === "pinory.navigation.backState") { appBackStates.value[connection.value.token] = args.canGoBack === true; return result({}); }
    if (params.name === "pinory.navigation.open") { if (!props.openTarget) throw new Error("此界面不能打开其它应用"); await props.openTarget(args as AppOpenTarget); return result({}); }
    if (params.name === "pinory.navigation.agent") { if (!props.openAgent) throw new Error("此界面不能打开 Agent"); await exitBrowserFullscreen(); await props.openAgent(typeof args.sessionId === "string" ? args.sessionId : undefined); return result({}); }
    if (params.name.startsWith("pinory.launch.")) return result(params.name === "pinory.launch.get" ? await api("platform", {action:"launch",sessionId:props.sessionId || undefined,sessionPending:props.sessionPending===true}, signal) : await showLaunch(params.name === "pinory.launch.install" ? "install" : "share"));
    if (params.name === "pinory.files.openDocument") {
      if (!props.openDocument) throw new Error("此界面不能打开文件");
      const file = await api("platform", { action: "files", operation: "inspect", path: args.path }, signal);
      return result(await props.openDocument({ ...file, fragment: typeof args.fragment === "string" ? args.fragment : undefined, line: typeof args.line === "number" ? args.line : undefined, chooseApp: args.chooseApp === true }, signal));
    }
    if (params.name === "pinory.files.save" && args.file && typeof args.file === "object" && typeof (args.file as any).path === "string") {
      const file = args.file as any;
      if (!file.version) throw new Error("保存原件需要读取时的版本；新文件请使用另存为");
      return result(await api("platform", { action: "files", operation: "save", path: file.path, contentBase64: file.contentBase64, expectedVersion: file.version }, signal));
    }
    if (["pinory.files.open", "pinory.files.save", "pinory.files.saveAs"].includes(params.name)) return result(await chooseFile(params.name === "pinory.files.open" ? "open" : "save", args, signal));
    if (params.name === "pinory.files.read") return result(await api("platform", {action:"files",operation:"read",path:args.path}, signal));
    if (params.name === "pinory.files.locations") return result(await api("platform", {action:"files",operation:"locations"}, signal));
    if (params.name === "pinory.files.manageShared") {const path=typeof args.path==='string'?args.path:undefined;if(path)await api("platform",{action:"files",operation:"inspect",path},signal);return result(await manageSharedFiles(path,signal));}
    if (params.name === "pinory.collaboration.select") return result(await chooseCollaboration(signal));
    if (["pinory.collaboration.start","pinory.collaboration.read","pinory.collaboration.dispatch","pinory.collaboration.cancel"].includes(params.name))return result(await api("platform",{...args,action:params.name.slice(7)},signal));
    if (["pinory.activity.update", "pinory.activity.list", "pinory.activity.read", "pinory.activity.cancel"].includes(params.name)) return result(await api("platform", {...args, action:params.name.slice(7)}, signal));
    if (params.name === "pinory.view.compose") { if (typeof params.arguments?.text !== "string") throw new Error("Invalid compose text"); emit("compose", params.arguments.text); return {content: []}; }
    if (params.name === "pinory.view.close") {
      if (props.exclusive) throw new Error("独占模式中不能关闭当前应用");
      await exitBrowserFullscreen();
      if (!props.dirty) await requestClose("app");
      // The host may need to show the existing unsaved-changes confirmation;
      // teardown must wait until the workspace removes this App tab.
      emit("close");
      if (!props.dirty) await teardownRuntime();
      return { content: [] };
    }
    if (params.name === "pinory.agent.start" || params.name === "pinory.agent.capture") {
      const args = params.arguments ?? {};
      const target = args.session as { mode?: string } | undefined;
      if (target?.mode === "current" && !props.sessionId) throw new Error("请先选择目标对话");
      const legacyCapture = params.name === "pinory.agent.capture" && target === undefined;
      const destination = typeof args.originId === "string" ? {} : props.exclusive || target?.mode === "current" || legacyCapture
        ? { sessionId: props.sessionId || undefined, createSession: props.sessionPending === true || (legacyCapture && !props.sessionId) }
        : { session: target ?? { mode: "app", key: "default" } };
      const origin = await api("agent", { ...args, session: undefined, ...destination, capture: params.name === "pinory.agent.capture" }, extra.mcpReq.signal);
      return { content: [], structuredContent: origin };
    }
    if (params.name === "pinory.fileHandoff.share") {
      const raw = params.arguments?.file;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid file share request");
      const file = raw as Record<string, unknown>;
      const origin = file.origin;
      if ((origin !== "project" && origin !== "outside") || typeof file.name !== "string"
        || file.mimeType !== undefined && typeof file.mimeType !== "string") throw new Error("Invalid file share request");
      if (origin === "project" && typeof file.path !== "string" || origin === "outside" && typeof file.contentBase64 !== "string") {
        throw new Error("Invalid file share contents");
      }
      await exitBrowserFullscreen();
      const signal = AbortSignal.any([controller.signal, extra.mcpReq.signal]);
      const targetsResult = await api("file-handoff", { action: "targets", origin }, signal);
      const requestId = createClientId();
      const promptFile = {
        name: file.name,
        mimeType: typeof file.mimeType === "string" ? file.mimeType : "application/octet-stream",
        ...(typeof file.size === "number" && Number.isFinite(file.size) && file.size >= 0 ? { size: file.size } : {})
      };
      const targetKey = await new Promise<string | null>(resolve => {
        let settled = false;
        const finish = (value: string | null) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onAbort = () => {
          emit("shareFileCancel", requestId);
          finish(null);
        };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener("abort", onAbort, { once: true });
        const downloadUrl = origin === "project" ? `/api/attachments?${new URLSearchParams({ operation: "download", projectId: props.projectId, path: String(file.path) })}` : undefined;
        emit("shareFile", { requestId, sourceKey: connection.value.definition.key, file: promptFile, downloadUrl,
          targets: targetsResult.targets, resolve: finish });
      });
      if (!targetKey) return { content: [], structuredContent: { cancelled: true } };
      const handoff = {
        action: "open", origin, name: file.name,
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
        ...(origin === "project" ? { path: file.path } : { contentBase64: file.contentBase64 }),
        targetKey
      };
      const result = await openSharedFile(handoff, signal);
      return { content: [], structuredContent: { cancelled: false, targetKey: result.targetKey,
        name: result.name, mimeType: result.mimeType, size: result.size } };
    }
    if (params.name === "pinory.fileHandoff.receive") {
      const result = await api("file-handoff", { action: "receive", ...params.arguments }, extra.mcpReq.signal);
      return { content: [], structuredContent: result };
    }
    if (params.name === "pinory.agent.release" || params.name === "pinory.agent.reply") {
      if (typeof params.arguments?.originId !== "string") throw new Error("Missing Agent origin");
      const work = await api("agent", { originId: params.arguments.originId, ...(params.name === "pinory.agent.release" ? { release: true } : { text: params.arguments.text }) }, extra.mcpReq.signal);
      return { content: [], structuredContent: work };
    }
    if (["pinory.agent.read", "pinory.agent.cancel"].includes(params.name)) {
      if (typeof params.arguments?.requestId !== "string") throw new Error("Missing Agent requestId");
      const work = await api("agent", { requestId: params.arguments.requestId, cancel: params.name === "pinory.agent.cancel" }, extra.mcpReq.signal);
      return { content: [{type: "text", text: JSON.stringify(work)}], structuredContent: work };
    }
    return api("mcp", { method: "tools/call", params }, extra.mcpReq.signal);
  };
  bridge.onreadresource = (params, extra) => api("mcp", { method: "resources/read", params }, extra.mcpReq.signal);
  bridge.onlistresources = (params, extra) => api("mcp", { method: "resources/list", params }, extra.mcpReq.signal);
  bridge.onupdatemodelcontext = async (params, extra) => { modelContext = params; const data = params.structuredContent as Record<string, unknown> | undefined; emit("dirty", Boolean(data?.dirty)); await api("ui", { context: params }, extra.mcpReq.signal); return {}; };
  bridge.onmessage = async (params, extra) => {
    const text = params.content.map(item => item.type === "text" ? item.text : item.type === "resource_link" ? item.uri : "").filter(Boolean).join("\n");

    const work = await api("agent", { text, sessionId: props.sessionId || undefined, createSession: props.sessionPending === true || !props.sessionId }, extra.mcpReq.signal); return { _meta: { "pinory/requestId": work.id, "pinory/sessionId": work.sessionId } };
  };
  bridge.onopenlink = async ({ url }) => {
    if (!/^(?:https?:|mailto:|tel:)/i.test(url)) return { isError: true };
    // Open a blank page first so a blocked popup can be detected. With the
    // noopener feature even a successful window.open may return null.
    const opened = window.open("about:blank", "_blank");
    if (opened) { opened.opener = null; opened.location.href = url; }
    else { await exitBrowserFullscreen(); externalLink.value = url; }
    return {};
  };
  bridge.onerror = caught => { error.value = caught.message; runtimeState.value = "failed"; runtimeLifecycle.fail(caught); };
  bridge.onrequestdisplaymode = async ({ mode }) => {
    const supportsImmersive = props.platform === "mobile" && props.presentation?.mobile === "mobile-immersive";
    const available = mode === "inline" || (mode === "fullscreen" && supportsImmersive);
    if (available && props.requestDisplayMode) return { mode: await props.requestDisplayMode(mode as "inline" | "fullscreen") };
    return { mode: hostContext().displayMode };
  };
  bridge.setNotificationHandler("notifications/tools/list_changed", () => { void publishTools().catch(caught => { error.value = String(caught); }); });
  bridge.oninitialized = () => {
    fileBridgeReady.value = true;
    lifecycleReady = props.runtime !== undefined;
    refreshHostContext();
    if (lifecycleReady) runtimeLifecycle.ready(lifecycleContext());
    emit("ready");
    void bridge!.sendToolInput({ arguments: {} }).catch(caught => { error.value = String(caught); });
    void watchEvents();
  };
  await bridge.connect(new PostMessageTransport(frame.value!.contentWindow!, frame.value!.contentWindow!));
  controller.signal.throwIfAborted();
  const content = resource.contents.find((item: any) => item.mimeType === "text/html;profile=mcp-app" && typeof item.text === "string");
  if (!content) throw new Error("MCP App UI resource is not HTML");
  frame.value!.srcdoc = renderAppResource(content.text, new URL(connection.value.assetUrl, location.origin).href, content._meta?.ui,
    new URL(connection.value.sourceUrl, location.origin).href);
  if (connection.value.definition.connection === "page") { emit("ready"); void watchEvents(); }
}
watch(() => [props.dark, props.active, props.overlayOpen, props.menuOpen, props.navigation, props.refreshKey, props.sessionId, props.sessionPending, props.platform, props.presentation, props.mobileImmersive], refreshHostContext, { deep: true });
watch(() => props.unavailable, value => { if (value && !invalidated.value && !props.transition) invalidate("应用已停用或更新"); });
watch(() => props.active, active => { if (!active) void exitBrowserFullscreen(); });
watch(() => [showMobileControls.value, props.presentation?.layout], () => { void nextTick(() => { updateSafeFrame(); void nextTick(refreshHostContext); }); });
onMounted(() => {
  const update = () => { updateSafeFrame(); void nextTick(refreshHostContext); };
  const stopKeyboard = observeHostKeyboard(frame.value!, update);
  update();
  document.addEventListener("fullscreenchange", onFullscreenChange);
  const resume = () => { if (document.visibilityState !== "hidden") eventStreamAbort?.abort(); };
  document.addEventListener("visibilitychange", resume); window.addEventListener("online", resume); window.addEventListener("pageshow", resume);
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
  if (hostSurface.value) observer?.observe(hostSurface.value);
  if (frame.value) observer?.observe(frame.value);
  removeHostListeners = () => { stopKeyboard(); observer?.disconnect(); document.removeEventListener("fullscreenchange", onFullscreenChange); document.removeEventListener("visibilitychange", resume); window.removeEventListener("online", resume); window.removeEventListener("pageshow", resume); };
  void mount().catch(caught => {
    if (!mounted || controller.signal.aborted) return;
    error.value = caught instanceof Error ? caught.message : String(caught);
    fileBridgeError.value = new Error(`目标应用打开失败：${error.value}`);
    for (const delivery of [...(props.fileDeliveries ?? [])]) delivery.complete(fileBridgeError.value);
  });
});
onBeforeUnmount(() => {
  removeBackHandler?.();
  for (const delivery of [...(props.fileDeliveries ?? [])]) delivery.complete(new Error("目标应用已关闭，文件未交付"));
  mounted = false; removeHostListeners?.(); removeHostListeners = undefined; void exitBrowserFullscreen(); controller.abort();
  if (bridge) void teardownRuntime().then(() => bridge?.close());
});
</script>
