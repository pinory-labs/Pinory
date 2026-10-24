import { createApp, h, reactive, ref, nextTick } from "vue";
import { createAppClient } from "../../../extension-runtime/app-client.ts";
import { installFilesClient } from "./client.ts";
import Files from "./Files.vue";
import "./styles.css";
const view = ref<InstanceType<typeof Files> | null>(null);
const state = reactive({ ready: false, dark: false, active: true, refresh: 0, projectId: "", projectPath: "", navigation: undefined as { path: string; type: "file" | "folder"; revision: number } | undefined, image: "", config: {} as Record<string, unknown> });
const apply = (context: import("../../../extension-runtime/app-client.ts").AppHostContext, theme: string) => {
  state.config = context.config; state.projectId = context.project.id; state.projectPath = context.project.path;
  state.navigation = context.navigation as typeof state.navigation; state.dark = theme === "dark"; state.active = context.active; state.ready = true;
  state.refresh = context.refreshKey ?? state.refresh;
};
const client = createAppClient({ name: "pinory-files", init: apply, changed: apply, onFile: async file => {
  await nextTick();
  if (!view.value) throw new Error("文件应用尚未就绪");
  await view.value.receiveFile(file);
}, onOpenDocument: async (document, signal) => { await nextTick(); signal.throwIfAborted(); if (!view.value) throw new Error("文件应用尚未就绪"); await view.value.navigate(document); }, resourcesChanged: () => { state.refresh++; }, workChanged: work => view.value?.workChanged(work) });
installFilesClient(client);
client.setTools([
  { name: "navigate", description: "Open a file or folder in this Files view; returns after navigation applies", inputSchema: { type: "object", properties: { path: { type: "string" }, type: { enum: ["file", "folder"] } }, required: ["path", "type"] }, async execute(args) { await nextTick(); if (!view.value) throw new Error("Files view unavailable"); return view.value.navigate(args); } },
  { name: "read_view_context", description: "Read selected file, draft, revision and unsaved state", inputSchema: { type: "object" }, execute() { if (!view.value) throw new Error("Files view unavailable"); return view.value.readContext(); } },
  { name: "refresh", description: "Refresh file listing while retaining unsaved editing content", inputSchema: { type: "object" }, async execute() { if (!view.value) throw new Error("Files view unavailable"); return view.value.refresh(); } },
]);
createApp({ render: () => h("main", { class: ["app-shell", { dark: state.dark }] }, state.ready ? [h(Files, {
  ref: view, projectId: state.projectId, projectPath: state.projectPath, navigation: state.navigation, refreshKey: state.refresh, active: state.active, config: state.config,
  onDirty: (dirty: boolean) => { void client.dirty(dirty); }, onClose: () => { void client.close(); },
  onReference: (entry: { path: string }) => { void client.compose(`@${entry.path}`); }, onImage: (value: { src: string }) => { state.image = value.src; },
}), ...(state.image ? [h("div", { class: "files-image-overlay", onClick: () => { state.image = ""; } }, [h("button", { "aria-label": "关闭图片" }, "×"), h("img", { src: state.image, alt: "图片预览" })])] : [])] : []) }).mount("#app");
window.addEventListener("pagehide", () => client.dispose(), { once: true });
