import { createApp, h, reactive, ref, watch } from "vue";
import AppHost from "../../app/ui/components/AppHost.vue";
import AppShareSheet from "../../app/ui/components/AppShareSheet.vue";
import { useAppWorkspace } from "../../app/ui/app/app-workspace.ts";
import type { AppSharePrompt } from "../../app/shared/apps.ts";
import "../../app/ui/styles.css";
const testStyle = document.createElement("style");
testStyle.textContent = ".app-host{position:relative;display:grid;grid-template-rows:minmax(0,1fr);width:100%;height:100%;min-width:0;min-height:0}.app-host-frame{width:100%;height:100%;min-width:0;min-height:0;border:0}.mobile-app-host-controls,.mobile-app-fullscreen-error{position:absolute}";
document.head.append(testStyle);
const state = reactive({ views: [] as any[], sessionId: "", theme: false, projectPath: "" });
const prompts = ref<AppSharePrompt[]>([]);
const projectId = ref("test");
let workspace: ReturnType<typeof useAppWorkspace>;
function settleShare(target: string | null) { prompts.value.shift()?.resolve(target); }
const lifecycleEvents = new Map<string, any[]>();
window.addEventListener("message", event => {
  const message = event.data;
  if (message?.source !== "capability-fixture-lifecycle" || typeof message.instanceId !== "string") return;
  const events = lifecycleEvents.get(message.instanceId) ?? [];
  events.push(message.event);
  lifecycleEvents.set(message.instanceId, events);
});
const app = createApp({ setup() {
  workspace = useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} });
  watch(workspace.appTabs, tabs => {
    state.views = state.views.filter(view => tabs.some(tab => tab.id === view.tab.id));
    for (const tab of tabs) if (!state.views.some(view => view.tab.id === tab.id)) {
      lifecycleEvents.set(tab.connection!.instanceId, []);
      state.views.push({ tab, connection: tab.connection, projectId: projectId.value, projectPath: state.projectPath, presentation: tab.definition.presentation, hidden: false });
    }
  }, { flush: "sync" });
  return () => h("div", [...state.views.map(view => h("div", { key: view.connection.instanceId, style: { width: `min(${view.width ?? 850}px, 100%)`, height: `${view.height ?? 700}px`, display: view.hidden ? "none" : "block" } }, [h(AppHost, {
  connection: view.connection, projectId: view.projectId, projectPath: view.projectPath, sessionId: state.sessionId, navigation: view.navigation,
  active: view.active !== false && !view.hidden, dark: state.theme, platform: view.platform ?? "desktop", presentation: view.presentation, runtime: view.connection.definition.runtime,
  mobileImmersive: view.mobileImmersive === true, overlayOpen: view.overlayOpen === true, menuOpen: view.menuOpen === true,
  requestDisplayMode: async (mode: "inline" | "fullscreen") => { view.mobileImmersive = mode === "fullscreen"; return mode; },
  onReady: () => { view.ready = true; }, onDetails: (error?: string) => { view.details = error ?? ""; }, onInvalidated: (error: string) => { view.error = error; }, onCompose: (text: string) => { view.compose = text; }, onDirty: (dirty: boolean) => { view.dirty = dirty; },
  onChat: () => { view.chatCount = (view.chatCount ?? 0) + 1; }, onReload: () => { view.reloadCount = (view.reloadCount ?? 0) + 1; }, onClose: () => { view.closeCount = (view.closeCount ?? 0) + 1; }, onMenuOpen: (open: boolean) => { view.menuOpen = open; },
  fileDeliveries: view.tab.fileDeliveries,
  onShareFile: prompt => { view.sharePrompt = { file: prompt.file, targets: prompt.targets }; prompts.value.push(prompt); },
  onShareFileCancel: id => { const prompt = prompts.value.find(item => item.requestId === id); prompts.value = prompts.value.filter(item => item.requestId !== id); prompt?.resolve(null); },
  openFileHandoff: async (handoff, signal) => {
    const target = workspace.apps.value.find(app => app.key === handoff.targetKey);
    if (!target) throw new Error("目标应用不存在");
    await workspace.deliverFile(target, handoff.handoffId, signal);
    view.openedApp = handoff;
  }
})])), ...(prompts.value[0] ? [h(AppShareSheet, { prompt: prompts.value[0], onSelect: settleShare, onClose: () => settleShare(null) })] : [])]);
} });
app.mount("#root");
(window as any).fixture = {
  state,
  setPresentation(id: string, values: Record<string, unknown>) { Object.assign(state.views.find(view => view.connection.instanceId === id), values); },
  setNavigation(id: string, navigation: Record<string, unknown>) { state.views.find(view => view.connection.instanceId === id).navigation = navigation; },
  setOverlay(id: string, open: boolean) { state.views.find(view => view.connection.instanceId === id).overlayOpen = open; },
  setActive(id: string, active: boolean) { state.views.find(view => view.connection.instanceId === id).active = active; },
  setViewport(id: string, width: number, height: number) { Object.assign(state.views.find(view => view.connection.instanceId === id), { width, height }); },
  async open(id: string, key: string, projectPath: string) {
    state.projectPath = projectPath;
    projectId.value = id;
    await workspace.loadApps(id);
    const target = workspace.apps.value.find(app => app.key === key)!;
    if (!await workspace.openApp(target)) throw new Error(workspace.appError.value);
    const view = state.views.find(view => view.connection.definition.key === key);
    Object.assign(view, { projectPath, mobileImmersive: target.presentation?.mobile === "mobile-immersive" });
    return view.connection;
  },
  lifecycleEvents(id: string) { return lifecycleEvents.get(id) ?? []; },
  hide(id: string, hidden: boolean) { state.views.find(view => view.connection.instanceId === id).hidden = hidden; },
  async close(id: string) { const view = state.views.find(view => view.connection.instanceId === id); await workspace.closeApp(view.connection.definition.key, true); },
  switchProject(id: string) { projectId.value = id; }
};
