import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { workspaceSettingsKeys, type WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { Button } from "./components/ui/button";
import { WorkspaceThemeView } from "./WorkspaceThemeView";
import { useUiText } from "../app/interface-messages";
import { useThemeText } from "./workspace-theme-text";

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
  views?: WorkspaceViews;
  onClose: () => void;
  onNavigate: (page: SettingsPageKey) => void;
};

/** React equivalent of the production Vue SettingsPageFrame control contract. */
export function SettingsPageFrame(props: SettingsPageFrameProps) {
  const text = useUiText();
  const translate = useThemeText();
  const settingsPages = workspaceSettingsKeys.map(key => ({ key, label: text(key) }));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || props.busy) return;
    event.stopPropagation();
    props.onClose();
  };
  const panel = props.views?.panels.settings;

  return <section className={`settings-page pinory-settings ${props.footer == null ? "no-footer" : ""} ${props.className ?? ""}`} inert={props.inert} role="region" aria-label={props.title} aria-busy={props.busy} onKeyDown={onKeyDown}>
    <header className="settings-page-header">
      {props.sidebar}
      {!props.inWindow && <Button type="button" variant="ghost" size="icon" className="settings-page-back" aria-label={props.returnLabel} title={props.returnLabel} disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg>
      </Button>}
      <div className="settings-page-title">
        <h1 ref={heading} tabIndex={-1}>{props.title}</h1>
        {props.subtitle && <span>{props.subtitle}</span>}
      </div>
      {!props.inWindow && <Button type="button" variant="ghost" size="icon" className="settings-page-close" aria-label={text("close")} title={text("close")} disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>}
    </header>
    <nav className={`settings-page-navigation${panel ? " settings-page-navigation-themed" : ""}`}
      aria-label={translate(panel?.label) ?? text("settingsNavigation")}>
      {props.views && panel ? <WorkspaceThemeView views={props.views} panel={panel} model={{ sources: {
        settings: settingsPages.map(({ key, label }) => ({
          key, fields: { type: key, name: label, label, active: props.activePage === key, dirty: Boolean(props.dirtyPages?.[key]),
            disabled: Boolean(props.busy), count: key === "permissions" ? props.pendingCount ?? 0 : 0,
            pending: key === "permissions" && Boolean(props.pendingCount) },
          invoke: () => props.onNavigate(key),
        })),
      } }} /> : settingsPages.map(page => <button key={page.key} type="button" aria-label={page.label}
        aria-current={props.activePage === page.key ? "page" : undefined}
        className={props.activePage === page.key ? "active" : undefined} disabled={props.busy}
        onClick={() => props.onNavigate(page.key)}>
        {page.label}{props.dirtyPages?.[page.key] && <span className="settings-page-draft" aria-label={text("unsaved")} />}
        {page.key === "permissions" && Boolean(props.pendingCount) && <em className="sidebar-footer-badge">{props.pendingCount}</em>}
      </button>)}
    </nav>
    <div className="settings-page-body">{props.children}</div>
    {props.footer != null && <footer className="settings-page-footer">{props.footer}</footer>}
  </section>;
}
