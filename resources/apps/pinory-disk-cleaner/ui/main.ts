import { createApp, reactive, ref } from "vue";
import { createAppClient } from "../../../extension-runtime/app-client.ts";
import Cleaner from "./Cleaner.vue";
import "./styles.css";

const state = reactive({ ready: false, dark: false, active: true, refresh: 0 });
const view = ref<InstanceType<typeof Cleaner> | null>(null);
const apply = (context: import("../../../extension-runtime/app-client.ts").AppHostContext, theme: string) => { state.ready = true; state.dark = theme === "dark"; state.active = context.active; state.refresh = context.refreshKey ?? state.refresh; };
const client = createAppClient({ name: "pinory-disk-cleaner", init: apply, changed: apply, resourcesChanged: () => { state.refresh++; } });
client.setTools([
  { name: "scan", description: "Scan selected roots and return a reviewable cleanup plan", inputSchema: { type: "object", properties: { roots: { type: "array", items: { type: "string" } } }, required: ["roots"] }, async execute(args) { return client.request("cleaner", { ...args, action: "scan" }); } },
  { name: "read", description: "Read cleanup rules and plan summaries, or one page of findings by plan ID", inputSchema: { type: "object", properties: { planId: { type: "string" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 500 } } }, async execute(args) { return client.request("cleaner", { ...args, action: "read" }); } },
]);
createApp({ render: () => state.ready ? h(Cleaner, { ref: view, dark: state.dark, refreshKey: state.refresh }) : null }).mount("#app");
import { h } from "vue";
window.addEventListener("pagehide", () => client.dispose(), { once: true });
export { client };
