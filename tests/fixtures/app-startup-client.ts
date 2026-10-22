import { createAppClient } from "../../resources/extension-runtime/app-client.ts";

document.body.insertAdjacentHTML("beforeend", '<input aria-label="draft"><output>ui-ready</output>');
const draft = document.querySelector("input")!;
const client = createAppClient({ name: "startup-fixture", init() {}, resourcesChanged() { void read(); } });
async function read() {
  try {
    const result = await client.request("state", { action: "read" });
    document.querySelector("output")!.textContent = "data-ready";
    return result;
  } catch (error) { document.querySelector("output")!.textContent = "read-failed"; }
}
client.setTools([{ name: "state", description: "Read the startup draft", inputSchema: { type: "object" }, execute: () => ({ draft: draft.value }) }]);
await client.ready;
(window as any).startupClient = { marker: crypto.randomUUID(), read, agentRead: () => client.call("read"), draft: async (value: string) => {
  draft.value = value; await client.updateContext({ draft: value, dirty: true });
} };
if (document.body.dataset.source !== "no-data") void read();
