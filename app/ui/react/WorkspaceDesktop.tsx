import type { AppDefinition, AppWorkspaceTab } from "../../shared/apps";
import type { WorkspaceDesktopWindows } from "./useWorkspaceDesktopWindows";
import { agentWindowId, appWindowId, settingsWindowId } from "./useWorkspaceSurfaces";
import { workspaceInteractionActions, type WorkspaceInteractionRule } from "../../../resources/extension-runtime/workspace-theme";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";
import { workspaceAppRecord, type ToggleWorkspaceAppPin } from "./workspace-theme-apps";
import { useUiText } from "../app/interface-messages";
import { useThemeText } from "./workspace-theme-text";

type Shortcut = "project" | "settings" | "pinned-apps" | "chat";

export function WorkspaceDesktopStatus({ views, project }: { views: WorkspaceViews; project: string }) {
  return views.panels.status && <header className="workspace-desktop-bar">
    <WorkspaceThemeView views={views} panel={views.panels.status} model={{ current: { key: "project", fields: { name: project } } }} />
  </header>;
}

export function WorkspaceDesktopHome({ views, shortcuts, shortcutLayout, avoid, pinnedApps, togglePin, openApp, openChat, openAgent, openSettings }: {
  views: WorkspaceViews; shortcuts: readonly Shortcut[]; shortcutLayout: "grid" | "column";
  avoid?: readonly string[];
  pinnedApps: readonly AppDefinition[]; togglePin: ToggleWorkspaceAppPin; openApp: (app: AppDefinition) => void;
  openChat: () => void; openAgent: () => void; openSettings: () => void;
}) {
  const text = useUiText();
  const translate = useThemeText();
  const panel = views.panels.shortcuts;
  if (!panel) return null;
  const items: ThemeViewRecord[] = shortcuts.flatMap(shortcut => {
    if (shortcut === "pinned-apps") return pinnedApps.map(app => workspaceAppRecord(app, openApp, text, { pin: { pinned: true, toggle: togglePin } }));
    const [name, icon, invoke] = {
      project: ["Agent", "project", openAgent],
      settings: [text("settings"), "settings", openSettings],
      chat: [text("chat"), "chat", openChat],
    }[shortcut] as [string, string, () => void];
    return [{ key: shortcut, fields: { name, label: name, icon }, invoke }];
  });
  return <div className="workspace-desktop-home" data-theme-layout-reserve={avoid?.join(" ") ?? ""}>
    <div className="workspace-desktop-shortcuts" data-shortcut-layout={shortcutLayout} role="group" aria-label={translate(panel.label)}>
      <WorkspaceThemeView views={views} panel={panel} model={{ sources: { shortcuts: items } }} />
    </div>
  </div>;
}

