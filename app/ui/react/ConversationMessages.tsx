import { useMemo } from "react";
import { textFileLinks } from "../../../resources/extension-runtime/file-links";
import type { ChatMessage } from "../app/types";
import type { ConversationActions, ConversationBlockView, ConversationMessageView } from "../app/conversation-view";
import { AssistantProcessGroup } from "./AssistantProcessGroup";
import { ToolActivityGroup } from "./ToolActivityGroup";

export type ConversationMessagesProps = ConversationActions & {
  rows: readonly ConversationMessageView[];
  hasEarlier: boolean;
  loadingEarlier: boolean;
  summary: string;
  empty: boolean;
  loading: boolean;
  blankSession: boolean;
  onEarlier: () => void;
};

function CopyGlyph({ copied }: { copied: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{copied
    ? <path d="M20 6 9 17l-5-5" />
    : <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>}</svg>;
}

function ReferenceGlyph() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" /><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" /></svg>;
}

function LinkedText({ text, commentary, onFile }: { text: string; commentary: boolean; onFile: ConversationActions["onFile"] }) {
  const parts = useMemo(() => textFileLinks(text), [text]);
  return <p className={`message-text${commentary ? " assistant-process-commentary" : ""}`}>{parts.map((part, index) => {
    if (!part.href) return part.text;
    const href = part.href;
    const external = /^(?:https?:|mailto:|tel:)/i.test(href);
    return <a key={index} href={external ? href : "#"} target={external ? "_blank" : undefined}
      rel="noopener noreferrer" className="message-file-link" onClick={event => {
        if (!external) { event.preventDefault(); onFile(href); }
      }}>{part.text}</a>;
  })}</p>;
}

