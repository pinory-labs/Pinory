import { useContext, useEffect, useState } from "react";
import { CollaborationActivityContext } from "./collaboration-activity-context";
import { collaborationStatus } from "../app/collaboration-controller";
import type { CollaborationActivity } from "../app/tool-activity";
import { WorkSessionTranscript } from "./WorkSessionTranscript";

export function CollaborationActivityDetails({ activity, input, result }: { activity: CollaborationActivity; input: string; result: string }) {
  const context = useContext(CollaborationActivityContext)!;
  const { load, close, busy } = context;
  const entry = context.details[activity.callId];
  const detail = entry?.task, loading = entry?.loading, error = entry?.error || context.error;
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
  const branches = detail?.branches.filter(branch => activity.keys.includes(branch.key)) ?? [];
  useEffect(() => { void load(activity); return () => close(activity.callId); }, [load, close, activity.callId, activity.taskId]);
  return <div className="collaboration-inline" aria-label="分工详情">
    {loading && <p className="collaboration-note" role="status">正在读取分工…</p>}
    {error && <p className="collaboration-error" role="alert">{error}<button type="button" onClick={() => void load(activity)}>重新读取</button></p>}
    {branches.map(branch => {
      const expanded = selectedBranch === branch.id || selectedBranch === null && branches.length === 1;
      const running = branch.status === "running" || branch.status === "queued";
      return <section key={branch.id} className="collaboration-step" data-state={branch.status}>
        {branches.length > 1 && <button type="button" className="collaboration-step-row" aria-expanded={expanded} onClick={() => setSelectedBranch(expanded ? "" : branch.id)}>
          <span className="collaboration-agent-mark" aria-hidden="true">{Array.from(branch.agentName)[0]}</span>
          <strong>{branch.agentName}</strong><span className="collaboration-step-instruction" title={branch.instruction}>{branch.instruction}</span>
          <small>{collaborationStatus(branch.status)}</small><span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
        </button>}
        {expanded && <div className="collaboration-step-content">
          {branch.error && <p className="collaboration-error" role="alert">{branch.error}</p>}
          <WorkSessionTranscript key={branch.sessionId} projectId={detail!.sourceProjectId} agentId={branch.agentId} sessionId={branch.sessionId} refreshKey={entry?.revision} active={running} />
          <footer>{branch.usage.requests > 0 && <span>{branch.usage.requests} 次请求 · 输出 {branch.usage.output.toLocaleString()} tokens</span>}
            {running && <button type="button" disabled={busy} onClick={() => void context.cancel(activity.callId, branch.id)}>停止分工</button>}</footer>
        </div>}
      </section>;
    })}
    <details className="collaboration-raw"><summary>原始调用</summary><pre>{input}</pre>{result && <pre>{result}</pre>}</details>
  </div>;
}
