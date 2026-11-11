import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GitReviewFile, GitReviewFileStatus, GitReviewSummary, TurnReviewFile } from "../app/types";

type GitReviewDiff = { path: string; content: string; truncated: boolean };
type GitReviewAction = "stage" | "unstage" | "revert";
type ReviewMode = "turn" | "git";

export type ReviewPanelProps = {
  projectId: string;
  summary: GitReviewSummary | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onUpdated: (summary: GitReviewSummary) => void;
};

export function ReviewPanel(props: ReviewPanelProps) {
  const [mode, setMode] = useState<ReviewMode>("turn");
  const [selectedPath, setSelectedPath] = useState("");
  const [diff, setDiff] = useState<GitReviewDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [mutating, setMutating] = useState(false);
  const diffRequest = useRef(0);
  const turnSessionId = props.summary?.turn?.sessionId;
  const turnFiles = props.summary?.turn?.files ?? [];
  const gitFiles = props.summary?.files ?? [];
  const activeFiles = mode === "turn" ? turnFiles : gitFiles;
  const activeAdditions = mode === "turn" ? props.summary?.turn?.additions ?? 0 : props.summary?.additions ?? 0;
  const activeDeletions = mode === "turn" ? props.summary?.turn?.deletions ?? 0 : props.summary?.deletions ?? 0;
  const hasStaged = gitFiles.some(file => file.staged);
  const hasUnstaged = gitFiles.some(file => file.unstaged);
  const diffLines = useMemo(() => diff?.content.split("\n") ?? [], [diff?.content]);

  const resetSelection = useCallback(() => {
    diffRequest.current += 1;
    setSelectedPath("");
    setDiff(null);
    setDiffLoading(false);
    setDiffError("");
  }, []);

  useLayoutEffect(() => {
    setMode("turn");
    resetSelection();
  }, [props.projectId, turnSessionId, resetSelection]);

  useLayoutEffect(() => {
    if (mode === "git" && !props.summary?.repository) setMode("turn");
    const files = mode === "git" && props.summary?.repository ? gitFiles : turnFiles;
    if (selectedPath && !files.some(file => file.path === selectedPath)) resetSelection();
  }, [props.summary, mode, selectedPath, gitFiles, turnFiles, resetSelection]);

  useEffect(() => () => { diffRequest.current += 1; }, []);

  const setReviewMode = (nextMode: ReviewMode) => {
    if (mode === nextMode) return;
    setMode(nextMode);
    resetSelection();
  };

  const selectFile = async (path: string, url: string) => {
    setSelectedPath(path);
    setDiff(null);
    setDiffError("");
    setDiffLoading(true);
    const request = ++diffRequest.current;
    try {
      const response = await fetch(url);
      const data = await response.json() as GitReviewDiff & { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (request === diffRequest.current) setDiff(data);
    } catch (error) {
      if (request === diffRequest.current) setDiffError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === diffRequest.current) setDiffLoading(false);
    }
  };

  const selectTurnFile = (file: TurnReviewFile) => {
    if (!turnSessionId) return;
    void selectFile(file.path, `/api/review/turn-diff?projectId=${encodeURIComponent(props.projectId)}&sessionId=${encodeURIComponent(turnSessionId)}&path=${encodeURIComponent(file.path)}`);
  };

  const selectGitFile = (file: GitReviewFile) => {
    void selectFile(file.path, `/api/review/diff?projectId=${encodeURIComponent(props.projectId)}&path=${encodeURIComponent(file.path)}`);
  };

  const runAction = async (action: GitReviewAction, path?: string) => {
    if (action === "revert") {
      const target = path ? `“${path}”` : "全部工作区改动";
      if (!window.confirm(`确定放弃${target}吗？此操作无法撤销。`)) return;
    }
    setMutating(true);
    setDiffError("");
    try {
      const response = await fetch("/api/review/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: props.projectId, action, ...(path ? { path } : {}) })
      });
      const data = await response.json() as Omit<GitReviewSummary, "turn"> & { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      props.onUpdated({ ...data, turn: props.summary?.turn ?? { sessionId: "", files: [], additions: 0, deletions: 0, truncated: false } });
      const selected = selectedPath && data.files.find(file => file.path === selectedPath);
      if (selected) selectGitFile(selected);
      else resetSelection();
    } catch (error) {
      setDiffError(error instanceof Error ? error.message : String(error));
    } finally {
      setMutating(false);
    }
  };

  return <section className="review-panel" aria-label="文件改动审核">
    <header className="review-panel-head">
      <span>
        <strong>改动审核</strong>
        {activeFiles.length > 0 && <em>{activeFiles.length} 个 · <b>+{activeAdditions}</b> <i>-{activeDeletions}</i></em>}
      </span>
      <button type="button" title="刷新改动" aria-label="刷新改动" disabled={props.loading} onClick={props.onRefresh}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6v5h-5"></path><path d="M4 18v-5h5"></path><path d="M18.5 9A7 7 0 0 0 6 6.5L4 11"></path><path d="M5.5 15A7 7 0 0 0 18 17.5l2-4.5"></path></svg>
      </button>
    </header>

    {props.summary && <div className="review-mode-switch" role="tablist" aria-label="审核范围">
      <button type="button" role="tab" aria-selected={mode === "turn"} className={mode === "turn" ? "active" : ""} onClick={() => setReviewMode("turn")}>
        本轮 <span>{props.summary.turn?.files.length ?? 0}</span>
      </button>
      {props.summary.repository && <button type="button" role="tab" aria-selected={mode === "git"} className={mode === "git" ? "active" : ""} onClick={() => setReviewMode("git")}>
        工作区 <span>{props.summary.files.length}</span>
      </button>}
    </div>}

    {props.loading && !props.summary ? <div className="review-panel-empty">正在读取改动...</div>
      : props.error ? <div className="review-panel-empty error">{props.error}</div>
      : mode === "turn" && props.summary?.turn?.error ? <div className="review-panel-empty error">{props.summary.turn.error}</div>
      : mode === "turn" && activeFiles.length === 0 ? <div className="review-panel-empty">{props.summary?.repository ? "最近一轮没有可识别的 edit/write 修改。" : "最近一轮没有可识别的 edit/write 修改，当前目录也不是 Git 仓库。"}</div>
      : mode === "git" && activeFiles.length === 0 ? <div className="review-panel-empty">Git 工作区没有未提交改动。</div>
      : props.summary ? <>
        {mode === "turn" && props.summary.turn.truncated && <div className="review-notice">会话末尾过大，本轮改动列表可能不完整。</div>}

        {mode === "git" && <div className="review-actions">
          {hasUnstaged && <button type="button" title="全部暂存" disabled={mutating} onClick={() => void runAction("stage")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg><span>全部暂存</span>
          </button>}
          {hasStaged && <button type="button" title="全部取消暂存" disabled={mutating} onClick={() => void runAction("unstage")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg><span>取消暂存</span>
          </button>}
          <button className="danger" type="button" title="放弃全部改动" disabled={mutating} onClick={() => void runAction("revert")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg><span>全部放弃</span>
          </button>
        </div>}

        <div className="review-file-list">
          {mode === "turn" ? turnFiles.map(file => <div key={file.path} className={`review-file-row${selectedPath === file.path ? " selected" : ""}`}>
            <button className="review-file-main" type="button" onClick={() => selectTurnFile(file)}>
              <span className="review-file-status" data-status={file.operation}>{turnStatusShort(file.operation)}</span>
              <span className="review-file-path" title={file.path}>{file.path}</span>
              <span className="review-file-stats">{file.additions > 0 && <b>+{file.additions}</b>}{file.deletions > 0 && <i>-{file.deletions}</i>}</span>
            </button>
          </div>) : gitFiles.map(file => <div key={file.path} className={`review-file-row${selectedPath === file.path ? " selected" : ""}`}>
            <button className="review-file-main" type="button" onClick={() => selectGitFile(file)}>
              <span className="review-file-status" data-status={file.status}>{gitStatusShort(file.status)}</span>
              <span className="review-file-path" title={file.path}>{file.path}</span>
              {file.binary ? <span className="review-file-binary">BIN</span> : <span className="review-file-stats">{file.additions > 0 && <b>+{file.additions}</b>}{file.deletions > 0 && <i>-{file.deletions}</i>}</span>}
            </button>
            <span className="review-file-actions">
              {file.unstaged && <button type="button" title="暂存文件" disabled={mutating} onClick={() => void runAction("stage", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg></button>}
              {file.staged && <button type="button" title="取消暂存" disabled={mutating} onClick={() => void runAction("unstage", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg></button>}
              <button className="danger" type="button" title="放弃文件改动" disabled={mutating} onClick={() => void runAction("revert", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg></button>
            </span>
          </div>)}
        </div>

        <div className="review-diff">
          {selectedPath && <header><strong title={selectedPath}>{selectedPath}</strong>{diff?.truncated && <span>已截断</span>}</header>}
          {diffLoading ? <div className="review-diff-empty">正在读取差异...</div>
            : diffError ? <div className="review-diff-empty error">{diffError}</div>
            : diff ? <pre><code>{diffLines.map((line, index) => <span key={index} className={diffLineClass(line)}>{line || " "}</span>)}</code></pre>
            : <div className="review-diff-empty">选择文件查看差异。</div>}
        </div>
      </> : null}
  </section>;
}

function gitStatusShort(status: GitReviewFileStatus): string {
  return ({ modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!" })[status];
}

function turnStatusShort(operation: TurnReviewFile["operation"]): string {
  return ({ edited: "E", written: "W", mixed: "M" })[operation];
}

function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "added";
  if (line.startsWith("-") && !line.startsWith("---")) return "removed";
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("# ")) return "meta";
  return "";
}
