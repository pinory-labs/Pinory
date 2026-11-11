import type { Session } from "../app/types";

export type SessionListProps = {
  sessions: readonly Session[];
  activeSessionId: string;
  collapsedSessionIds: Readonly<Record<string, boolean>>;
  deletingSessionId: string | null;
  renamingSessionId: string | null;
  sessionNameDraft: string;
  hasSessionChildren: (session: Session) => boolean;
  onSelect: (id: string) => void;
  onToggleCollapsed: (id: string) => void;
  onStartRename: (session: Session) => void;
  onStartDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onCancelDelete: () => void;
  onSessionNameDraftChange: (value: string) => void;
  onApplyRename: () => void;
  onCancelRename: () => void;
  workSessionCount?: number;
  onOpenWorkSessions?: (anchor: HTMLButtonElement) => void;
};

function RenameIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
}

function DeleteIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 15H6L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>;
}

/** React rendering for the existing project-scoped conversation list. */
export function SessionList(props: SessionListProps) {
  return <section className="sidebar-section sessions-section">
    <div className="sessions-list">
      {props.sessions.map(session => <div
        key={session.id}
        className={`session-item${session.id === props.activeSessionId ? " active" : ""}${session.depth > 0 ? " branch" : ""}${props.deletingSessionId === session.id ? " deleting" : ""}`}
        style={{ paddingLeft: 10 + session.depth * 12 }}
        onClick={() => props.onSelect(session.id)}
      >
        {props.deletingSessionId === session.id ? <>
          <span className="session-delete-text">删除“{session.title}”？</span>
          <span className="session-inline-actions" onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
            <button type="button" onClick={event => { event.stopPropagation(); props.onConfirmDelete(session.id); }}>删除</button>
            <button type="button" onClick={event => { event.stopPropagation(); props.onCancelDelete(); }}>取消</button>
          </span>
        </> : props.renamingSessionId === session.id ? <input
          className="session-rename-input"
          type="text"
          autoFocus
          value={props.sessionNameDraft}
          onClick={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onChange={event => props.onSessionNameDraftChange(event.currentTarget.value)}
          onBlur={props.onApplyRename}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onApplyRename();
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onCancelRename();
            }
          }}
        /> : <>
          <span className="session-main">
            <span className="session-title-line">
              {session.depth > 0 && <span className="tree-mark">↳</span>}
              <strong>{session.title}</strong>
            </span>
            <span>{session.time} · {session.branch}</span>
          </span>
          {props.hasSessionChildren(session) && <button
            className={`session-tree-toggle${props.collapsedSessionIds[session.id] ? " collapsed" : ""}`}
            type="button"
            title={props.collapsedSessionIds[session.id] ? "展开子会话" : "收起子会话"}
            aria-label={props.collapsedSessionIds[session.id] ? "展开子会话" : "收起子会话"}
            onClick={event => { event.stopPropagation(); props.onToggleCollapsed(session.id); }}
          ><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg></button>}
          <span className="session-hover-actions">
            <button className="session-icon-action" type="button" title="改名" aria-label="改名" onClick={event => { event.stopPropagation(); props.onStartRename(session); }}><RenameIcon /></button>
            <button className="session-icon-action danger" type="button" title="删除" aria-label="删除" onClick={event => { event.stopPropagation(); props.onStartDelete(session.id); }}><DeleteIcon /></button>
          </span>
        </>}
      </div>)}
    </div>
    {!!props.workSessionCount && <button className="work-sessions-link" type="button" onClick={event => props.onOpenWorkSessions?.(event.currentTarget)}>工作会话</button>}
  </section>;
}
