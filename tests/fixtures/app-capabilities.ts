import { createAppClient, type AppHostContext, type AppRuntimeLifecycleEvent } from "../../resources/extension-runtime/app-client.ts";

const mode = document.body.dataset.mode;
let currentContext: AppHostContext | undefined;
const lifecycle: AppRuntimeLifecycleEvent[] = [];
const hostContextChanges: Record<string, unknown>[] = [];
const received: { name: string; type: string; size: number; text: string }[] = [];
let rejectFile = false;
let holdFile = false, importingFile = false;
const setContext = (context: AppHostContext) => { currentContext = context; };
const client = createAppClient({ name: "capability-fixture", uiTools: mode !== "no-tools", init: setContext, changed: setContext, onFile: mode === "broken" ? undefined : async file => {
  if (rejectFile) throw new Error("文件导入被拒绝");
  importingFile = true;
  try {
    while (holdFile) await new Promise(resolve => setTimeout(resolve, 20));
  received.push({ name: file.name, type: file.type, size: file.size, text: await file.text() });
  } finally { importingFile = false; }
}, lifecycle: async event => { lifecycle.push(event); window.parent.postMessage({ source: "capability-fixture-lifecycle", instanceId: currentContext?.instanceId, event }, "*"); if (event.type === "closeRequested") await new Promise(resolve => setTimeout(resolve, 30)); } });
const app = client.app;
app.addEventListener("hostcontextchanged", context => hostContextChanges.push(context as Record<string, unknown>));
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
  rawThemeStyleSummary: () => {
    const variables = app.getHostContext()?.styles?.variables;
    if (!variables) return undefined;
    return {
      keyCount: Object.keys(variables).length,
      definedKeys: Object.entries(variables).filter(([, value]) => typeof value === "string").map(([key]) => key).sort(),
    };
  },
  hostContextChanges: () => hostContextChanges,
  runtimeCapabilities: () => client.runtimeCapabilities(),
  lifecycle: () => lifecycle,
  received: () => received,
  rejectFile: (value: boolean) => { rejectFile = value; },
  holdFile: (value: boolean) => { holdFile = value; },
  importingFile: () => importingFile,
  fileShareApi: () => ({ shareFile: typeof client.shareFile, openFileInApp: typeof (client as any).openFileInApp,
    getFileHandoffTargets: typeof (client as any).getFileHandoffTargets }),
  async requestDisplayMode(mode: "inline" | "fullscreen") { return client.requestDisplayMode(mode); },
  async shareFixtureFile() {
    return client.shareFile({ origin: "project", path: "share.txt", name: "share.txt", mimeType: "text/plain" });
  },
  async shareBrowserFile(timeout?: number) {
    return client.shareFile(new File(["browser file contents"], "picked.txt", { type: "text/plain" }), { timeout });
  },
  async changeTools() { toolName = "updated_view"; await app.sendToolListChanged(); },
};
