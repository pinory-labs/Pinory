import { useUiText } from "../app/interface-messages";
import { useEffect, useState, type ReactNode } from "react";
import type { ChatMessage, MessagePage } from "../app/types";
import { messageDisplayBlocks } from "../app/workspace-message-format";

/** Read the existing authenticated session API, without selecting an Agent,
 * resuming a runtime or starting another generation. Mounted only on demand. */
export function WorkSessionTranscript({ projectId, agentId, sessionId, refreshKey = 0, active = false }: { projectId: string; agentId: string; sessionId: string; refreshKey?: number; active?: boolean }) {
  const text = useUiText();
  const [page, setPage] = useState<MessagePage | null>(null);
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setError(undefined); setReading(true);
    const query = new URLSearchParams({ projectId, agentId, view: "chat", limit: "120" });
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}?${query}`, { signal: controller.signal }).then(async response => {
      const value = await response.json(); if (!response.ok) throw Error(value.error);
      if (!controller.signal.aborted) setPage(value.messagePage);
    }).catch(reason => { if (!controller.signal.aborted) setError(String(reason.message ?? reason)); })
      .finally(() => { if (!controller.signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [projectId, agentId, sessionId, revision, refreshKey]);
  const toolResults = new Map(page?.messages.filter(message => message.role === "tool" && message.toolCallId).map(message => [message.toolCallId!, message]));
  const toolCalls = new Set(page?.messages.flatMap(message => messageDisplayBlocks(message).flatMap(block => block.type === "toolCall" ? [block.toolCallId] : [])));
  const renderMessage = (message: ChatMessage): ReactNode => messageDisplayBlocks(message).map((block, index) => {
    if (block.type === "text") return <p key={index}>{block.text}</p>;
    if (block.type === "thinking") return <details key={index}><summary>{text("thinkingLabel")}</summary><pre>{block.thinking}</pre></details>;
    if (block.type === "toolCall") {
      if (message.role !== "assistant") return null;
      const result = toolResults.get(block.toolCallId);
      return <details key={index} className="work-session-tool" data-failed={result?.isError || undefined}><summary><strong>{block.toolName}</strong>
        <span>{result ? result.isError ? text("activityFailed") : text("activityCompleted") : active ? text("executingLabel") : text("noToolResult")}</span></summary>
        <pre>{JSON.stringify(block.input, null, 2)}</pre>{result && renderMessage(result)}</details>;
    }
    if (block.type === "code") return <pre key={index}>{block.code}</pre>;
    if (block.type === "attachment") return <p key={index}>{block.name}{block.path ? ` · ${block.path}` : ""}</p>;
    if (block.type === "image" || block.type === "video") return <p key={index}>[{block.type === "image" ? text("imageLabel") : text("videoLabel")}]</p>;
    return null;
  });
  return <section className="work-session-transcript" aria-label={text("workTranscript")}>
    <div className="work-session-toolbar"><button type="button" aria-label={text("refreshWorkTranscript")} title={text("refreshWorkTranscript")} disabled={reading} onClick={() => setRevision(value => value + 1)}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 6a5 5 0 1 0 .2 3M13 2v4H9" /></svg></button></div>
    {error !== undefined && <p role="alert" className="collaboration-error">{error || text("workConversationLoadFailed")}</p>}
    {!page && error === undefined && <p role="status">{text("workConversationLoading")}</p>}
    <div className="work-session-body">{page?.hasMoreBefore && <p className="collaboration-note">{text("recentWorkOnly")}</p>}
    {page?.messages.filter(message => message.role === "assistant" || message.role === "tool" && !toolCalls.has(message.toolCallId ?? "")).map(message => <article key={message.id}>
      {message.role === "tool" ? <details><summary>{text("toolResultPrefix")} {message.toolName}</summary>{renderMessage(message)}</details> : renderMessage(message)}
      {message.errorMessage && <p className="collaboration-error" role="alert">{message.errorMessage}</p>}
    </article>)}
    {page && !page.messages.some(message => message.role === "assistant" || message.role === "tool") && <p className="collaboration-note">{text("workTranscriptEmpty")}</p>}
    </div>
  </section>;
}
