import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "./components/ui/button";

export type SettingsPageKey = "account" | "appearance" | "agent" | "applications" | "permissions" | "models" | "extensions";

const pages: { key: SettingsPageKey; label: string }[] = [
  { key: "account", label: "账户" },
  { key: "appearance", label: "外观" },
  { key: "agent", label: "Agent" },
  { key: "applications", label: "打开方式" },
  { key: "permissions", label: "权限" },
  { key: "models", label: "模型" },
  { key: "extensions", label: "扩展" },
];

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
  onClose: () => void;
  onNavigate: (page: SettingsPageKey) => void;
};

/** React equivalent of the production Vue SettingsPageFrame control contract. */
export function SettingsPageFrame(props: SettingsPageFrameProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || props.busy) return;
    event.stopPropagation();
    props.onClose();
  };

  return <section className={`settings-page pinory-settings ${props.footer == null ? "no-footer" : ""} ${props.className ?? ""}`} inert={props.inert} role="region" aria-label={props.title} aria-busy={props.busy} onKeyDown={onKeyDown}>
    <header className="settings-page-header">
      {props.sidebar}
      <Button type="button" variant="ghost" size="icon" className="settings-page-back" aria-label={props.returnLabel} title={props.returnLabel} disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg>
      </Button>
      <div className="settings-page-title">
        <h1 ref={heading} tabIndex={-1}>{props.title}</h1>
        {props.subtitle && <span>{props.subtitle}</span>}
      </div>
      <Button type="button" variant="ghost" size="icon" className="settings-page-close" aria-label="关闭设置" title="关闭设置" disabled={props.busy} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </header>
    <nav className="settings-page-navigation" aria-label="设置页面导航">
      {pages.map(page => <button key={page.key} type="button" aria-label={page.label}
        aria-current={props.activePage === page.key ? "page" : undefined}
        className={props.activePage === page.key ? "active" : undefined} disabled={props.busy}
        onClick={() => props.onNavigate(page.key)}>
        {page.label}{props.dirtyPages?.[page.key] && <span className="settings-page-draft" aria-label="有未保存修改" />}
        {page.key === "permissions" && Boolean(props.pendingCount) && <em className="sidebar-footer-badge">{props.pendingCount}</em>}
      </button>)}
    </nav>
    <div className="settings-page-body">{props.children}</div>
    {props.footer != null && <footer className="settings-page-footer">{props.footer}</footer>}
  </section>;
}
