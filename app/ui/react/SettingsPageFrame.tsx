import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
export const workspaceSettingsKeys = ["account", "agent", "permissions", "extensions", "models", "projectStorage", "applications", "appearance"] as const;
import { Button } from "./components/ui/button";
import { useUiText } from "../app/interface-messages";

export type SettingsPageKey = typeof workspaceSettingsKeys[number];

export const sidebarSettingsKeys = workspaceSettingsKeys.filter(key => key !== "extensions" && key !== "models");

type SettingsPageFrameProps = {
  title: string;
  subtitle?: string;
  returnLabel: string;
  activePage: SettingsPageKey;
  busy?: boolean;
  pendingCount?: number;
  dirtyPages?: Partial<Record<SettingsPageKey, boolean>>;
  sidebar?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  inert?: boolean;
  inWindow?: boolean;
  customNavigation?: boolean;
  onClose: () => void;
  onNavigate: (page: SettingsPageKey) => void;
};

export function SettingsPageFrame(props: SettingsPageFrameProps) {
  const text = useUiText();
  const settingsPages = props.customNavigation ? [] : workspaceSettingsKeys.map(key => ({ key, label: text(key) }));
  const region = useRef<HTMLElement>(null);
  useEffect(() => { region.current?.focus({ preventScroll: true }); }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || props.busy) return;
    event.stopPropagation();
    props.onClose();
  };

  return <section ref={region} tabIndex={-1} className={`settings-page pinory-settings ${props.className ?? ""}`} inert={props.inert} role="region" aria-label={props.title} aria-busy={props.busy} onKeyDown={onKeyDown}>
    {!props.inWindow && <header className="settings-page-header">
      {props.sidebar}
      <Button type="button" variant="ghost" size="icon" className="settings-page-back" aria-label={props.returnLabel} title={props.returnLabel} disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg>
      </Button>
      {props.subtitle && <span className="settings-page-project">{props.subtitle}</span>}
      <Button type="button" variant="ghost" size="icon" className="settings-page-close" aria-label={text("close")} title={text("close")} disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </header>}
    {!props.customNavigation && <nav className="settings-page-navigation" aria-label={text("settingsNavigation")}>
      {settingsPages.map(page => <button key={page.key} type="button" aria-label={page.label}
        aria-current={props.activePage === page.key ? "page" : undefined}
        className={props.activePage === page.key ? "active" : undefined} disabled={props.busy}
        onClick={() => props.onNavigate(page.key)}>
        {page.label}{props.dirtyPages?.[page.key] && <span className="settings-page-draft" aria-label={text("unsaved")} />}
        {page.key === "permissions" && Boolean(props.pendingCount) && <em className="sidebar-footer-badge">{props.pendingCount}</em>}
      </button>)}
    </nav>}
    <div className="settings-page-body">{props.children}</div>
    {props.footer != null && <footer className="settings-page-footer">{props.footer}</footer>}
  </section>;
}
