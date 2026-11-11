import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { CollaborationController, collaborationFinished, collaborationProgress, collaborationStatus, type CollaborationContext, type CollaborationTaskSummary } from "../app/collaboration-controller";
import { DialogFrame } from "./DialogFrame";
import { WorkSessionTranscript } from "./WorkSessionTranscript";
import "./collaboration-center.css";

export type CollaborationCenterProps = CollaborationContext & {
  anchor?: HTMLElement | null;
  onView: (view: CollaborationContext["view"]) => void;
  onOrigin: (projectId: string, sessionId: string, agentId?: string) => void;
  onAppOrigin: (projectId: string, packageId: string) => void;
  onContinue: (projectId: string, sessionId: string, taskId: string, agentId?: string) => void;
  onPending: (count: number) => void;
  onRecords?: (count: number) => void;
  onDeleted: (sessionIds: string[]) => void;
};
export function CollaborationCenter(props: CollaborationCenterProps) {
  const callbacks = useRef(props); callbacks.current = props;
  const [controller] = useState(() => new CollaborationController(sessions => callbacks.current.onDeleted(sessions)));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { detail, tasks } = state;
  const [workSession, setWorkSession] = useState<string | null>(null);
  useEffect(() => setWorkSession(null), [detail?.id]);
  useEffect(() => {
    controller.start();
    const visibility = () => controller.setVisible(!document.hidden);
    visibility(); document.addEventListener("visibilitychange", visibility);
    return () => { document.removeEventListener("visibilitychange", visibility); controller.stop(); };
  }, [controller]);
  useEffect(() => controller.setContext(props), [controller, props.projectId, props.agentId, props.agents, props.sessionId, props.view, props.agentRunning]);
  const active = tasks.filter(task => !collaborationFinished(task));
  const finished = tasks.filter(collaborationFinished);
  const sessionTasks = active.filter(task => task.sourceProjectId === props.projectId && task.sourceSessionId === props.sessionId);
  const pending = active.filter(task => task.sourceProjectId === props.projectId).length;
  useEffect(() => callbacks.current.onPending(pending), [pending]);
  useEffect(() => callbacks.current.onRecords?.(tasks.length), [tasks.length, props.projectId, props.agentId]);
  const [listPosition, setListPosition] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    function position() {
      if (props.view !== "tasks" || detail || !props.anchor) return;
      const rect = props.anchor.getBoundingClientRect(), width = Math.min(400, window.innerWidth - 24);
      setListPosition({ "--collaboration-list-left": `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`,
        "--collaboration-list-top": `${Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 160))}px` } as CSSProperties);
    }
    position(); window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [props.view, props.anchor, detail?.id]);
  const dialogRoot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { dialogRoot.current?.querySelector<HTMLElement>(".dialog")?.focus({ preventScroll: true }); }, [detail?.id]);
  const close = () => { controller.back(); props.onView(null); };
  const open = (task: CollaborationTaskSummary) => { props.onView("tasks"); void controller.openTask(task); };
  const agentName = (id: string) => state.agents.find(agent => agent.id === id)?.name ?? "Agent";
  const taskButton = (task: CollaborationTaskSummary, completed = false) => <button key={task.id} type="button" className="collaboration-task" onClick={() => open(task)}>
    <strong>{task.title}</strong><span>{agentName(task.sourceAgentId)}{!completed && ` · ${task.members.map(member => member.agentName).join("、")}`}</span>
    <small>{collaborationStatus(task.status)} · {collaborationProgress(task)}</small>
  </button>;
  return <>
    {sessionTasks.length > 0 && <div className="collaboration-summary" aria-label="正在分工处理">
      <button type="button" onClick={() => open(sessionTasks[0]!)}>
        <span className="status-dot running" />分工任务<small>{sessionTasks.length} 项 · {sessionTasks.some(task => task.status === "needs_attention") ? "需要处理" : "处理中"}</small>
      </button>
    </div>}
    {props.view && createPortal(<div ref={dialogRoot} style={{ display: "contents" }}><DialogFrame
      title={detail ? "工作会话详情" : "工作会话"}
      subtitle="临时工作会话的分工与结果"
      backdropClass={!detail ? "collaboration-list-backdrop" : undefined} style={listPosition}
      panelClass={detail ? "collaboration-dialog collaboration-drawer" : "collaboration-dialog collaboration-list"}
      onClose={close}>
      {state.error && <p className="collaboration-error" role="alert">{state.error}</p>}
      {detail ? <>
        <button className="collaboration-back" type="button" onClick={controller.back}>‹ 返回工作会话列表</button>
        <h3>{detail.title}</h3><p className="collaboration-note">{agentName(detail.sourceAgentId)} 发起 · {collaborationStatus(detail.status)}</p>
        {!detail.branches.length && <p className="collaboration-note">已添加 {detail.members.map(member => member.agentName).join("、")}，等待主 Agent 安排分工。</p>}
        {detail.branches.map(branch => <article key={branch.id} className="collaboration-branch">
          <header><strong>{branch.agentName}</strong><small>{collaborationStatus(branch.status)} · 临时工作会话</small></header>
          <p>{branch.instruction}</p>{branch.error && <p className="collaboration-error">{branch.error}</p>}
          {branch.result && <details><summary>查看结果</summary><pre>{branch.result}</pre></details>}
          {branch.sessionId && <button type="button" aria-expanded={workSession===branch.id} onClick={() => setWorkSession(workSession===branch.id?null:branch.id)}>{workSession===branch.id?"收起工作过程":"查看工作过程"}</button>}
          {workSession===branch.id && <WorkSessionTranscript projectId={detail.sourceProjectId} agentId={branch.agentId} sessionId={branch.sessionId} />}
          {branch.usage.requests > 0 && <small>{branch.usage.requests} 次请求 · 输入 {(branch.usage.input + branch.usage.cacheRead + branch.usage.cacheWrite).toLocaleString()} · 缓存读取 {branch.usage.cacheRead.toLocaleString()} · 输出 {branch.usage.output.toLocaleString()}</small>}
          {detail.sourceProjectId === props.projectId && ["queued", "running"].includes(branch.status) && <button type="button" disabled={state.busy} onClick={() => void controller.cancel(branch.id)}>停止这个分工</button>}
        </article>)}
        <div className="collaboration-detail-actions">
          {detail.source.kind === "agent" ? <button type="button" onClick={() => { props.onOrigin(detail.sourceProjectId, detail.sourceSessionId, detail.sourceAgentId); close(); }}>回到来源会话</button>
            : detail.source.kind === "app" ? <button type="button" onClick={() => { props.onAppOrigin(detail.sourceProjectId, detail.source.id); close(); }}>打开来源应用</button> : <small>来源：{detail.source.id}</small>}
          {detail.source.kind === "agent" && detail.status === "needs_attention" && <button type="button" onClick={() => { props.onContinue(detail.sourceProjectId, detail.sourceSessionId, detail.id, detail.sourceAgentId); close(); }}>继续处理…</button>}
          {detail.sourceProjectId === props.projectId && !["completed", "cancelled"].includes(detail.status) && <button type="button" disabled={state.busy} onClick={() => void controller.cancel()}>停止全部</button>}
        </div>
        {detail.sourceProjectId === props.projectId && <div className="collaboration-delete">{state.confirmDelete ? <>
          <p>删除这项合作及它创建的工作会话，停止未完成分工。来源聊天与项目文件保留。</p>
          <button type="button" disabled={state.busy} onClick={() => void controller.remove()}>{state.busy ? "正在删除…" : "确认删除合作及工作会话"}</button>
          <button type="button" disabled={state.busy} onClick={() => controller.setConfirmDelete(false)}>取消</button>
        </> : <button type="button" onClick={() => controller.setConfirmDelete(true)}>删除合作…</button>}</div>}
      </> : <>
        <div className="collaboration-filters"><button type="button" className={!state.all ? "active" : undefined} onClick={() => controller.setAll(false)}>当前 Agent</button>
          <button type="button" className={state.all ? "active" : undefined} onClick={() => controller.setAll(true)}>项目内全部</button></div>
        {!tasks.length && <p className="collaboration-note">还没有工作会话。可以直接让 Agent 分工，或在 Skill 中指定。</p>}
        {active.map(task => taskButton(task))}
        {finished.length > 0 && <details className="collaboration-finished"><summary>已结束的合作 · {finished.length}</summary>{finished.map(task => taskButton(task, true))}</details>}
        {state.hasMore && <button type="button" onClick={controller.loadMore}>显示更多合作</button>}
        <div className="collaboration-cleanup">
          {state.confirmCleanup ? <>
            <label>结束超过 <input aria-label="工作记录保留天数" type="number" min="1" max="36500" step="1" value={state.cleanupDays} disabled={state.busy} onChange={event => controller.setCleanupDays(event.currentTarget.value)} /> 天</label>
            <p className="collaboration-note">清理{state.all ? "项目内全部 Agent" : "当前 Agent"}的已结束记录；进行中、待处理任务、来源会话与项目文件保留。</p>
            <button type="button" disabled={state.busy} onClick={() => void controller.cleanup()}>{state.busy ? "正在清理…" : "确认清理"}</button>
            <button type="button" disabled={state.busy} onClick={() => controller.setConfirmCleanup(false)}>取消</button>
          </> : tasks.length > 0 && <button type="button" disabled={state.busy} onClick={() => controller.setConfirmCleanup(true)}>按天清理已结束记录…</button>}
          {state.cleanupNotice && <p className="collaboration-note" role="status">{state.cleanupNotice}</p>}
        </div>
      </>}
    </DialogFrame></div>, document.querySelector(".app-shell") ?? document.body)}
  </>;
}
