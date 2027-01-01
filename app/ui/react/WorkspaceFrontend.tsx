import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { observer } from "mobx-react-lite";
import sdk from "../../../resources/extension-runtime/theme-sdk.js?raw";
import { themeSourceText, type WorkspaceTheme, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import type { WorkspaceView } from "../app/workspace-controller";
import { useInterfaceLanguage } from "../app/interface-language";
import { useUiText } from "../app/interface-messages";
import { agentPickerKey, type AgentPickerEntry } from "../app/agent-picker-entries";
import type { AppDefinition } from "../../shared/apps";
import { builtinWorkspaceThemes } from "../../shared/workspace-presentation";
import type { LoadWorkspaceResource } from "./useWorkspaceThemeResources";
import { ThemeViewStateContext } from "./useWorkspaceThemeData";
import { useThemeText } from "./workspace-theme-text";
import { ThemeCompositor } from "./theme-compositor";
import { workspaceSettingsKeys } from "./SettingsPageFrame";
import { workspacePageKey } from "./workspace-bindings";
import { themedSettingsAllowed, themeSurfaceOwner } from "./workspace-theme-surfaces";
import type { InspectorTab } from "./RightPanelTabs";
import type { BotDirectory } from "./useBotDirectory";
import type { BotCard } from "../../shared/bots";
import type { useBotSessions } from "./useBotSessions";
import type { useWorkspacePersonalLayout } from "./WorkspacePersonalMenu";
import { useThemeSessions } from "./theme-sessions";
import { useThemeCapabilities } from "./theme-capabilities";
import { ThemeActionCancelled, useThemeActions } from "./ThemeActions";
import { ThemeWorkspace } from "./theme-workspace";
import { ThemeProcesses } from "./theme-processes";
import WorkspaceProcessPanel from "./WorkspaceProcessPanel";
import { ThemeDirectory } from "./theme-directory";
import type { WorkspaceSidebarProps } from "./WorkspaceSidebar";
import { ManagedBrandContext, useBrandName } from "./BrandMark";
import "./workspace-frontend.css";

export type WorkspaceNavigationModel = {
  projects: WorkspaceView["projects"]; activeProject:string; openProject:(id:string)=>Promise<boolean>;
  sessions: readonly { id:string; title:string }[]; activeSession?:string;
  applications:{ available:readonly AppDefinition[] }; openApp:(app:AppDefinition)=>Promise<boolean>;
  agents:readonly AgentPickerEntry[]; activeAgent:string; openAgent:(entry:AgentPickerEntry, session?:string|null)=>Promise<boolean>;
  removeEntry:(entry:AgentPickerEntry)=>Promise<boolean>;
  refreshWorkspace:()=>Promise<boolean>;
  botDirectory:BotDirectory; botSessions:ReturnType<typeof useBotSessions>; openBot:(bot:BotCard)=>Promise<boolean>; showAgent:()=>void;
  personal:ReturnType<typeof useWorkspacePersonalLayout>;
  inspectorTabs:InspectorTab[]; inspectorTab:string; reviewOpened:boolean;
  selectInspectorTab:(id:string)=>void; closeInspectorTab:(id:string)=>void; openApprovals:()=>void; openReviewTab:()=>void;
  showChat:()=>void; showSettings:()=>void;
  inspectorAvailable:boolean; openInspector:()=>void; showApproval:boolean;
};

const settings = workspaceSettingsKeys.map(key => ({ key, id: workspacePageKey(key) }));
const policy = (nonce: string) => `default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; worker-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:`;
const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join("");

// The embedding document's frame-src also governs navigation of its child.
// Keep this guard separate from both the trusted workbench and guest JS.
function sandboxDocument(key: string) {
  const content = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><body><script nonce="${key}">${sdk}</script>`;
  const source = content.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy(key)}">
    <meta name="referrer" content="no-referrer"><style>iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style>
    <iframe title="Pinory" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${source}"></iframe>`;
}

type Props = {
  v: WorkspaceView; navigation: WorkspaceNavigationModel;
  processes: ThemeProcesses;
  directory?: { controls: WorkspaceSidebarProps; compact: boolean; menu: "agents" | "projects"; setMenu: (menu: "agents" | "projects") => void };
  theme: WorkspaceTheme; preferences?: WorkspaceThemePreferences; colors: object;
  load: LoadWorkspaceResource; ready: () => void; fail: (transient:boolean) => void;
  visible: (ids:ReadonlySet<string>)=>void;
  dispatch: RefObject<((id: string, action?: "show" | "dismiss") => void) | undefined>;
};

/** One channel per mounted document. A replacement frame never inherits a previous session. */
class ThemePage {
  private readonly frame: HTMLIFrameElement;
  private readonly abort = new AbortController();
  private readonly compositor: ThemeCompositor;
  private readonly port: MessagePort;
  private timeout?: number;
  private readonly icons = new Map<string, string>();
  private readonly requested = new Set<string>();
  private loaded = false;
  private presented = false;
  private arranged = false;
  private confirmed = false;
  private readonly sent = new Map<string,string|undefined>();
  private readonly stable = new Map<string,unknown>();
  private period = 0;
  private messages = 0;
  private invokes = 0;

  constructor(frame: HTMLIFrameElement, stage: HTMLElement, props: Props, read: () => ReturnType<typeof pageState>) {
    this.frame = frame;
    this.compositor = new ThemeCompositor(stage,props.visible);
    const channel = new MessageChannel();
    this.port = channel.port1;
    const { signal } = this.abort;
    const focus = (target: EventTarget | null) => {
      const slot = target instanceof Element && target.closest<HTMLElement>("[data-placed]");
      if (!slot || !stage.contains(slot) || !this.presented) return;
      const placed = slot.dataset.placedView;
      const id = placed && themeSurfaceOwner(placed.startsWith("controls:") ? placed.slice("controls:".length) : placed);
      if (id && slot.dataset.appSurface) read().invoke("show", id);
      this.port.postMessage({ type:"focus", id });
    };
    stage.addEventListener("pointerdown", event => focus(event.target), { signal, capture:true });
    window.addEventListener("blur", () => {
      window.setTimeout(() => { if (!signal.aborted && document.activeElement instanceof HTMLIFrameElement) focus(document.activeElement); }, 0);
    }, { signal });
    const fail = (cause?: unknown, transient=false) => {
      if (signal.aborted) return;
      if (import.meta.env.DEV) console.warn("Theme failed",props.theme.id,cause);
      this.dispose(); props.fail(transient);
    };
    // The guest reports its geometry on animation frames, which may be
    // suspended entirely while a restored tab is in the background.
    const armTimeout = () => {
      clearTimeout(this.timeout);
      if (document.visibilityState === "visible") this.timeout = window.setTimeout(() => {
        if (document.visibilityState === "visible") fail("timeout", !this.loaded);
      }, 6500);
    };
    document.addEventListener("visibilitychange", armTimeout, { signal });
    armTimeout();
    const presentWhenReady = () => {
      if (!this.confirmed || !this.arranged || this.presented || signal.aborted) return;
      this.presented = true;
      clearTimeout(this.timeout);
      document.removeEventListener("visibilitychange", armTimeout);
      props.ready();
    };
    const web = props.theme.frontend;
    const key = nonce();
    this.port.onmessage = ({ data }) => {
      if (signal.aborted) return;
      try {
        const now = performance.now();
        if (now - this.period > 1000) { this.period = now; this.messages = this.invokes = 0; }
        if (++this.messages > 240 || !data || typeof data !== "object") return fail();
        switch (data.type) {
          case "ready":
            this.confirmed = true;
            presentWhenReady();
            break;
          case "layout":
            this.compositor.arrange(data.boxes, this.presented ? undefined : () => {
              this.arranged = true;
              presentWhenReady();
            });
            this.syncInteractionBoundary();
            break;
          case "images":
            if (!Array.isArray(data.keys) || data.keys.length > 64) return fail();
            for (const name of data.keys) {
              const url = read().artwork.get(name);
              if (!url) continue;
              this.requested.add(name);
              this.icon(name, url);
            }
            break;
          case "invoke": {
              if (typeof data.command !== "string" || typeof data.id !== "string" || data.id.length > 512) break;
              const finish = (ok:boolean,cancelled=false) => {
                if (!signal.aborted) this.port.postMessage({type:"operation",command:data.command,id:data.id,ok,cancelled});
              };
              const browse = data.command === "sessions.browse";
              if (!this.presented || this.compositor.exclusiveSurface ||
                  !browse && document.activeElement !== frame || ++this.invokes > 24)
                finish(false);
              else void read().invoke(data.command, data.id, data.options).then(ok=>finish(ok!==false),error=>finish(false,error instanceof ThemeActionCancelled));
            break;
          }
          case "release": if (typeof data.domain==="string") read().release(data.domain); break;
          case "state": if (this.presented && web.state?.includes(data.key)) read().save(data.key, data.value); break;
          default: return fail(data.type);
        }
      } catch (error) { fail(error); }
    };
    const loadText = async (path: string) => {
      const bytes = await (await props.load(path, signal)).arrayBuffer();
      return themeSourceText(path,new Uint8Array(bytes));
    };
    void Promise.all([loadText(web.html), loadText(web.script), web.style ? loadText(web.style) : "",
      Promise.all((web.images ?? []).map(async path => [path, await props.load(path, signal)] as const))])
      .then(([html, script, css, images]) => {
        if (signal.aborted) return;
        frame.onload = () => {
          const guest = frame.contentDocument?.querySelector("iframe");
          if (this.loaded || !guest?.contentWindow) return fail("navigation");
          guest.onload = () => fail("navigation");
          signal.addEventListener("abort",()=>{guest.onload=null;});
          this.loaded = true;
          const snapshot = read().snapshot;
          this.changes(snapshot);
          const measureInsets = () => ({
            x: -frame.offsetLeft, y: -frame.offsetTop,
            bottom: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-safe-bottom")) || 0,
          });
          let inset = measureInsets();
          guest.contentWindow.postMessage({ type: "pinory:theme", nonce: key, html, script, css,
            images: Object.fromEntries(images), snapshot, inset }, "*", [channel.port2]);
          const updateViewport = () => {
            this.compositor.refresh();
            this.syncInteractionBoundary();
            const next = measureInsets();
            if (next.x === inset.x && next.y === inset.y && next.bottom === inset.bottom) return;
            inset = next;
            this.port.postMessage({ type: "viewport", inset });
          };
          const viewport = new ResizeObserver(updateViewport);
          viewport.observe(stage);
          viewport.observe(frame);
          window.addEventListener("resize", updateViewport, { signal });
          signal.addEventListener("abort", () => viewport.disconnect());
          this.sync(read());
        };
        signal.addEventListener("abort", () => { frame.onload = null; channel.port2.close(); });
        // No package-controlled text enters the parent DOM or the bootstrap script.
        frame.srcdoc = sandboxDocument(key);
      }).catch(error => fail(error, error instanceof TypeError || error?.name === "TimeoutError" ||
        error?.status >= 500 || [401, 409, 429].includes(error?.status)));
  }

  private changes(snapshot:object) {
    const changed:Record<string,unknown> = {};
    for (const [key, value] of Object.entries(snapshot)) {
      if (key==="messages" || key==="colors") {
        if (this.stable.get(key)===value) continue;
        this.stable.set(key,value);
      }
      const encoded = JSON.stringify(value);
      if (this.sent.get(key) === encoded) continue;
      this.sent.set(key, encoded);
      changed[key] = value;
    }
    return changed;
  }

  sync({ snapshot, artwork, exclusiveSurface, allowSettingsContent }: ReturnType<typeof pageState>) {
    if (!this.loaded || this.abort.signal.aborted) return;
    this.compositor.presentExclusive(exclusiveSurface, allowSettingsContent);
    this.syncInteractionBoundary();
    const changes = this.changes(snapshot);
    if (Object.keys(changes).length) {
      this.port.postMessage({ type: "snapshot", changes });
      this.compositor.refresh();
    }
    for (const key of this.icons.keys()) if (!artwork.has(key)) {
      this.icons.delete(key);
      this.requested.delete(key);
      this.port.postMessage({ type: "image", key });
    }
    for (const key of this.requested) {
      const url = artwork.get(key);
      if (url) this.icon(key,url);
    }
  }

  private syncInteractionBoundary() {
    this.frame.inert = !!this.compositor.exclusiveSurface;
  }

  private icon(key:string,url:string) {
      if (this.icons.get(key) === url) return;
      this.icons.set(key, url);
      void fetch(url, { signal: this.abort.signal, redirect: "error" }).then(async response => {
        if (!response.ok) return;
        const blob = await response.blob();
        if (this.icons.get(key) === url && blob.size <= 512 * 1024 && blob.type.startsWith("image/"))
          this.port.postMessage({ type: "image", key, blob });
      }).catch(() => {});
  }

  dispatch(id: string, type: "show" | "dismiss" = "show") {
    if (this.loaded) this.port.postMessage({ type, id });
  }
  dispose() {
    clearTimeout(this.timeout);
    this.abort.abort();
    this.icons.clear();
    this.port.close();
    this.compositor.dispose();
  }
}

type State = React.ContextType<typeof ThemeViewStateContext>;

function LayoutNotice({ error }: { error: NonNullable<State>["error"] }) {
  const text = useUiText();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!error) return;
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 5000);
    return () => clearTimeout(timer);
  }, [error]);
  return error && visible ? <output className="workspace-layout-notice">{text(error)}</output> : null;
}

