import { observable } from "mobx";
import { observer } from "mobx-react-lite";
import { createRoot } from "react-dom/client";
import {
createAppClient,
type AppHostContext,
} from "../../../extension-runtime/app-client.ts";
import Browser from "./Browser";
import { installBrowserClient } from "./client.ts";
import { language } from "./language";
import "./styles.css";
const state = observable({
  ready: false,
  dark: false,
  projectId: "",
  active: true,
});
const apply = (context: AppHostContext, theme: string) => {
  language.setHostLocale(context.locale);
  state.projectId = context.project.id;
  state.dark = theme === "dark";
  state.active = context.active;
  state.ready = true;
};
const client = createAppClient({
  name: "pinory-browser",
  init: apply,
  changed: apply,
});
installBrowserClient(client);
const Root = observer(() => (
  <main className={`app-shell${state.dark ? " dark" : ""}`}>
    {state.ready && (
      <Browser projectId={state.projectId} active={state.active} />
    )}
  </main>
));
const root = createRoot(document.getElementById("app")!);
root.render(<Root />);
window.addEventListener(
  "pagehide",
  () => {
    root.unmount();
    client.dispose();
  },
  { once: true },
);
