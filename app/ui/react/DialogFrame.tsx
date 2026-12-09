import { useLayoutEffect, useRef, useId, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useUiText } from "../app/interface-messages";

export type DialogFrameProps = {
  title: string;
  subtitle?: string;
  panelClass?: string;
  backdropClass?: string;
  style?: CSSProperties;
  wide?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
};

export function DialogFrame(props: DialogFrameProps) {
  const text = useUiText();
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const previousFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.key !== "Tab" || !panel.current) return;
    const focusable = [...panel.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
      .filter(element => !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) {
      event.preventDefault();
      first.focus();
    }
  };

  return <div className={`dialog-backdrop${props.backdropClass ? ` ${props.backdropClass}` : ""}`} style={props.style} onClick={event => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section
      ref={panel}
      className={`dialog${props.panelClass ? ` ${props.panelClass}` : ""}${props.wide ? " dialog-wide" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="dialog-header">
        <span className="dialog-title-block"><strong id={titleId}>{props.title}</strong>{props.subtitle && <span className="dialog-subtitle">{props.subtitle}</span>}</span>
        <button type="button" className="dialog-close" title={text("closeAction")} aria-label={text("closeAction")} onClick={props.onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div className="dialog-body">{props.children}</div>
      {props.footer !== undefined && <footer className="dialog-footer">{props.footer}</footer>}
    </section>
  </div>;
}