function pageState(props: Props, language: string, messages: Record<string,string>, state: State, text: ReturnType<typeof useUiText>,
  workspace: ThemeWorkspace, directory?: ThemeDirectory) {
  const { v, navigation: nav, theme } = props;
  const artwork = workspace.launcher.artwork;
  if (workspace.brandIcon) artwork.set("brand", workspace.brandIcon);
  const navigation = theme.frontend.navigation;
  const activeSettings = v.activeSettingsPage;
  const settingsNavigation = {
    label: text("settingsNavigation"),
    unsaved: text("unsaved"),
    dirty: !!activeSettings && v.settingsDirty,
    busy: !!v.settingsPageBusy || !!v.pendingSettingsLeave || !!v.pendingModelNavigation,
    pages: settings.map(({ key, id }) => ({
      id, label: text(key), active: id === activeSettings,
      dirty: id === "agent" ? v.promptSettingsDirty : id === "applications" ? v.fileAssociationsDirty :
        id === "permissions" ? v.executionPolicyDirty : id === activeSettings && v.settingsDirty,
      pending: id === "permissions" && (activeSettings || navigation?.includes("system")) ? v.securityPendingCount : 0,
    })),
  };
  const snapshot = {
    language, messages, colors: props.colors, mode: v.isDarkMode ? "dark" : "light", narrow: v.isMobileLayout,
    theme: theme.id, preferences: props.preferences ?? {},
    state: Object.fromEntries(Object.entries(state?.data ?? {}).filter(([key]) => theme.frontend.state?.includes(key))),
    writable: !!state?.ready, error: state?.error,
    settings: activeSettings || "", settingsRequest: v.settingsRequest, settingsNavigation,
    inspector: v.isRightPanelVisible, inspectorAvailable: nav.inspectorAvailable,
    sidebar: v.isSidebarOpen, companion: v.isChatDrawerOpen,
    preview: !!v.previews.workspace, hasPreviews: v.previews.tabs.some(item => item.placement === "workspace"),
    immersive: v.isMobileAppImmersive, standalone: v.isStandaloneNavigationVisible,
    ...workspace.snapshot(),
    directoryControls: directory?.snapshot(),
  };
  const exclusiveSurface = activeSettings
    ? hasTrustedChrome(theme) ? undefined : "settings"
    : snapshot.immersive ? v.isChatDrawerOpen ? "conversation" : snapshot.inspector ? "inspector" : "applications" : undefined;
  const allowSettingsContent = !!activeSettings && themedSettingsAllowed(activeSettings);
  return { snapshot, artwork, exclusiveSurface, allowSettingsContent,
    save(key: string, value: unknown) {
      if (state?.ready && theme.frontend.state?.includes(key)) state.set(key, value);
    },
    release:(domain?:string)=>domain === "directory-menu" ? directory?.dismiss() : workspace.release(domain),
    async invoke(command: string, id: string, options?:Record<string,unknown>) {
      if (workspace.blocked) return false;
      switch (command) {
        case "directory.menu":
        case "directory.agent":
        case "directory.session.edit":
        case "directory.session.pin":
        case "directory.session.collapse":
          return directory?.invoke(command,id,options) ?? false;
        case "sessions.append":
          return directory?.append() ?? false;
        case "session":
          if (directory && v.isSidebarOpen && directory.selectSession(id)) return true;
          return workspace.invoke(command,id,options ?? {});
        case "new":
          if (directory && v.isSidebarOpen && directory.createSession()) return true;
          return workspace.invoke(command,id,options ?? {});
        case "settings": {
          const page = settings.find(item => item.id === id);
          if (!page || settingsNavigation.busy) return false;
          await v.openSettingsPage(page.id);
          return v.activeSettingsPage===page.id;
        }
        case "show":
          if (id.startsWith("app:")) return workspace.launcher.window("select",id);
          else if (id === "applications" && (snapshot.preview || snapshot.tabs.length)) props.dispatch.current?.(id);
          else if (id === "conversation") nav.showChat();
          else if (id === "settings") nav.showSettings();
          else if (id === "inspector" && !v.isRightPanelVisible) nav.openInspector();
          else if (id === "directory" && !v.isSidebarOpen) v.toggleSidebar();
          else return false;
          break;
        case "close":
          if (id.startsWith("app:")) return workspace.launcher.window("close",id);
          else if (id === "applications") {
            if (v.previews.workspace) v.previews.close(v.previews.workspace);
            else if (v.activeAppKey) await v.closeApp(v.activeAppKey);
            else return false;
          }
          else if (id === "settings" && activeSettings && !settingsNavigation.busy) return v.closeSettingsPage();
          else if (id === "conversation" && v.isChatDrawerOpen) v.closeChatDrawer();
          else if (id === "inspector") v.closeRightPanel();
          else if (id === "directory" && v.isSidebarOpen) { directory?.dismiss(); v.toggleSidebar(); }
          else return false;
          break;
        default: return workspace.invoke(command,id,options ?? {});
      }
    },
  };
}

