import { language, text } from "./language";
import { observable } from "mobx";
import { observer } from "mobx-react-lite";
import { createRoot } from "react-dom/client";
import {
createAppClient,
type AppHostContext,
} from "../../../extension-runtime/app-client.ts";
import { afterAppLayout } from "../../../extension-runtime/react-controller.tsx";
import { installFilesClient } from "./client.ts";
import Files,{ type FilesHandle } from "./Files";
import "./styles.css";

let view: FilesHandle | null = null;
const state = observable({
  ready: false,
  dark: false,
  active: true,
  refresh: 0,
  sourcesRevision: 0,
  projectId: "",
  projectPath: "",
  navigation: undefined as
    | { path: string; type: "file" | "folder"; revision: number }
    | undefined,
  image: "",
  config: {} as Record<string, unknown>,
});
const apply = (context: AppHostContext, theme: string) => {
  language.setHostLocale(context.locale);
  state.config = context.config;
  state.projectId = context.project.id;
  state.projectPath = context.project.path;
  state.navigation = context.navigation as typeof state.navigation;
  state.dark = theme === "dark";
  state.active = context.active;
  state.ready = true;
  state.refresh = context.refreshKey ?? state.refresh;
};
const client = createAppClient({
  name: "pinory-files",
  init: apply,
  changed: apply,
  onFile: async (file) => {
    await afterAppLayout();
    if (!view) throw new Error(text("filesNotReady"));
    await view.receiveFile(file);
  },
  onOpenDocument: async (document, signal) => {
    await afterAppLayout();
    signal.throwIfAborted();
    if (!view) throw new Error(text("filesNotReady"));
    await view.navigate(document);
  },
  resourcesChanged: () => {
    state.refresh++;
  },
  fileSourcesChanged: () => { state.sourcesRevision++; },
  workChanged: (work) => view?.workChanged(work),
});
installFilesClient(client);
client.setTools([
  {
    name: "navigate",
    description:
      "Open a file or folder in this Files view; returns after navigation applies",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        type: { enum: ["file", "folder"] },
      },
      required: ["path", "type"],
    },
    async execute(args) {
      await afterAppLayout();
      if (!view) throw new Error("Files view unavailable");
      return view.navigate(args);
    },
  },
  {
    name: "read_view_context",
    description: "Read selected file, draft, revision and unsaved state",
    inputSchema: { type: "object" },
    execute() {
      if (!view) throw new Error("Files view unavailable");
      return view.readContext();
    },
  },
  {
    name: "refresh",
    description: "Refresh file listing while retaining unsaved editing content",
    inputSchema: { type: "object" },
    async execute() {
      if (!view) throw new Error("Files view unavailable");
      return view.refresh();
    },
  },
]);
const attach = (handle: FilesHandle | null) => {
  view = handle;
};
const Root = observer(() => (
  <main className={`app-shell${state.dark ? " dark" : ""}`}>
    {state.ready ? (
      <>
        <Files
          ref={attach}
          projectId={state.projectId}
          projectPath={state.projectPath}
          navigation={state.navigation}
          refreshKey={state.refresh}
          sourcesRevision={state.sourcesRevision}
          active={state.active}
          config={state.config}
          onDirty={(dirty) => {
            void client.dirty(dirty);
          }}
          onClose={() => {
            void client.close();
          }}
          onReference={(entry) => {
            void client.compose(`@${entry.path}`);
          }}
          onImage={(value) => {
            state.image = value.src;
          }}
        />
        {state.image && (
          <div
            className="files-image-overlay"
            onClick={() => {
              state.image = "";
            }}
          >
            <button aria-label={text("closeImage")}>×</button>
            <img src={state.image} alt={text("imagePreview")} />
          </div>
        )}
      </>
    ) : <div className="file-workspace-status" role="status">{text("loadingList")}</div>}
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
