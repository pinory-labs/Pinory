import { memo, useEffect, useState } from "react";
import type { ChatMessage } from "../app/types";
import type { ConversationActions, ConversationBlockView, ConversationMessageView } from "../app/conversation-view";
import { useUiText, type UiText } from "../app/interface-messages";
import { AssistantProcessGroup } from "./AssistantProcessGroup";
import { ToolActivityGroup } from "./ToolActivityGroup";
import { CopyGlyph, LinkedText, MessageCode } from "./MessageContent";

export type ConversationMessagesProps = {
  actions: ConversationActions;
  rows: readonly ConversationMessageView[];
  hasEarlier: boolean;
  loadingEarlier: boolean;
  summary: string;
  empty: boolean;
  loading: boolean;
  blankSession: boolean;
  onEarlier: () => void;
};

function ReferenceGlyph() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" /><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" /></svg>;
}

function MessageImagePreview({ view, actions, text }: { view: ConversationBlockView; actions: ConversationActions; text: UiText }) {
  const { block, mediaUrl: src } = view;
  const [status, setStatus] = useState<"preview" | "checking" | "original" | "unavailable">("preview");
  const thumbnail = src.startsWith("/api/attachments?operation=download&") && src.endsWith("&variant=chat");
  useEffect(() => {
    if (status !== "checking") return;
    const controller = new AbortController();
    void fetch(src.slice(0, -"&variant=chat".length), { method: "HEAD", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(response => { if (!controller.signal.aborted) setStatus(response.ok && /^image\//i.test(response.headers.get("content-type") ?? "") ? "original" : "unavailable"); })
      .catch(() => { if (!controller.signal.aborted) setStatus("unavailable"); });
    return () => controller.abort();
  }, [status, src]);
  if (block.type !== "image") return null;
  const imageAlt = view.imageAlt ?? text("imageAttachment");
  if (status === "checking") return <span role="status">{text("checkingOriginalImage")}</span>;
  if (status === "original") return <button type="button" className="message-image-fallback" onClick={() => actions.onImage(block)}>{text("openOriginalImage", { name: imageAlt })}</button>;
  if (status === "unavailable") return <span role="status">{text("chatImageUnavailable", { name: imageAlt })}</span>;
  return <span className="message-media">
    <img className="message-image" src={src} alt={imageAlt} loading="lazy" decoding="async" onError={() => setStatus(thumbnail ? "checking" : "unavailable")} />
    <span className="message-media-actions">
      <button className="message-media-action" type="button" title={text("enlargeImage")} aria-label={text("enlargeImage")} onClick={event => {
        event.stopPropagation(); actions.onImage(block);
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" /></svg></button>
      {view.referenceable && <button className="message-media-action" type="button" title={text("referenceMedia")} aria-label={text("referenceMedia")} onClick={event => {
        event.stopPropagation(); actions.onReference(block);
      }}><ReferenceGlyph /></button>}
    </span>
  </span>;
}

function MessageBlock({ view, message, actions, text }: { view: ConversationBlockView; message: ChatMessage; actions: ConversationActions; text: UiText }) {
  const { block } = view;
  if (block.type === "text") return <LinkedText text={block.text} commentary={block.phase === "commentary"} onFile={actions.onFile} />;
  if (block.type === "image") {
    if (view.mediaUrl) return <MessageImagePreview key={view.mediaUrl} view={view} actions={actions} text={text} />;
    const path = view.imageFileHref;
    if (path) return <button type="button" className="message-image-fallback" onClick={() => actions.onFile(path)}>
      {text("openOriginalImage", { name: path.split(/[\\/]/).pop() || text("imageAttachment") })}</button>;
    return <span role="status">{text("chatImageUnavailable", { name: text("imageAttachment") })}</span>;
  }
  if (block.type === "video" && view.mediaUrl) return <span className="message-media">
    <video className="message-video" src={view.mediaUrl} controls preload="metadata" />
    {view.referenceable && <button className="message-media-reference" type="button" title={text("referenceMedia")} aria-label={text("referenceMedia")} onClick={event => {
      event.stopPropagation(); actions.onReference(block);
    }}><ReferenceGlyph /></button>}
  </span>;
  if (block.type === "attachment") return <span className="message-attachment">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
    <span>{block.name}</span>
  </span>;
  if (block.type === "code") return <MessageCode code={block.code} language={view.language} copied={view.copied}
    onCopy={() => actions.onCopyCode(message, block, view.index)} />;
  return null;
}

const ConversationMessage = memo(function ConversationMessage({ row, actions, text }: { row: ConversationMessageView; actions: ConversationActions; text: UiText }) {
  const { message } = row;
  let body;
  if (message.role === "user") body = <>
    <div className="user-bubble"><div className="user-bubble-content">
      {row.blocks.map(view => <MessageBlock key={`${view.block.type}-${view.index}`} view={view} message={message} actions={actions} text={text} />)}
      {message.error && <small>{message.error}</small>}
    </div>{row.collapsible && <button className="user-message-expand" type="button"
      title={text(row.expanded ? "collapseQuestion" : "expandQuestion")} aria-label={text(row.expanded ? "collapseQuestion" : "expandQuestion")}
      onClick={() => actions.onExpandUser(message)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg></button>}</div>
    <div className="message-actions user-actions">
      <button type="button" className={row.copied ? "copied" : undefined} title={text(row.copied ? "copied" : "copyMessage")} onClick={() => actions.onCopy(message)}>
        <CopyGlyph copied={row.copied} /><span>{text(row.copied ? "copied" : "copy")}</span>
      </button>
      {row.editable && <button type="button" disabled={row.editDisabled} title={text(row.editDisabled ? "editAfterReply" : "editFromMessage")} onClick={() => actions.onEdit(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 10 5 5-5 5" /><path d="M4 4v7a4 4 0 0 0 4 4h12" /></svg><span>{text("editFromMessage")}</span>
      </button>}
      {row.forkable && <button type="button" title={text("forkFromMessage")} onClick={() => actions.onFork(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3v12" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></svg><span>{text("forkConversation")}</span>
      </button>}
      <span>{message.time ?? ""}</span>
    </div>
  </>;
  else if (message.role === "system" && row.compact) body = <div className="compact-marker">
    <span className="compact-marker-line" /><div className="compact-marker-pill">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4m-4 10-7 7M21 3l-7 7" /></svg>
      <strong>{text("contextSummarized")}</strong>{row.compactText && <span title={row.compactText}>{row.compactText}</span>}{message.time && <em>{message.time}</em>}
    </div><span className="compact-marker-line" />
  </div>;
  else if (message.role === "tool") body = <>
    <div className="assistant-meta"><span>{row.header}</span>{message.time && <span>{message.time}</span>}</div>
    <ToolActivityGroup items={row.toolItems} onToggle={actions.onToggleTool} />
  </>;
  else body = <>
    {row.header !== null && <div className="assistant-meta"><span>{row.header}</span></div>}
    <div className="assistant-content">
      {message.role === "assistant" ? <>
        {row.completedProcess && <button className="assistant-completed-process" type="button" aria-expanded={row.completedProcess.expanded} onClick={() => actions.onExpandProcess(message)}>
          <strong>{row.completedProcess.label}</strong><svg className="assistant-completed-process-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2 6.5 5 3.5 8" /></svg>
        </button>}
        {row.items.map((item, index) => <div key={item.key} className="assistant-display-item" style={item.visible ? undefined : { display: "none" }}>
          {item.divider && <div className="assistant-reply-divider" role="separator" aria-label={text("finalReply")}><span>{text("finalReply")}</span></div>}
          {item.kind === "toolGroup" ? <ToolActivityGroup items={item.items} onToggle={actions.onToggleTool} />
            : item.kind === "processGroup" ? <AssistantProcessGroup active={item.active} entries={item.entries} expanded={item.expanded} liveToolEntryKey={item.liveToolEntryKey}
              onExpand={expanded => actions.onExpandProcessGroup(message, index, expanded)} onToggle={actions.onToggleTool} />
              : <MessageBlock view={item.content} message={message} actions={actions} text={text} />}
        </div>)}
      </> : message.text && <p className="message-text">{message.text}</p>}
      {row.error && <details className="assistant-error-block"><summary>
        <span className="assistant-error-state" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" /><path d="M8 4.8v3.8M8 11.2h.01" /></svg></span>
        <strong>{row.error.title}</strong><span className="assistant-error-preview">{row.error.detail}</span>
        <svg className="assistant-error-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
      </summary><pre>{row.error.detail}</pre></details>}
    </div>
    {row.footer && <div className="assistant-footer">
      {row.footer.label && <span>{row.footer.label}</span>}
      {row.footer.speech && <button className={`message-speech-button${row.footer.speaking ? " speaking" : ""}`} type="button"
        aria-label={text(row.footer.speaking ? "stopReading" : "readReply")} aria-pressed={row.footer.speaking}
        title={text(row.footer.speaking ? "stopReading" : "readReply")} onClick={() => actions.onSpeech(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{row.footer.speaking ? <rect x="6" y="6" width="12" height="12" rx="2" />
          : <><path d="M4 10v4h4l5 4V6l-5 4H4z" /><path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a9 9 0 0 1 0 11" /></>}</svg><span>{text(row.footer.speaking ? "stop" : "readAloud")}</span>
      </button>}
      <button type="button" className={row.copied ? "copied" : undefined} title={text(row.copied ? "copied" : "copyFinalReply")} onClick={() => actions.onCopy(message)}>
        <CopyGlyph copied={row.copied} /><span>{text(row.copied ? "copied" : "copy")}</span>
      </button>{message.time && <em>{message.time}</em>}
    </div>}
  </>;
  return <article className={row.className} data-message-id={message.id}>{body}</article>;
});

export function ConversationMessages(props: ConversationMessagesProps) {
  const text = useUiText();
  return <>
    {props.hasEarlier && <div className="message-history-gate">
      <button type="button" disabled={props.loadingEarlier} onClick={props.onEarlier}>{text(props.loadingEarlier ? "loading" : "showEarlierMessages")}</button>
      {props.summary && <span>{props.summary}</span>}
    </div>}
    {props.empty && !props.blankSession && <div className="empty-messages">
      <strong>{text(props.loading ? "loadingMessages" : "noMessages")}</strong>
      <span>{text(props.loading ? "messagesAppearAfterLoading" : "startBySending")}</span>
    </div>}
    {props.rows.map(row => <ConversationMessage key={row.message.id} row={row} actions={props.actions} text={text} />)}
  </>;
}
