import { useEffect, useRef } from "react";

export type MobileAppHostControlsProps = {
  exclusive?: boolean;
  agentPanel?: boolean;
  browserFullscreenAvailable: boolean;
  browserFullscreenActive: boolean;
  busy: boolean;
  menuOpen: boolean;
  onMenuOpen: (open: boolean) => void;
  onWorkspace: () => void;
  onChat: () => void;
  onDetails: () => void;
  onReload: () => void;
  onRefresh: () => void;
  onClearSession: () => void;
  onInstall: () => void;
  onBrowserFullscreen: () => void;
  onClose: () => void;
};

/** Compact App controls with outside-click, focus, and Escape dismissal. */
export function MobileAppHostControls(props: MobileAppHostControlsProps) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const closeOnOutside = (event: PointerEvent) => {
      const current = latest.current;
      if (current.menuOpen && !root.current?.contains(event.target as Node)) current.onMenuOpen(false);
    };
    const closeOnFocus = (event: FocusEvent) => {
      const current = latest.current;
      if (current.menuOpen && !root.current?.contains(event.target as Node)) current.onMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const current = latest.current;
      if (event.key === "Escape" && current.menuOpen) {
        event.stopPropagation();
        current.onMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("focusin", closeOnFocus);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("focusin", closeOnFocus);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  const run = (action: () => void) => {
    props.onMenuOpen(false);
    action();
  };

  return (
    <div ref={root} className="mobile-app-host-controls" onPointerDown={event => event.stopPropagation()}
      onBlur={event => {
        if (props.menuOpen && !event.currentTarget.contains(event.relatedTarget as Node | null)) props.onMenuOpen(false);
      }}>
      <div className="mobile-app-host-capsule" role="group" aria-label="应用操作">
        <button className="mobile-app-host-more" type="button" aria-label="更多选项" title="更多选项"
          aria-expanded={props.menuOpen} onClick={() => props.onMenuOpen(!props.menuOpen)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
        </button>
        {!props.exclusive && <span className="mobile-app-host-divider" aria-hidden="true" />}
        {!props.exclusive && (
          <button className="mobile-app-host-workspace" type="button" aria-label="关闭应用" title="关闭应用" onClick={props.onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /></svg>
          </button>
        )}
      </div>
      {props.menuOpen && (
        <div className="mobile-app-host-menu" role="menu" aria-label="Pinory 应用菜单">
          {props.agentPanel !== false && <button type="button" role="menuitem" onClick={() => run(props.onChat)}>{props.exclusive ? "打开会话 / Agent" : "打开聊天 / Agent"}</button>}
          {props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onClearSession)}>清空会话</button>}
          {props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onRefresh)}>刷新界面</button>}
          {props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onReload)}>重载应用</button>}
          <button type="button" role="menuitem" onClick={() => run(props.onDetails)}>应用信息</button>
          <button type="button" role="menuitem" onClick={() => run(props.onInstall)}>添加到主屏幕</button>
          {!props.exclusive && props.browserFullscreenAvailable && (
            <button type="button" role="menuitem" onClick={() => run(props.onBrowserFullscreen)}>{props.browserFullscreenActive ? "退出浏览器全屏" : "浏览器全屏"}</button>
          )}
          {!props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onReload)}>重新载入</button>}
          {!props.exclusive && <button type="button" role="menuitem" onClick={() => run(props.onWorkspace)}>返回工作区</button>}
        </div>
      )}
    </div>
  );
}
