import { useEffect, useState } from "react";
import type { ChatMessage, MessagePage } from "../app/types";
import { messageDisplayBlocks } from "../app/workspace-message-format";

/** Read the existing authenticated session API, without selecting an Agent,
 * resuming a runtime or starting another generation. Mounted only on demand. */
export function WorkSessionTranscript({ projectId, agentId, sessionId }: { projectId: string; agentId: string; sessionId: string }) {
  const [page, setPage] = useState<MessagePage | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setError("");
    const query = new URLSearchParams({ projectId, agentId, view: "chat", limit: "120" });
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}?${query}`, { signal: controller.signal }).then(async response => {
      const value = await response.json(); if (!response.ok) throw Error(value.error ?? "读取工作会话失败");
      if (!controller.signal.aborted) setPage(value.messagePage);
    }).catch(reason => { if (!controller.signal.aborted) setError(String(reason.message ?? reason)); });
    return () => controller.abort();
  }, [projectId, agentId, sessionId, revision]);
  const text = (message: ChatMessage) => messageDisplayBlocks(message).map((block, index) => {
    if (block.type === "text") return <p key={index}>{block.text}</p>;
    if (block.type === "thinking") return <details key={index}><summary>思考</summary><pre>{block.thinking}</pre></details>;
    if (block.type === "toolCall") return <details key={index}><summary>工具 · {block.toolName}</summary><pre>{JSON.stringify(block.input, null, 2)}</pre></details>;
    if (block.type === "code") return <pre key={index}>{block.code}</pre>;
    return null;
  });
  return <section className="work-session-transcript" aria-label="工作过程">
    <button type="button" onClick={() => setRevision(value => value + 1)}>刷新工作过程</button>
    {error && <p role="alert" className="collaboration-error">{error}</p>}
    {!page && !error && <p role="status">正在读取工作会话…</p>}
    {page?.hasMoreBefore && <p className="collaboration-note">显示最近 {page.messages.length} 条记录。</p>}
    {page?.messages.map(message => <article key={message.id}>
      <small>{message.role === "user" ? "分工指令" : message.role === "tool" ? `工具结果 · ${message.toolName ?? ""}` : message.role === "assistant" ? "Agent" : "系统"}</small>
      {text(message)}
    </article>)}
  </section>;
}
