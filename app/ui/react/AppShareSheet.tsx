import { useUiText } from "../app/interface-messages";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { AppSharePrompt } from "../../shared/apps";
import { AppIcon } from "./WorkspaceIcon";

type Props = {
  prompt: AppSharePrompt;
  onSelect: (key: string, remember: boolean) => void;
  onClose: () => void;
};

/** The existing Vue share sheet's structure and interaction, rendered by React. */
export function AppShareSheet({ prompt, onSelect, onClose }: Props) {
  const text = useUiText();
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const keydown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab" || !panel.current) return;
    const focusable = [...panel.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
      .filter(element => !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
    const first = focusable[0], last = focusable.at(-1);
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
  };
  const backdropClick = (event: MouseEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) onClose(); };
  return <div className="dialog-backdrop" onClick={backdropClick}>
    <section ref={panel} className="dialog app-share-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={keydown}>
      <header className="dialog-header">
        <span className="dialog-title-block"><strong id={titleId}>{prompt.title ?? text("sendCopy")}</strong><span className="dialog-subtitle">{prompt.file.name}</span></span>
        <button type="button" className="dialog-close" title={text("closeAction")} aria-label={text("closeAction")} onClick={onClose}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </header>
      <div className="dialog-body">
        {(prompt.preview || prompt.downloadUrl) && <div className="file-sheet-actions">
          {prompt.preview && <button type="button" onClick={prompt.preview}>{text("previewAction")}</button>}
          {prompt.downloadUrl && <a href={prompt.downloadUrl} download={prompt.file.name} onClick={onClose}>{text("downloadFileUi")}</a>}
        </div>}
        {prompt.targets.length > 0 && (prompt.preview || prompt.downloadUrl) && <p className="file-sheet-label">{text("chooseApp")}</p>}
        {prompt.targets.length > 0 ? <div className="app-share-targets">{prompt.targets.map(target =>
          <button key={target.key} className="app-share-target" type="button" onClick={() => onSelect(target.key, remember)}>
            <AppIcon appKey={target.key} />
            <span>{target.label}</span>
          </button>
        )}</div> : <p className="app-share-empty">{text("noAppForFileType")}</p>}
        {prompt.remember && prompt.targets.length > 0 && <label className="file-association-remember"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />{text("alwaysOpenWithSelectedApp")}</label>}
      </div>
      <footer className="dialog-footer"><button type="button" onClick={onClose}>{text("cancel")}</button></footer>
    </section>
  </div>;
}
