import { useUiText } from "../app/interface-messages";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import "./app-actions-menu.css";

export type AppMenuAction = "refresh" | "reload" | "details" | "install";
export type AppActionsMenuProps = {
  busy: boolean;
  dark: boolean;
  onAction: (action: AppMenuAction) => void;
};

export function AppActionsMenu({ busy, dark, onAction }: AppActionsMenuProps) {
  const text = useUiText();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const popup = menu.current;
    const { width, height } = popup.getBoundingClientRect();
    const below = anchor.bottom + 4;
    const top = below + height <= window.innerHeight - 8 ? below : anchor.top - height - 4;
    popup.style.left = `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`;
    popup.style.top = `${Math.max(8, top)}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  const choose = (action: AppMenuAction) => {
    setOpen(false);
    trigger.current?.focus();
    onAction(action);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      setOpen(false);
      trigger.current?.focus();
      if (event.key === "Escape") event.preventDefault();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const direction = event.key === "ArrowDown" ? 1 : buttons.length - 1;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + direction) % buttons.length]?.focus();
  };

  return <>
    <button
      ref={trigger}
      type="button"
      className="app-nav-action topbar-icon-button"
      title={busy ? text("appOperationPending") : text("appActions")}
      aria-label={text("appActions")}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-busy={busy}
      onClick={() => setOpen(value => !value)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></svg>
    </button>
    {open && createPortal(<div ref={menu} className={`app-actions-popup${dark ? " dark" : ""}`} role="menu" onKeyDown={onKeyDown}>
      <button role="menuitem" type="button" disabled={busy} onClick={() => choose("refresh")}>{text("refreshAppView")}</button>
      <button role="menuitem" type="button" disabled={busy} onClick={() => choose("reload")}>{text("reloadApp")}</button>
      <button role="menuitem" type="button" onClick={() => choose("details")}>{text("appDetails")}</button>
      <button role="menuitem" type="button" onClick={() => choose("install")}>{text("addToHomeScreen")}</button>
    </div>, document.body)}
  </>;
}