type TaskItem = "applications" | "conversation" | "settings" | "windows" | "inspector" | "approvals";
export function WorkspaceDesktopDock({ views, windows, mode, items, rules, tabs, previewTasks=[], apps, opening, pinnedKeys, togglePin, preferencesError, securityPending, chatTitle, chatName, agentOpen, chatDocked, chatInAuxiliary, hasAgentRail, settingsOpen, auxiliaryOpen, toggleAuxiliary, openApp, openAgent, openSettings, openApprovals, approvalEntryRef }: {
  previewTasks?: ThemeViewRecord[];
  views: WorkspaceViews; windows: WorkspaceDesktopWindows; tabs: readonly AppWorkspaceTab[]; apps: readonly AppDefinition[]; opening: string;
  pinnedKeys: ReadonlySet<string>; togglePin: ToggleWorkspaceAppPin; preferencesError: boolean;
  mode: "floating" | "bar"; items: readonly TaskItem[]; rules?: readonly WorkspaceInteractionRule[];
  securityPending: number; chatTitle: string; chatName: string; agentOpen: boolean; hasAgentRail: boolean; settingsOpen: boolean; openApp: (app: AppDefinition) => void;
  chatDocked: boolean; chatInAuxiliary: boolean; auxiliaryOpen: boolean; toggleAuxiliary: () => void;
  openAgent: () => void; openSettings: () => void; openApprovals: () => void; approvalEntryRef: (button: HTMLButtonElement | null) => void;
}) {
  const text = useUiText();
  const translate = useThemeText();
  const panel = views.panels.tasks;
  if (!panel || windows.frontMaximized) return null;
  const agent = windows.frame(agentWindowId);
  const settings = windows.frame(settingsWindowId);
  const chatFront = chatDocked ? chatInAuxiliary : agent.front;
  const activate = (front: boolean, focus: () => void, minimize: () => void) => {
    const act = workspaceInteractionActions(rules, "task.activate", { front })[0];
    if (act === "view.minimize") minimize();
    else if (act === "view.focus") focus();
  };
  const action = (front: boolean, minimized: boolean) =>
    workspaceInteractionActions(rules, "task.activate", { front })[0] === "view.minimize" ? "minimize" : minimized ? "restore" : "open";
  const conversationLabel = { minimize: "minimizeConversationName", restore: "restoreConversationName", open: "openConversationName" } as const;
  const windowLabel = { minimize: "minimizeItem", restore: "restoreItem", open: "switchAppName" } as const;
  const controls: Record<TaskItem, ThemeViewRecord[]> = {
    applications: [{ key: "launcher", fields: { type: "menu", name: text("appDirectory"), label: text("appDirectory"), icon: "apps" } }],
    conversation: hasAgentRail && !agentOpen ? [] : [{ key: "conversation", fields: {
      type: "action", kind: "conversation", name: hasAgentRail ? chatName : "Agent", icon: "chat",
      label: hasAgentRail ? text(conversationLabel[action(chatFront, agent.minimized)], { name: chatName }) : "Agent",
      note: chatTitle, active: agentOpen && chatFront, running: agentOpen,
    }, invoke: () => activate(chatFront, openAgent, agent.minimize) }],
    settings: [{ key: "settings", fields: { type: "action", kind: "settings", name: text("settings"), label: text("settings"), icon: "settings",
      active: settingsOpen && settings.front, running: settingsOpen }, invoke: () => activate(settings.front, openSettings, settings.minimize) }],
    windows: [...previewTasks,...tabs.map(tab => {
      const { front, minimized, minimize } = windows.frame(appWindowId(tab));
      return { key: tab.id, appKey: tab.definition.key, fields: { type: "action", kind: "windows", name: tab.definition.label, icon: "app",
        label: text(windowLabel[action(front, minimized)], { name: tab.definition.label }), active: front, running: true },
      invoke: () => activate(front, () => openApp(tab.definition), minimize) };
    })],
    inspector: [{ key: "inspector", fields: { type: "toggle", kind: "inspector", name: text("auxiliary"), icon: "auxiliary",
      label: text(auxiliaryOpen ? "hideAuxiliary" : "showAuxiliary"), expanded: auxiliaryOpen }, invoke: toggleAuxiliary }],
    approvals: securityPending ? [{ key: "approvals", fields: { type: "action", kind: "approvals", name: text("pendingApprovals"), icon: "bell",
      label: text("pendingApprovalsCount", { count: securityPending }), count: securityPending }, invoke: openApprovals, openButtonRef: approvalEntryRef }] : [],
  };
  return <div className="workspace-desktop-dock" data-theme-layout-region="tasks" data-dock={mode} role="group" aria-label={translate(panel.label)}>
    <WorkspaceThemeView views={views} panel={panel} model={{
      current: { key: "launcher", fields: { pending: preferencesError, note: preferencesError ? text("appPreferencesRetry") : undefined } },
      sources: { windows: items.flatMap(item => controls[item]),
        applications: apps.map(app => workspaceAppRecord(app, openApp, text, {
          disabled: opening === app.key, pin: { pinned: pinnedKeys.has(app.key), toggle: togglePin },
        })),
    } }} />
  </div>;
}
