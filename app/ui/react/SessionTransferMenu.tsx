import { useUiText } from "../app/interface-messages";
import { useRef, useState } from "react";
import { AnchoredPopover } from "./AnchoredPopover";
import "./session-transfer.css";

export type SessionTransferMenuProps = {
  blank: boolean;
  mobile: boolean;
  dark: boolean;
  onExport: (format: "html" | "jsonl") => void;
  onImport: (file: File) => void;
};

export function SessionTransferMenu(props: SessionTransferMenuProps) {
  const text = useUiText();
  const anchor = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  const selectFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (file) props.onImport(file);
    event.currentTarget.value = "";
    close();
  };

  return <>
    <button ref={anchor} className="topbar-icon-button" type="button" title={text("importExport")} aria-label={text("importExport")} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v8m-3-4 3 4 3-4M17 20v-8m-3 4 3-4 3 4" /></svg>
    </button>
    {open && <AnchoredPopover anchor={anchor.current} width={250} mobile={props.mobile} dark={props.dark} label={text("importExportConversation")} onClose={close}>
      <div className="session-transfer">
        <button disabled={props.blank} type="button" onClick={() => { props.onExport("html"); close(); }}>{text("exportHtmlReadingCopy")}</button>
        <button disabled={props.blank} type="button" onClick={() => { props.onExport("jsonl"); close(); }}>{text("exportJsonlBranch")}</button>
        <button type="button" onClick={() => fileInput.current?.click()}>{text("importJsonlConversation")}</button>
        <small>{text("jsonlImportHint")}</small>
      </div>
    </AnchoredPopover>}
    <input ref={fileInput} type="file" accept=".jsonl,application/x-ndjson" hidden onChange={selectFile} />
  </>;
}
