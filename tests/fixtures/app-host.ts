import { createApp, h, reactive } from "vue";
import AppHost from "../../app/ui/components/AppHost.vue";
const testStyle = document.createElement("style");
testStyle.textContent = ".app-host{position:relative;display:grid;grid-template-rows:minmax(0,1fr);width:100%;height:100%;min-width:0;min-height:0}.app-host-frame{width:100%;height:100%;min-width:0;min-height:0;border:0}.mobile-app-host-controls,.mobile-app-fullscreen-error{position:absolute}";
document.head.append(testStyle);
const state = reactive({ views: [] as any[], sessionId: "", theme: false });
const lifecycleEvents = new Map<string, any[]>();
window.addEventListener("message", event => {
  const message = event.data;
  if (message?.source !== "capability-fixture-lifecycle" || typeof message.instanceId !== "string") return;
  const events = lifecycleEvents.get(message.instanceId) ?? [];
  events.push(message.event);
  lifecycleEvents.set(message.instanceId, events);
});
const app = createApp({ render: () => h("div", state.views.map(view => h("div", { key: view.connection.instanceId, style: { width: `min(${view.width ?? 850}px, 100%)`, height: `${view.height ?? 700}px`, display: view.hidden ? "none" : "block" } }, [h(AppHost, {
  connection: view.connection, projectId: view.projectId, projectPath: view.projectPath, sessionId: state.sessionId,
  active: view.active !== false && !view.hidden, dark: state.theme, platform: view.platform ?? "desktop", presentation: view.presentation, runtime: view.connection.definition.runtime,
  mobileImmersive: view.mobileImmersive === true, overlayOpen: view.overlayOpen === true, menuOpen: view.menuOpen === true,
  requestDisplayMode: async (mode: "inline" | "fullscreen") => { view.mobileImmersive = mode === "fullscreen"; return mode; },
  onReady: () => { view.ready = true; }, onDetails: (error?: string) => { view.details = error ?? ""; }, onInvalidated: (error: string) => { view.error = error; }, onCompose: (text: string) => { view.compose = text; }, onDirty: (dirty: boolean) => { view.dirty = dirty; },
  onChat: () => { view.chatCount = (view.chatCount ?? 0) + 1; }, onReload: () => { view.reloadCount = (view.reloadCount ?? 0) + 1; }, onClose: () => { view.closeCount = (view.closeCount ?? 0) + 1; }, onMenuOpen: (open: boolean) => { view.menuOpen = open; }
})]))) });
app.mount("#root");
(window as any).fixture = {
  state,
  setPresentation(id: string, values: Record<string, unknown>) { Object.assign(state.views.find(view => view.connection.instanceId === id), values); },
  setOverlay(id: string, open: boolean) { state.views.find(view => view.connection.instanceId === id).overlayOpen = open; },
  setActive(id: string, active: boolean) { state.views.find(view => view.connection.instanceId === id).active = active; },
  setViewport(id: string, width: number, height: number) { Object.assign(state.views.find(view => view.connection.instanceId === id), { width, height }); },
  async open(projectId: string, key: string, projectPath: string) {
    const connection = await (await fetch('/api/apps/open', {method: 'POST', headers: {'content-type':'application/json'}, body:JSON.stringify({projectId,key})})).json();
    lifecycleEvents.set(connection.instanceId, []);
    state.views.push({connection,projectId,projectPath,presentation:connection.definition.presentation,mobileImmersive:connection.definition.presentation?.mobile === "mobile-immersive",hidden:false});return connection;
  },
  lifecycleEvents(id: string) { return lifecycleEvents.get(id) ?? []; },
  hide(id: string, hidden: boolean) { state.views.find(view => view.connection.instanceId === id).hidden = hidden; },
  async close(id: string) { const i=state.views.findIndex(view=>view.connection.instanceId===id), view=state.views[i];state.views.splice(i,1);await fetch('/api/apps/close',{method:'POST',headers:{'content-type':'application/json','x-pinory-app-connection':view.connection.token},body:'{}'}); }
};
