import { createApp, h, reactive } from "vue";
import AppHost from "../../app/ui/components/AppHost.vue";
const state = reactive({ views: [] as any[], sessionId: "", theme: false });
const app = createApp({ render: () => h("div", state.views.map(view => h("div", { key: view.connection.instanceId, style: { width: "min(850px, 100%)", height: "700px", display: view.hidden ? "none" : "block" } }, [h(AppHost, {
  connection: view.connection, projectId: view.projectId, projectPath: view.projectPath, sessionId: state.sessionId,
  active: !view.hidden, dark: state.theme, onReady: () => { view.ready = true; }, onDetails: (error: string) => { view.details = error; }, onInvalidated: (error: string) => { view.error = error; }, onCompose: (text: string) => { view.compose = text; }, onDirty: (dirty: boolean) => { view.dirty = dirty; }
})]))) });
app.mount("#root");
(window as any).fixture = {
  state,
  async open(projectId: string, key: string, projectPath: string) {
    const connection = await (await fetch('/api/apps/open', {method: 'POST', headers: {'content-type':'application/json'}, body:JSON.stringify({projectId,key})})).json();
    state.views.push({connection,projectId,projectPath,hidden:false});return connection;
  },
  hide(id: string, hidden: boolean) { state.views.find(view => view.connection.instanceId === id).hidden = hidden; },
  async close(id: string) { const i=state.views.findIndex(view=>view.connection.instanceId===id), view=state.views[i];state.views.splice(i,1);await fetch('/api/apps/close',{method:'POST',headers:{'content-type':'application/json','x-pinory-app-connection':view.connection.token},body:'{}'}); }
};
