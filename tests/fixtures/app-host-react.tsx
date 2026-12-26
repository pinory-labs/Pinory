import { createRoot } from "react-dom/client";
import { WorkspaceAppView } from "../../app/ui/react/WorkspaceAppView";
import { AppShareSheet } from "../../app/ui/react/AppShareSheet";
import type { AppConnection, AppFileDelivery, AppSharePrompt } from "../../app/shared/apps";
import "../../app/ui/styles.css";

type View = {
  id: string;
  connection: AppConnection;
  projectId: string;
  projectPath: string;
  presentation?: AppConnection["definition"]["presentation"];
  fileDeliveries?: AppFileDelivery[];
  hidden?: boolean;
  active?: boolean;
  width?: number;
  height?: number;
  platform?: "desktop" | "mobile";
  mobileImmersive?: boolean;
  overlayOpen?: boolean;
  menuOpen?: boolean;
  navigation?: Record<string, unknown>;
  ready?: boolean;
  error?: string;
  details?: string;
  compose?: string;
  dirty?: boolean;
  chatCount?: number;
  reloadCount?: number;
  closeCount?: number;
  sharePrompt?: { file: AppSharePrompt["file"]; targets: AppSharePrompt["targets"] };
  openedApp?: { targetKey: string; handoffId: string };
};

const root = createRoot(document.getElementById("root")!);
const state = { views: [] as View[], sessionId: "", theme: false, themeRevision: 0, projectPath: "" };
const lifecycleEvents = new Map<string, unknown[]>();
window.addEventListener("message", event => {
  const message = event.data;
  if (message?.source !== "capability-fixture-lifecycle" || typeof message.instanceId !== "string") return;
  const events = lifecycleEvents.get(message.instanceId) ?? [];
  events.push(message.event);
  lifecycleEvents.set(message.instanceId, events);
});
const prompts: AppSharePrompt[] = [];
function findView(id: string) {
  const view = state.views.find(view => view.connection.instanceId === id);
  if (!view) throw new Error(`App view not found: ${id}`);
  return view;
}
function settleShare(target: string | null) {
  const prompt = prompts.shift();
  prompt?.resolve(target);
  render();
}
async function open(id: string, key: string, projectPath: string): Promise<AppConnection> {
  const existing = state.views.find(view => view.projectId === id && view.connection.definition.key === key);
  if (existing) return existing.connection;
  state.projectPath = projectPath;
  const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: id, key, includeStartup: true }) });
  const connection = await response.json() as AppConnection & { error?: string };
  if (!response.ok || connection.error) throw new Error(connection.error ?? "无法打开应用");
  lifecycleEvents.set(connection.instanceId, []);
  state.views.push({ id: connection.token, connection, projectId: id, projectPath, presentation: connection.definition.presentation,
    mobileImmersive: connection.definition.presentation?.mobile === "mobile-immersive" });
  render();
  return connection;
}
async function openFileHandoff(source: View, handoff: { targetKey: string; handoffId: string }, signal: AbortSignal) {
  signal.throwIfAborted();
  const connection = await open(source.projectId, handoff.targetKey, source.projectPath);
  source.openedApp = handoff;
  await deliverFile(findView(connection.instanceId), { handoffId: handoff.handoffId }, signal);
}
async function deliverFile(target: View, file: Pick<AppFileDelivery, "handoffId" | "document">, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const complete = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      target.fileDeliveries = target.fileDeliveries?.filter(item => item.handoffId !== file.handoffId);
      render();
      if (error) reject(error); else resolve();
    };
    const onAbort = () => complete(new Error("文件交付已取消"));
    signal.addEventListener("abort", onAbort, { once: true });
    target.fileDeliveries = [...(target.fileDeliveries ?? []), { ...file, signal, complete }];
    render();
  });
}

