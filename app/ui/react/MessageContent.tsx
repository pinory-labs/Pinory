import { useMemo, useState } from "react";
import { renderChatMarkdown } from "../app/chat-markdown";
import { writeClipboardText } from "../app/clipboard";
import { stripPromptMetadataBlocks } from "../app/prompt-metadata";
import { codeBlockLanguage, splitMarkdownCodeBlocks } from "../app/workspace-message-format";
import { useUiText } from "../app/interface-messages";

export function CopyGlyph({ copied }: { copied: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{copied
    ? <path d="M20 6 9 17l-5-5" />
    : <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>}</svg>;
}

export function LinkedText({ text, commentary, onFile }: { text: string; commentary?: boolean; onFile?: (href: string) => void }) {
  const visibleText = useMemo(() => stripPromptMetadataBlocks(text), [text]);
  const files = !!onFile;
  const html = useMemo(() => renderChatMarkdown(visibleText, files), [visibleText, files]);
  if (!visibleText) return null;
  return <div dir="auto" className={`message-text chat-markdown${commentary ? " assistant-process-commentary" : ""}`} onClick={event => {
    const action = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-chat-file]") : null;
    if (action?.dataset.chatFile) onFile?.(action.dataset.chatFile);
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function MessageCode({ code, language, copied, onCopy }: {
  code: string; language: string; copied: boolean; onCopy: () => void;
}) {
  const text = useUiText();
  return <div className="message-code">
    <div className="message-code-head"><span className="message-code-language">{language}</span>
      <button type="button" className={copied ? "copied" : undefined} title={text(copied ? "codeCopied" : "copyCode")} onClick={event => {
        event.stopPropagation(); onCopy();
      }}><CopyGlyph copied={copied} /><span className="message-code-copy-label">{text(copied ? "copied" : "copy")}</span></button>
    </div><pre className="message-code-body"><code>{code}</code></pre>
  </div>;
}

function useCopyText(text: string) {
  const [copied, setCopied] = useState(false), [error, setError] = useState(false);
  const copy = () => void writeClipboardText(text).then(() => { setCopied(true); setError(false); })
    .catch(() => { setCopied(false); setError(true); });
  return { copied, error, copy };
}

export function CopyMessage({ text }: { text: string }) {
  const translate = useUiText();
  const { copied, error, copy } = useCopyText(text);
  return <><button type="button" className={copied ? "copied" : undefined} title={translate(copied ? "copied" : "copyMessage")} onClick={copy}>
    <CopyGlyph copied={copied} /><span>{translate(copied ? "copied" : "copy")}</span>
  </button>{error && <small role="status">{translate("selectMessageToCopy")}</small>}</>;
}

function ReadOnlyCode({ code, language }: { code: string; language: string }) {
  const text = useUiText();
  const { copied, error, copy } = useCopyText(code);
  return <><MessageCode code={code} language={language} copied={copied} onCopy={copy} />
    {error && <small role="status">{text("selectCodeToCopy")}</small>}</>;
}

/** Delivered text comes from another workspace; its relative paths have no meaning here. */
export function DeliveredMessageText({ text }: { text: string }) {
  const blocks = useMemo(() => splitMarkdownCodeBlocks(text, false), [text]);
  return blocks.map((block, index) => block.type === "code"
    ? <ReadOnlyCode key={index} code={block.code} language={codeBlockLanguage(block)} />
    : block.type === "text" ? <LinkedText key={index} text={block.text} /> : null);
}
