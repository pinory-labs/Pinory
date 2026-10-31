import { createApp, h, reactive } from "vue";
import { createAppClient, type AppHostContext } from "../../../extension-runtime/app-client.ts";
import { installBrowserClient } from "./client.ts";
import Browser from "./Browser.vue";
import "./styles.css";

const state = reactive({ ready: false, dark: false, projectId: "", active: true });
const apply = (context: AppHostContext, theme: string) => {
  state.ready = true; state.projectId = context.project.id; state.dark = theme === "dark"; state.active = context.active;
};
const client = createAppClient({ name: "pinory-browser", init: apply, changed: apply });
installBrowserClient(client);
createApp({ render: () => h("main", { class: ["app-shell", { dark: state.dark }] },
  state.ready ? [h(Browser, { projectId: state.projectId, active: state.active })] : []) }).mount("#app");
window.addEventListener("pagehide", () => client.dispose(), { once: true });
