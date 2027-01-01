import type { Attachment, CapabilityItem } from "../app/types";
import { useUiText } from "../app/interface-messages";

export type ComposerDraftAttachment = Pick<Attachment, "id" | "name"> & { imageUrl: string };

export type ComposerDraftInputProps = {
  value: string;
  label?: string;
  maxLength?: number;
  disabled?: boolean;
  attachments: readonly ComposerDraftAttachment[];
  selectedCapabilities: readonly CapabilityItem[];
  isUploadingAttachments: boolean;
  pendingAttachmentUploadCount: number;
  onValueChange: (value: string, trusted: boolean) => void;
  onInput: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onPaste: (event: ClipboardEvent) => void;
  onRemoveCapability: (id: string) => void;
  onRemoveAttachment: (id: string) => void;
  onTextarea: (element: HTMLTextAreaElement | null) => void;
};

export function ComposerDraftInput(props: ComposerDraftInputProps) {
  const text = useUiText();
  return <>
    {props.selectedCapabilities.length > 0 && <div className="composer-capability-strip">
      {props.selectedCapabilities.map(capability => <span
        key={capability.id}
        className={`composer-capability-chip availability-${capability.availability}`}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v14H4z"></path>
          <path d="M8 9h8M8 13h5"></path>
        </svg>
        <span>{capability.label}</span>
        {capability.pluginEnabled === false
          ? <em>{text("sendAfterEnabling")}</em>
          : capability.availability === "metadata-pending" ? <em>{text("loadOnSend")}</em> : null}
        <button type="button" title={text("removeCapability")} aria-label={text("removeCapability")} onClick={() => props.onRemoveCapability(capability.id)}>×</button>
      </span>)}
    </div>}
    {props.attachments.length > 0 && <div className="attachment-strip">
      {props.attachments.map(attachment => <span key={attachment.id} className="attachment-chip">
        {attachment.imageUrl && <img src={attachment.imageUrl} alt="" decoding="async" onError={event => { event.currentTarget.hidden = true; }} />}
        <span>{attachment.name}</span>
        <button type="button" title={text("removeAttachment")} aria-label={text("removeNamedAttachment", { name: attachment.name })} onClick={() => props.onRemoveAttachment(attachment.id)}>×</button>
      </span>)}
    </div>}
    {props.isUploadingAttachments && <div className="attachment-upload-status" role="status">
      <span className="composer-live-spinner" aria-hidden="true"></span>
      <span>{text("uploadingAttachmentCount", { count: props.pendingAttachmentUploadCount })}</span>
    </div>}
    <textarea
      ref={props.onTextarea}
      value={props.value}
      aria-label={props.label}
      maxLength={props.maxLength}
      disabled={props.disabled}
      rows={1}
      enterKeyHint="enter"
      placeholder={text("draftPlaceholder")}
      onChange={event => {
        props.onValueChange(event.currentTarget.value, event.nativeEvent.isTrusted);
        props.onInput();
      }}
      onCompositionEnd={props.onCompositionEnd}
      onCompositionStart={props.onCompositionStart}
      onKeyDown={event => props.onKeyDown(event.nativeEvent)}
      onPaste={event => props.onPaste(event.nativeEvent)}
    />
  </>;
}
