import type { Attachment, CapabilityItem } from "../app/types";

export type ComposerDraftAttachment = Attachment & { imageUrl: string };

export type ComposerDraftInputProps = {
  value: string;
  attachments: readonly ComposerDraftAttachment[];
  selectedCapabilities: readonly CapabilityItem[];
  isUploadingAttachments: boolean;
  pendingAttachmentUploadCount: number;
  onValueChange: (value: string) => void;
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
          ? <em>启用后发送</em>
          : capability.availability === "metadata-pending" ? <em>发送时加载</em> : null}
        <button type="button" title="移除所选能力" aria-label="移除所选能力" onClick={() => props.onRemoveCapability(capability.id)}>×</button>
      </span>)}
    </div>}
    {props.attachments.length > 0 && <div className="attachment-strip">
      {props.attachments.map(attachment => <span key={attachment.id} className="attachment-chip">
        {attachment.mimeType.startsWith("image/") && <img src={attachment.imageUrl} alt="" />}
        <span>{attachment.name}</span>
        <button type="button" title="移除附件" onClick={() => props.onRemoveAttachment(attachment.id)}>×</button>
      </span>)}
    </div>}
    {props.isUploadingAttachments && <div className="attachment-upload-status" role="status">
      <span className="composer-live-spinner" aria-hidden="true"></span>
      <span>正在上传 {props.pendingAttachmentUploadCount} 个附件</span>
    </div>}
    <textarea
      ref={props.onTextarea}
      value={props.value}
      rows={1}
      enterKeyHint="enter"
      placeholder="输入你的问题或任务..."
      onChange={event => {
        props.onValueChange(event.currentTarget.value);
        props.onInput();
      }}
      onCompositionEnd={props.onCompositionEnd}
      onCompositionStart={props.onCompositionStart}
      onKeyDown={event => props.onKeyDown(event.nativeEvent)}
      onPaste={event => props.onPaste(event.nativeEvent)}
    />
  </>;
}
