import { createApp, h, reactive } from "vue";
import { createAppBridge } from "../../../app-runtime/bridge.ts";
import { installFilesBridge } from "./client.ts";
import Files from "./Files.vue";
import "./styles.css";

const state = reactive({ ready: false, dark: false, active: true, refresh: 0, projectId: "", projectPath: "", navigation: undefined as { path: string; type: "file" | "folder"; revision: number } | undefined, image: "", config: {} as Record<string, unknown> });
const bridge = createAppBridge({
  init(value) { state.config = value.app.config; state.projectId = value.project.id; state.projectPath = value.project.path; state.navigation = value.navigation as typeof state.navigation; state.dark = value.theme === "dark"; state.active = value.active; state.ready = true; },
  event(value) {
    if (value.type === "theme") state.dark = value.theme === "dark";
    if (value.type === "visibility") state.active = value.active;
    if (value.type === "refresh") state.refresh++;
    if (value.type === "navigation") state.navigation = value.navigation as typeof state.navigation;
  }
});
installFilesBridge(bridge);
createApp({ render: () => h("main", { class: ["app-shell", { dark: state.dark }] }, state.ready ? [h(Files, {
  projectId: state.projectId, projectPath: state.projectPath, navigation: state.navigation, refreshKey: state.refresh, active: state.active, config: state.config,
  onDirty: (dirty: boolean) => { void bridge.dirty(dirty); },
  onClose: () => { void bridge.close(); },
  onReference: (entry: { path: string }) => { void bridge.compose(`@${entry.path}`); },
  onImage: (value: { src: string }) => { state.image = value.src; },
}), ...(state.image ? [h("div", { class: "files-image-overlay", onClick: () => { state.image = ""; } }, [h("button", { "aria-label": "关闭图片" }, "×"), h("img", { src: state.image, alt: "图片预览" })])] : [])] : []) }).mount("#app");
window.addEventListener("pagehide", () => bridge.dispose(), { once: true });
