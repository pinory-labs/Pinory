import { App } from "@modelcontextprotocol/ext-apps";

const mode = document.body.dataset.mode;
const app = new App({ name: "capability-fixture", version: "1.0.0" }, mode === "no-tools" ? {} : { tools: { listChanged: true } }, { autoResize: false });
let lists = 0;
let toolName = "read_view";
if (mode === "tools") {
  app.onlisttools = async () => {
    lists++;
    return { tools: [{ name: toolName, inputSchema: { type: "object" } }] };
  };
  app.oncalltool = async params => ({ content: [], structuredContent: { called: params.name } });
}
// The broken mode intentionally advertises tools without implementing them.
await app.connect();
const result = await app.callServerTool({ name: "status", arguments: {} });
const status = result.structuredContent as { status?: string } | undefined;
document.body.append("Backend read: " + String(status?.status));
(window as any).capabilityApp = {
  lists: () => lists,
  async changeTools() { toolName = "updated_view"; await app.sendToolListChanged(); },
};
