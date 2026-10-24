import { createAppClient } from "../../resources/extension-runtime/app-client.ts";

document.body.innerHTML = '<input aria-label="draft"><output></output>';
const draft = document.querySelector("input")!;
const client = createAppClient({ name: "recovery-fixture", init() {} });
client.setTools([{ name: "state", description: "Read the current draft", inputSchema: { type: "object" }, execute: () => ({ draft: draft.value }) }]);
await client.ready;
(window as any).recoveryClient = {
  marker: crypto.randomUUID(),
  context: () => client.getContext(),
  read: () => client.call("read"),
  write: () => client.call("write"),
  uncertain: () => client.call("uncertain"),
  async draft(value: string) { draft.value = value; await client.updateContext({ draft: value, dirty: true }); },
  async http() { const response = await fetch(client.httpUrl("value")); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); }
};
await (window as any).recoveryClient.http();
document.querySelector("output")!.textContent = "ready";
