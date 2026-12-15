import { useUiText } from "../app/interface-messages";
import { useEffect, useRef } from "react";

export type MobileAppHostControlsProps = {
  delivery?: { switchApps?:()=>void; signOut:()=>void; switchText:string; signOutText:string };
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
  const text = useUiText();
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
      <div className="mobile-app-host-capsule" role="group" aria-label={text("appActions")}>
        <button className="mobile-app-host-more" type="button" aria-label={text("moreOptions")} title={text("moreOptions")}
          aria-expanded={props.menuOpen} onClick={() => props.onMenuOpen(!props.menuOpen)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
        </button>
        {!props.exclusive && <span className="mobile-app-host-divider" aria-hidden="true" />}
        {!props.exclusive && (
          <button className="mobile-app-host-workspace" type="button" aria-label={text("closeApp")} title={text("closeApp")} onClick={props.onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /></svg>
          </button>
        )}
      </div>
      {props.menuOpen && (
        <div className="mobile-app-host-menu" role="menu" aria-label={text("pinoryAppMenu")}>
          {props.agentPanel !== false && <button type="button" role="menuitem" onClick={() => run(props.onChat)}>{props.exclusive ? text("openAgentConversation") : text("openAgentChat")}</button>}
          {props.exclusive && !props.delivery && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onClearSession)}>{text("clearConversation")}</button>}
          {props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onRefresh)}>{text("refreshAppView")}</button>}
          {props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onReload)}>{text("reloadApp")}</button>}
          <button type="button" role="menuitem" onClick={() => run(props.onDetails)}>{text("appDetails")}</button>
          {!props.delivery && <button type="button" role="menuitem" onClick={() => run(props.onInstall)}>{text("addToHomeScreen")}</button>}
          {props.delivery?.switchApps && <button type="button" role="menuitem" onClick={()=>run(props.delivery!.switchApps!)}>{props.delivery.switchText}</button>}
          {props.delivery && <button type="button" role="menuitem" onClick={()=>run(props.delivery!.signOut)}>{props.delivery.signOutText}</button>}
          {!props.exclusive && props.browserFullscreenAvailable && (
            <button type="button" role="menuitem" onClick={() => run(props.onBrowserFullscreen)}>{props.browserFullscreenActive ? text("exitBrowserFullscreen") : text("browserFullscreen")}</button>
          )}
          {!props.exclusive && <button type="button" role="menuitem" disabled={props.busy} onClick={() => run(props.onReload)}>{text("reloadView")}</button>}
          {!props.exclusive && <button type="button" role="menuitem" onClick={() => run(props.onWorkspace)}>{text("returnToWorkspace")}</button>}
        </div>
      )}
    </div>
  );
}