export function hasTrustedChrome(theme: WorkspaceTheme) {
  return Object.values(builtinWorkspaceThemes).some(item => item === theme);
}

export const WorkspaceFrontend = observer(function WorkspaceFrontend(props: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const page = useRef<ThemePage>(undefined);
  const state = useContext(ThemeViewStateContext);
  const { theme, load, dispatch } = props;
  const hostLanguage = useInterfaceLanguage();
  const language = props.preferences?.language ?? hostLanguage;
  const text = useUiText();
  const translate = useThemeText();
  const messages = useMemo(() => Object.fromEntries(Object.keys(theme.localization?.catalogs[theme.localization.defaultLanguage] ?? {})
    .map(key => [key, translate({ $text:key })])), [theme.localization, translate]);
  const scopes = theme.frontend.navigation ?? [];
  const sessions = useThemeSessions(props.v, props.navigation, scopes.includes("agents") && scopes.includes("sessions"), scopes.includes("management"));
  const owner=props.navigation.activeAgent;
  const capabilities=useThemeCapabilities(props.v,scopes.includes("capabilities") &&
    owner===agentPickerKey(props.v.agentWorkspace.activeId) ? owner : undefined);
  const actions = useThemeActions();
  const brand = useBrandName();
  const custom = useContext(ManagedBrandContext);
  const processes = props.processes;
  const processState = useSyncExternalStore(processes.subscribe, processes.getSnapshot, processes.getSnapshot);
  const workspace = new ThemeWorkspace(props.v,props.navigation,scopes,sessions,capabilities,actions,text,brand.combined,custom?.logo,processes);
  const directory = props.directory && scopes.includes("directory")
    ? new ThemeDirectory(props.v, props.navigation, props.directory, text, scopes, hasTrustedChrome(theme))
    : undefined;
  const next = pageState(props, language, messages, state, text,workspace,directory);
  const latest = useRef(next);
  const callbacks=useRef(props);
  useLayoutEffect(() => { callbacks.current=props; latest.current = next; actions.workspace.current=workspace; page.current?.sync(next); });
  useLayoutEffect(() => {
    const element = frame.current!;
    const session = new ThemePage(element, element.parentElement!, {...props,
      ready:()=>callbacks.current.ready(),fail:temporary=>callbacks.current.fail(temporary)}, () => latest.current);
    page.current = session;
    dispatch.current = (id, action) => session.dispatch(id, action);
    return () => {
      dispatch.current = undefined; page.current = undefined; session.dispose();
      actions.workspace.current=undefined;
      actions.cancel();
      latest.current.release();
    };
  }, [load, dispatch]);
  return <>
    <iframe ref={frame} className="workspace-frontend" title={text("appearance")}
      referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'" />
    {processState.open && processState.hostPanel && <WorkspaceProcessPanel state={processState}
      sessionId={props.navigation.activeSession ?? ""} mobile={props.v.isMobileLayout}
      close={() => processes.close()} toggle={id => processes.toggle(id)} stop={id => void processes.stop(id)}
      next={() => processes.next()} first={() => processes.first()}
      openExtensions={() => { void props.v.openSettingsPage(workspacePageKey("extensions")); }}/>}
    <LayoutNotice error={state?.error} />
    {actions.dialog}
  </>;
});
