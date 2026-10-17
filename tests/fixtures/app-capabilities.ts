import { createAppClient, type AppHostContext, type AppRuntimeLifecycleEvent } from "../../resources/extension-runtime/app-client.ts";

const mode = document.body.dataset.mode;
let currentContext: AppHostContext | undefined;
const lifecycle: AppRuntimeLifecycleEvent[] = [];
const client = createAppClient({ name: "capability-fixture", uiTools: mode !== "no-tools", init: context => { currentContext = context; }, changed: context => { currentContext = context; }, lifecycle: async event => { lifecycle.push(event); window.parent.postMessage({ source: "capability-fixture-lifecycle", instanceId: currentContext?.instanceId, event }, "*"); if (event.type === "closeRequested") await new Promise(resolve => setTimeout(resolve, 30)); } });
const app = client.app;
let lists = 0;
let toolName = "read_view";
if (mode === "tools") {
  app.onlisttools = async () => {
    lists++;
    return { tools: [{ name: toolName, inputSchema: { type: "object" } }] };
  };
  app.oncalltool = async params => ({ content: [], structuredContent: { called: params.name } });
}
if (mode === "broken") app.removeRequestHandler("tools/list");
// The broken mode intentionally advertises tools without implementing them.
await client.ready;
const result = await client.call<{ status?: string }>("status");
document.body.append("Backend read: " + String(result?.status));
(window as any).capabilityApp = {
  lists: () => lists,
  hostContext: () => ({ ...app.getHostContext(), pinory: currentContext }),
  lifecycle: () => lifecycle,
  async requestDisplayMode(mode: "inline" | "fullscreen") { return client.requestDisplayMode(mode); },
  async changeTools() { toolName = "updated_view"; await app.sendToolListChanged(); },
};