async function release(connection: AppConnection) {
  await fetch("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token },
    body: JSON.stringify({ keepWarm: true }), keepalive: true }).catch(() => {});
}
function render() {
  root.render(<div>{state.views.map(view => <div key={view.id}
    style={{ width: "min(" + (view.width ?? 850) + "px, 100%)", height: (view.height ?? 700) + "px", display: view.hidden ? "none" : "grid" }}>
    <WorkspaceAppView projectId={view.projectId} projectPath={view.projectPath}
      tab={{ id: view.id, definition: { ...view.connection.definition, presentation: view.presentation }, connection: view.connection,
        navigation: view.navigation, fileDeliveries: view.fileDeliveries }}
      sessionId={state.sessionId} active={view.active !== false && !view.hidden}
      dark={state.theme} themeRevision={state.themeRevision} mobile={view.platform === "mobile"} mobileImmersive={view.mobileImmersive === true}
      overlayOpen={view.overlayOpen === true} menuOpen={view.menuOpen === true} dirty={view.dirty === true} refreshKey={0}
      requestDisplayMode={async mode => { view.mobileImmersive = mode === "fullscreen"; render(); return mode; }}
      onReady={() => { view.ready = true; }} onDetails={error => { view.details = error ?? ""; }}
      onInvalidated={error => { view.error = error; }} onCompose={text => { view.compose = text; }}
      onDirty={dirty => { view.dirty = dirty; }}
      onConnectionRecovered={(previous, replacement) => { view.connection = replacement; delete view.error; render(); void release(previous); }}
      onChat={() => { view.chatCount = (view.chatCount ?? 0) + 1; }}
      onReload={() => { view.reloadCount = (view.reloadCount ?? 0) + 1; }}
      onClose={() => { view.closeCount = (view.closeCount ?? 0) + 1; }}
      onMenuOpen={open => { view.menuOpen = open; render(); }}
      onShareFile={prompt => { view.sharePrompt = { file: prompt.file, targets: prompt.targets }; prompts.push(prompt); render(); }}
      onShareFileCancel={id => { const index = prompts.findIndex(prompt => prompt.requestId === id); if (index >= 0) prompts.splice(index, 1)[0]?.resolve(null); render(); }}
      openFileHandoff={(handoff, signal) => openFileHandoff(view, handoff, signal)}
    />
  </div>)}{prompts[0] && <AppShareSheet key={prompts[0].requestId} prompt={prompts[0]} onSelect={settleShare} onClose={() => settleShare(null)} />}</div>);
}
render();

(window as any).fixture = {
  state,
  setPresentation(id: string, values: Partial<View>) { Object.assign(findView(id), values); render(); },
  setTheme(dark: boolean, accent?: string) {
    state.theme = dark;
    state.themeRevision++;
    const colors = dark ? {
      "--ui-text": "#e5e7eb", "--ui-text-muted": "#9aa8bb", "--ui-surface": "#151e28", "--ui-surface-soft": "#1b2733",
      "--ui-canvas": "#151e28", "--ui-hover": "#253544", "--ui-border": "#354655", "--ui-accent": "#78a9ed",
      "--ui-accent-strong": "#9ac1f7", "--ui-accent-soft": "#213b5c", "--ui-accent-text": "#a8cbfa",
      "--ui-danger": "#fca5a5", "--ui-danger-soft": "#352027", "--ui-danger-hover": "#4c252e",
    } : {
      "--ui-text": "#1f2937", "--ui-text-muted": "#64748b", "--ui-surface": "#ffffff", "--ui-surface-soft": "#eef3f7",
      "--ui-canvas": "#f5f7fa", "--ui-hover": "#e7edf3", "--ui-border": "#d6e0e8", "--ui-accent": "#3568c6",
      "--ui-accent-strong": "#2855aa", "--ui-accent-soft": "#e9f0ff", "--ui-accent-text": "#2855aa",
      "--ui-danger": "#dc2626", "--ui-danger-soft": "#fef2f2", "--ui-danger-hover": "#fee2e2",
    };
    for (const [name, value] of Object.entries(colors)) document.documentElement.style.setProperty(name, value);
    if (accent) document.documentElement.style.setProperty("--ui-accent-text", accent);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    render();
  },
  setNavigation(id: string, navigation: Record<string, unknown>) { state.views.find(view => view.connection.instanceId === id)!.navigation = navigation; render(); },
  setOverlay(id: string, open: boolean) { state.views.find(view => view.connection.instanceId === id)!.overlayOpen = open; render(); },
  setActive(id: string, active: boolean) { state.views.find(view => view.connection.instanceId === id)!.active = active; render(); },
  setViewport(id: string, width: number, height: number) { Object.assign(findView(id), { width, height }); render(); },
  open,
  openDocument(id: string, path: string) {
    return deliverFile(findView(id), { handoffId: crypto.randomUUID(), document: { path, type: "file" } }, AbortSignal.timeout(15000));
  },
  lifecycleEvents(id: string) { return lifecycleEvents.get(id) ?? []; },
  hide(id: string, hidden: boolean) { state.views.find(view => view.connection.instanceId === id)!.hidden = hidden; render(); },
  async close(id: string) {
    const view = state.views.find(item => item.connection.instanceId === id)!;
    state.views = state.views.filter(item => item !== view);
    for (const delivery of view.fileDeliveries ?? []) delivery.complete(new Error("目标应用已关闭，文件未交付"));
    for (let index = prompts.length - 1; index >= 0; index--) if (prompts[index].sourceKey === view.connection.definition.key) prompts.splice(index, 1)[0]?.resolve(null);
    render();
    await release(view.connection);
  },
  switchProject(_id: string) {
    const previous = state.views;
    state.views = [];
    for (const delivery of previous.flatMap(view => view.fileDeliveries ?? [])) delivery.complete(new Error("项目已切换，文件未交付"));
    for (const prompt of prompts.splice(0)) prompt.resolve(null);
    render();
    for (const view of previous) void release(view.connection);
  },
};

// The verification script deliberately changes this field directly.
let currentSessionId = "";
Object.defineProperty(state, "sessionId", {
  get: () => currentSessionId,
  set: (value: string) => { currentSessionId = value; render(); },
});
