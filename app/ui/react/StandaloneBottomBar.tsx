import type { AppDefinition } from "../app/types";
import { appIconShapes } from "../../shared/app-icons";
import { ThemeToggleIcon } from "./ThemeToggleIcon";
import { useLayoutEffect, useRef } from "react";
import { observeLayout } from "../app/observe-layout";

export type StandaloneBottomBarProps = {
  apps: AppDefinition[];
  activeApp?: AppDefinition;
  activeKey: string;
  sidebarOpen: boolean;
  dark: boolean;
  showClose: boolean;
  closeLabel?: string;
  showChat: boolean;
  chatOpen: boolean;
  onOpenSidebar: () => void;
  onOpenApp: (app: AppDefinition) => void;
  onCloseApp: () => void;
  onToggleTheme: () => void;
  onOpenChat: () => void;
};

function AppIcon({ icon }: { icon?: string }) {
  const key = icon || "app";
  return <span className={`app-icon app-icon-${key}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: appIconShapes[key] || appIconShapes.app }} />
  </span>;
}

export function StandaloneBottomBar(props: StandaloneBottomBarProps) {
  const appsRail = useRef<HTMLDivElement>(null);
  const currentApp = useRef<HTMLButtonElement>(null);
  const apps = props.activeApp && !props.apps.some(app => app.key === props.activeApp!.key) ? [...props.apps, props.activeApp] : props.apps;
  const appOrder = apps.map(app => app.key).join("\n");
  useLayoutEffect(() => {
    const rail = appsRail.current;
    if (!rail) return;
    const reveal = () => {
      const selected = currentApp.current;
      if (!selected) return;
      const viewport = rail.getBoundingClientRect(), item = selected.getBoundingClientRect();
      // Scroll this horizontal rail only: do not move the App, page or keyboard focus.
      if (item.right > viewport.right) rail.scrollLeft += item.right - viewport.right;
      else if (item.left < viewport.left) rail.scrollLeft += item.left - viewport.left;
    };
    reveal();
    return observeLayout([rail], reveal);
  }, [props.activeKey, props.showClose, props.showChat, appOrder]);
  return <nav className="standalone-bottom-bar" aria-label="Web App 导航">
    <button
      className={`standalone-bottom-item${props.sidebarOpen ? " active" : ""}`}
      type="button"
      aria-label="打开设置导航"
      aria-expanded={props.sidebarOpen}
      onClick={props.onOpenSidebar}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      <span>设置</span>
    </button>
    <div ref={appsRail} className="standalone-bottom-apps" role="group" aria-label="常用应用，可左右滑动" tabIndex={0}>
      {apps.map(app => <button
        key={app.key}
        ref={props.activeKey === app.key ? currentApp : undefined}
        className={`standalone-bottom-item standalone-bottom-app${props.activeKey === app.key ? " active" : ""}`}
        type="button"
        title={app.label}
        aria-label={`打开 ${app.label}`}
        aria-current={props.activeKey === app.key ? "page" : undefined}
        onClick={() => props.onOpenApp(app)}
      >
        <AppIcon icon={app.icon} />
        <span>{app.label}</span>
      </button>)}
      {!apps.length && <span className="standalone-bottom-empty">在左栏添加常用 App</span>}
    </div>
    {props.showClose && <button
      className="standalone-bottom-item standalone-bottom-close"
      type="button"
      aria-label={props.closeLabel ?? "关闭当前应用"}
      title={props.closeLabel ?? "关闭当前应用"}
      onClick={props.onCloseApp}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18" /></svg>
      <span>关闭</span>
    </button>}
    <button
      className="standalone-bottom-item standalone-bottom-theme"
      type="button"
      aria-label={props.dark ? "切换日间模式" : "切换夜间模式"}
      title={props.dark ? "切换日间模式" : "切换夜间模式"}
      aria-pressed={props.dark}
      onClick={props.onToggleTheme}
    >
      <ThemeToggleIcon dark={props.dark} />
      <span>主题</span>
    </button>
    {props.showChat && <button
      className={`standalone-bottom-item standalone-bottom-chat${props.chatOpen ? " active" : ""}`}
      type="button"
      aria-label="打开应用会话"
      aria-expanded={props.chatOpen}
      onClick={props.onOpenChat}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8H5l-3 2v-10a9 9 0 0 1 18 0Z" /><path d="M7 10h8M7 14h5" /></svg>
      <span>会话</span>
    </button>}
  </nav>;
}