function MessageBlock({ view, message, actions }: { view: ConversationBlockView; message: ChatMessage; actions: ConversationActions }) {
  const { block } = view;
  if (block.type === "text") return <LinkedText text={block.text} commentary={block.phase === "commentary"} onFile={actions.onFile} />;
  if (block.type === "image" && view.mediaUrl) return <span className="message-media">
    <img className="message-image" src={view.mediaUrl} alt="图片附件" loading="lazy" decoding="async" />
    <span className="message-media-actions">
      <button className="message-media-action" type="button" title="查看大图" aria-label="查看大图" onClick={event => {
        event.stopPropagation(); actions.onImage(block);
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" /></svg></button>
      {view.referenceable && <button className="message-media-action" type="button" title="引用媒体" aria-label="引用媒体" onClick={event => {
        event.stopPropagation(); actions.onReference(block);
      }}><ReferenceGlyph /></button>}
    </span>
  </span>;
  if (block.type === "video" && view.mediaUrl) return <span className="message-media">
    <video className="message-video" src={view.mediaUrl} controls preload="metadata" />
    {view.referenceable && <button className="message-media-reference" type="button" title="引用媒体" aria-label="引用媒体" onClick={event => {
      event.stopPropagation(); actions.onReference(block);
    }}><ReferenceGlyph /></button>}
  </span>;
  if (block.type === "attachment") return <span className="message-attachment">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
    <span>{block.name}</span>
  </span>;
  if (block.type === "code") return <div className="message-code">
    <div className="message-code-head"><span className="message-code-language">{view.language}</span>
      <button type="button" className={view.copied ? "copied" : undefined} title={view.copied ? "已复制代码" : "复制代码"} onClick={event => {
        event.stopPropagation(); actions.onCopyCode(message, block, view.index);
      }}><CopyGlyph copied={view.copied} /><span className="message-code-copy-label">{view.copied ? "已复制" : "复制"}</span></button>
    </div><pre className="message-code-body"><code>{block.code}</code></pre>
  </div>;
  return null;
}

function ConversationMessage({ row, actions }: { row: ConversationMessageView; actions: ConversationActions }) {
  const { message } = row;
  let body;
  if (message.role === "user") body = <>
    <div className="user-bubble"><div className="user-bubble-content">
      {row.blocks.map(view => <MessageBlock key={`${view.block.type}-${view.index}`} view={view} message={message} actions={actions} />)}
      {message.error && <small>{message.error}</small>}
    </div>{row.collapsible && <button className="user-message-expand" type="button"
      title={row.expanded ? "收起问题" : "展开完整问题"} aria-label={row.expanded ? "收起问题" : "展开完整问题"}
      onClick={() => actions.onExpandUser(message)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg></button>}</div>
    <div className="message-actions user-actions">
      <button type="button" className={row.copied ? "copied" : undefined} title={row.copied ? "已复制" : "复制消息"} onClick={() => actions.onCopy(message)}>
        <CopyGlyph copied={row.copied} /><span>{row.copied ? "已复制" : "复制"}</span>
      </button>
      {row.editable && <button type="button" disabled={row.editDisabled} title={row.editDisabled ? "回复停止后可编辑" : "从这里编辑"} onClick={() => actions.onEdit(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 10 5 5-5 5" /><path d="M4 4v7a4 4 0 0 0 4 4h12" /></svg><span>从这里编辑</span>
      </button>}
      {row.forkable && <button type="button" title="从这里创建子会话" onClick={() => actions.onFork(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3v12" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></svg><span>分叉</span>
      </button>}
      <span>{message.time ?? ""}</span>
    </div>
  </>;
  else if (message.role === "system" && row.compact) body = <div className="compact-marker">
    <span className="compact-marker-line" /><div className="compact-marker-pill">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4m-4 10-7 7M21 3l-7 7" /></svg>
      <strong>上下文已总结</strong><span title={row.compactText}>{row.compactText}</span>{message.time && <em>{message.time}</em>}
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
          {item.divider && <div className="assistant-reply-divider" role="separator" aria-label="最终回复"><span>最终回复</span></div>}
          {item.kind === "toolGroup" ? <ToolActivityGroup items={item.items} onToggle={actions.onToggleTool} />
            : item.kind === "processGroup" ? <AssistantProcessGroup active={item.active} entries={item.entries} expanded={item.expanded}
              onExpand={expanded => actions.onExpandProcessGroup(message, index, expanded)} onToggle={actions.onToggleTool} />
              : <MessageBlock view={item.content} message={message} actions={actions} />}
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
        aria-label={row.footer.speaking ? "停止朗读" : "朗读回复"} aria-pressed={row.footer.speaking}
        title={row.footer.speaking ? "停止朗读" : "朗读回复"} onClick={() => actions.onSpeech(message)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{row.footer.speaking ? <rect x="6" y="6" width="12" height="12" rx="2" />
          : <><path d="M4 10v4h4l5 4V6l-5 4H4z" /><path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a9 9 0 0 1 0 11" /></>}</svg><span>{row.footer.speaking ? "停止" : "朗读"}</span>
      </button>}
      <button type="button" className={row.copied ? "copied" : undefined} title={row.copied ? "已复制" : "复制最终回复"} onClick={() => actions.onCopy(message)}>
        <CopyGlyph copied={row.copied} /><span>{row.copied ? "已复制" : "复制"}</span>
      </button>{message.time && <em>{message.time}</em>}
    </div>}
  </>;
  return <article className={row.className} data-message-id={message.id}>{body}</article>;
}

export function ConversationMessages(props: ConversationMessagesProps) {
  return <>
    {props.hasEarlier && <div className="message-history-gate">
      <button type="button" disabled={props.loadingEarlier} onClick={props.onEarlier}>{props.loadingEarlier ? "加载中..." : "显示更早消息"}</button>
      {props.summary && <span>{props.summary}</span>}
    </div>}
    {props.empty && !props.blankSession && <div className="empty-messages">
      <strong>{props.loading ? "正在加载消息" : "暂无消息"}</strong>
      <span>{props.loading ? "会话内容加载完成后会自动显示。" : "发送第一条消息开始会话。"}</span>
    </div>}
    {props.rows.map(row => <ConversationMessage key={row.message.id} row={row} actions={props} />)}
  </>;
}
