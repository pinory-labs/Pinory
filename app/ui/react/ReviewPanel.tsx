import { useUiText } from "../app/interface-messages";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GitReviewFile, GitReviewFileStatus, GitReviewSummary, TurnReviewFile, TurnReviewSummary } from "../app/types";
import { Check, FileText, RefreshCw, Undo2 } from "lucide-react";

type GitReviewDiff = { path: string; content: string; truncated: boolean };
type GitReviewAction = "stage" | "unstage" | "revert";
type ReviewMode = "turn" | "git";

export type ReviewPanelProps = {
  projectId: string;
  agentId?: string;
  turn: TurnReviewSummary | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onUpdated?: () => void;
};

export function ReviewPanel(props: ReviewPanelProps) {
  const text = useUiText();
  const [mode, setMode] = useState<ReviewMode>("turn");
  const [selectedPath, setSelectedPath] = useState("");
  const [diff, setDiff] = useState<GitReviewDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [mutating, setMutating] = useState(false);
  const [undoError,setUndoError]=useState("");
  const [gitSummary, setGitSummary] = useState<GitReviewSummary>();
  const [gitError, setGitError] = useState("");
  const gitRequest = useRef<AbortController | undefined>(undefined);
  const diffRequest = useRef(0);
  const undoScope = useRef(0);
  const turnSessionId = props.turn?.sessionId;
  const turnFiles = props.turn?.files ?? [];
  const gitFiles = gitSummary?.files ?? [];
  const activeFiles = mode === "turn" ? turnFiles : gitFiles;
  const activeAdditions = mode === "turn" ? props.turn?.additions ?? 0 : gitSummary?.additions ?? 0;
  const activeDeletions = mode === "turn" ? props.turn?.deletions ?? 0 : gitSummary?.deletions ?? 0;
  const hasStaged = gitFiles.some(file => file.staged);
  const hasUnstaged = gitFiles.some(file => file.unstaged);
  const diffLines = useMemo(() => diff?.content.split("\n") ?? [], [diff?.content]);

  const resetSelection = useCallback(() => {
    diffRequest.current += 1;
    setSelectedPath("");
    setDiff(null);
    setDiffLoading(false);
    setDiffError("");
    setUndoError("");
  }, []);

  useLayoutEffect(() => {
    setMode("turn");
    resetSelection();
    setMutating(false);
    return () => { undoScope.current++; };
  }, [props.projectId, props.agentId, turnSessionId, resetSelection]);

  useLayoutEffect(() => {
    setGitSummary(undefined);
    setGitError("");
    setMutating(false);
    return () => { gitRequest.current?.abort(); gitRequest.current = undefined; };
  }, [props.projectId]);

  useLayoutEffect(() => {
    const files = mode === "git" ? gitFiles : turnFiles;
    if (selectedPath && !files.some(file => file.path === selectedPath)) resetSelection();
  }, [mode, selectedPath, gitFiles, turnFiles, resetSelection]);

  useEffect(() => () => { diffRequest.current += 1; }, []);

  const loadGit = async () => {
    gitRequest.current?.abort();
    const request = new AbortController();
    gitRequest.current = request;
    setGitError("");
    try {
      const params = new URLSearchParams({ projectId: props.projectId, source: "git" });
      const response = await fetch(`/api/review?${params}`, { signal: request.signal });
      const data = await response.json() as GitReviewSummary;
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (!request.signal.aborted) setGitSummary(data);
    } catch (error) {
      if (!request.signal.aborted) setGitError(error instanceof Error ? error.message : String(error));
    }
  };

  const setReviewMode = (nextMode: ReviewMode) => {
    if (mode === nextMode) return;
    setMode(nextMode);
    resetSelection();
    if (nextMode === "git" && !gitSummary) void loadGit();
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
    const params = new URLSearchParams({ projectId: props.projectId, sessionId: turnSessionId, path: file.path });
    if (props.agentId) params.set("agentId", props.agentId);
    void selectFile(file.path, `/api/review/turn-diff?${params}`);
  };

  const selectGitFile = (file: GitReviewFile) => {
    void selectFile(file.path, `/api/review/diff?projectId=${encodeURIComponent(props.projectId)}&path=${encodeURIComponent(file.path)}`);
  };

  const undoFile=async(file:TurnReviewFile)=>{
    if(!turnSessionId||!file.undoToken||!window.confirm(text("turnUndoConfirm",{path:file.path})))return;
    const scope=undoScope.current;
    setMutating(true);setUndoError("");
    const params=new URLSearchParams({projectId:props.projectId,sessionId:turnSessionId,...(props.agentId?{agentId:props.agentId}:{})});
    try{
      const result=await fetch(`/api/review/turn-undo?${params}`,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({path:file.path,token:file.undoToken})});
      if(!result.ok){const data=await result.json();throw new Error(data.error==="Review file changed"?text("turnUndoConflict"):text("turnUndoFailed"));}
      if(scope===undoScope.current){ props.onRefresh(); props.onUpdated?.(); }
    }catch(e){if(scope===undoScope.current)setUndoError(e instanceof Error?e.message:text("turnUndoFailed"));}
    finally{if(scope===undoScope.current)setMutating(false);}
  };

  const runAction = async (action: GitReviewAction, path?: string) => {
    if (action === "revert") {
      const target = path ? `“${path}”` : text("allWorkspaceChanges");
      if (!window.confirm(text("discardChangesConfirm", { v1: target }))) return;
    }
    setMutating(true);
    setDiffError("");
    const scope = gitRequest.current;
    try {
      const response = await fetch("/api/review/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: props.projectId, action, ...(path ? { path } : {}) })
      });
      const data = await response.json() as GitReviewSummary;
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (scope?.signal.aborted) return;
      setGitSummary(data);
      props.onUpdated?.();
      const selected = selectedPath && data.files.find(file => file.path === selectedPath);
      if (selected) selectGitFile(selected);
      else resetSelection();
    } catch (error) {
      if (!scope?.signal.aborted) setDiffError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!scope?.signal.aborted) setMutating(false);
    }
  };

  return <section className="review-panel" aria-label={text("fileChangeReview")}>
    <header className="review-panel-head">
      <span>
        <strong>{text("reviewFileCount",{count:activeFiles.length})}</strong>
        {activeFiles.length > 0 && <em><b>+{activeAdditions}</b> <i>−{activeDeletions}</i></em>}
      </span>
      <button type="button" title={text("refreshChanges")} aria-label={text("refreshChanges")} disabled={mutating || mode === "turn" && props.loading}
        onClick={mode === "git" ? () => void loadGit() : props.onRefresh}>
        <RefreshCw aria-hidden="true"/>
      </button>
    </header>

    <div className="review-mode-switch" role="tablist" aria-label={text("reviewScope")}>
      <button type="button" role="tab" aria-selected={mode === "turn"} className={mode === "turn" ? "active" : ""} onClick={() => setReviewMode("turn")}>
        {text("currentTurn")} <span>{turnFiles.length}</span>
      </button>
      <button type="button" role="tab" aria-selected={mode === "git"} className={mode === "git" ? "active" : ""} onClick={() => setReviewMode("git")}>
        {text("workspaceLabel")} {gitSummary?.repository && <span>{gitFiles.length}</span>}
      </button>
    </div>

    {mode === "turn" && (props.error || props.turn?.error) ? <div className="review-panel-empty error">{props.error || props.turn?.error}</div>
      : mode === "git" && gitError ? <div className="review-panel-empty error">{gitError}</div>
      : (mode === "git" && !gitSummary || mode === "turn" && props.loading && !props.turn) ? <div className="review-panel-empty">{text("changesLoading")}</div>
      : mode === "turn" && activeFiles.length === 0 ? <div className="review-panel-empty">{text("noRecentFileEdits")}</div>
      : mode === "git" && !gitSummary?.repository ? <div className="review-panel-empty">{text("notGitRepository")}</div>
      : mode === "git" && activeFiles.length === 0 ? <div className="review-panel-empty">{text("gitNoChanges")}</div>
      : <>
        {mode === "turn" && props.turn?.truncated && <div className="review-notice">{text("reviewTurnTruncated")}</div>}

        {mode === "git" && <div className="review-actions">
          {hasUnstaged && <button type="button" title={text("stageAll")} disabled={mutating} onClick={() => void runAction("stage")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg><span>{text("stageAll")}</span>
          </button>}
          {hasStaged && <button type="button" title={text("unstageAll")} disabled={mutating} onClick={() => void runAction("unstage")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg><span>{text("unstageAction")}</span>
          </button>}
          <button className="danger" type="button" title={text("discardAllChanges")} disabled={mutating} onClick={() => void runAction("revert")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg><span>{text("discardAll")}</span>
          </button>
        </div>}

        <div className="review-file-list">
          {mode === "turn" ? turnFiles.map(file => <div key={file.path} className={`review-file-row${selectedPath === file.path ? " selected" : ""}`}>
            <button className="review-file-main" type="button" onClick={() => selectTurnFile(file)}>
              <FileText className="review-document-icon" aria-hidden="true"/>
              <ReviewPath path={file.path}/>
              <span className="review-file-stats">{file.additions > 0 && <b>+{file.additions}</b>}{file.deletions > 0 && <i>-{file.deletions}</i>}</span>
            </button>
            {file.undone?<span className="review-undone" title={text("turnUndone")}><Check size={14}/>{text("turnUndone")}</span>:
              <button type="button" className="review-undo" aria-label={text("turnUndoFile",{path:file.path})}
                title={file.undoToken?text("turnUndoFile",{path:file.path}):text("turnUndoUnavailable")}
                aria-disabled={mutating||!file.undoToken} onClick={()=>{if(!mutating&&file.undoToken)void undoFile(file);else if(!file.undoToken)setUndoError(text("turnUndoUnavailable"));}}><Undo2 size={16}/></button>}
          </div>) : gitFiles.map(file => <div key={file.path} className={`review-file-row${selectedPath === file.path ? " selected" : ""}`}>
            <button className="review-file-main" type="button" onClick={() => selectGitFile(file)}>
              <span className="review-file-status" data-status={file.status}>{gitStatusShort(file.status)}</span>
              <ReviewPath path={file.path}/>
              {file.binary ? <span className="review-file-binary">BIN</span> : <span className="review-file-stats">{file.additions > 0 && <b>+{file.additions}</b>}{file.deletions > 0 && <i>-{file.deletions}</i>}</span>}
            </button>
            <span className="review-file-actions">
              {file.unstaged && <button type="button" title={text("stageFile")} disabled={mutating} onClick={() => void runAction("stage", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg></button>}
              {file.staged && <button type="button" title={text("unstageAction")} disabled={mutating} onClick={() => void runAction("unstage", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg></button>}
              <button className="danger" type="button" title={text("discardFileChanges")} disabled={mutating} onClick={() => void runAction("revert", file.path)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg></button>
            </span>
          </div>)}
        </div>

        {undoError&&<div role="alert" className="review-notice">{undoError}</div>}
        <div className="review-diff">
          {selectedPath && <header><strong title={selectedPath}>{selectedPath}</strong>{diff?.truncated && <span>{text("diffTruncated")}</span>}</header>}
          {diffLoading ? <div className="review-diff-empty">{text("diffLoading")}</div>
            : diffError ? <div className="review-diff-empty error">{diffError}</div>
            : diff ? <pre><code>{diffLines.map((line, index) => <span key={index} className={diffLineClass(line)}>{line || " "}</span>)}</code></pre>
            : <div className="review-diff-empty">{text("chooseFileForDiff")}</div>}
        </div>
      </>}
  </section>;
}

function gitStatusShort(status: GitReviewFileStatus): string {
  return ({ modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!" })[status];
}

function ReviewPath({path}:{path:string}){
  const slash=path.lastIndexOf("/");
  return <span className="review-file-path" title={path}><span>{path.slice(slash+1)}</span>
    {slash>=0&&<small>{path.slice(0,slash)}</small>}</span>;
}

function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "added";
  if (line.startsWith("-") && !line.startsWith("---")) return "removed";
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("# ")) return "meta";
  return "";
}
