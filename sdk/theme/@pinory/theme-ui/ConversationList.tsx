import { useRef } from "react";
import { Pin, PinOff } from "lucide-react";
import { useTapButton } from "./tap-button";
type Row = { id: string; title: string; depth: number };
type Text = (key: "deleteScheduledSessionNote" | "deleteBotSessionNote" | "deleteSessionNote" | "deleteSession" |
  "deleteAgentSession" | "cancelScheduledSessionWork" | "delete" | "cancel" | "sessionName" | "sessionList" |
  "pinnedSessions" | "pinned" | "untitledSession" | "expandSubsessions" | "collapseSubsessions" | "pinSession" |
  "unpinSession" | "rename" | "readingSessions" | "reading" | "moreSessions", args?: { name: string }) => string;

export type ConversationEditing<Session extends Row> = {
  deletingSessionId: string | null;
  renamingSessionId?: string | null;
  sessionNameDraft?: string;
  onStartRename?: (session: Session) => void;
  onStartDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onCancelDelete: () => void;
  onSessionNameDraftChange?: (value: string) => void;
  onApplyRename?: () => void;
  onCancelRename?: () => void;
  deleting?: boolean;
  botConversation?: boolean;
  botSchedules?: boolean;
};

export type ConversationListProps<Session extends Row> = {
  sessions: readonly Session[];
  pinnedSessions?: readonly Session[];
  onTogglePin?: (id: string, pinned: boolean) => void;
  pinError?: string;
  activeSessionId?: string;
  collapsedSessionIds?: Readonly<Record<string, boolean>>;
  hasSessionChildren?: (session: Session) => boolean;
  onSelect: (id: string) => void;
  onToggleCollapsed?: (id: string) => void;
  editing?: ConversationEditing<Session>;
  loading?: boolean;
  error?: string;
  notice?: string;
  loadMore?: () => void;
  moreLoading?: boolean;
};

function RenameIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
}

function DeleteIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 15H6L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>;
}

export function ConversationEditor<Session extends Row>({ session, editing, text }: {
  session: Session; editing: ConversationEditing<Session>; text: Text;
}) {
  const focused = useRef(false);
  const focusRename = (input: HTMLInputElement | null) => {
    if (!input || focused.current) return;
    focused.current = true;
    input.focus();
    input.select();
  };
  return editing.deletingSessionId === session.id ? <>
          <span className="session-delete-text" title={text(editing.botSchedules ? "deleteScheduledSessionNote" : editing.botConversation ? "deleteBotSessionNote" : "deleteSessionNote")}>
            {text(editing.botConversation ? "deleteSession" : "deleteAgentSession", { name: session.title })}
            {editing.botSchedules && <small className="bot-session-delete-note">{text("cancelScheduledSessionWork")}</small>}</span>
          <span className="session-inline-actions" onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
            <button type="button" disabled={editing.deleting} onClick={event => { event.stopPropagation(); editing.onConfirmDelete(session.id); }}>{text("delete")}</button>
            <button type="button" disabled={editing.deleting} onClick={event => { event.stopPropagation(); editing.onCancelDelete(); }}>{text("cancel")}</button>
          </span>
        </> : editing.renamingSessionId === session.id ? <input
          className="session-rename-input"
          type="text"
          ref={focusRename}
          aria-label={text("sessionName")}
          value={editing.sessionNameDraft}
          onClick={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onChange={event => editing.onSessionNameDraftChange?.(event.currentTarget.value)}
          onBlur={editing.onApplyRename}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              editing.onApplyRename?.();
            } else if (event.key === "Escape") {
              event.preventDefault();
              editing.onCancelRename?.();
            }
          }}
        /> : null;
}

export function ConversationList<Session extends Row>(props: ConversationListProps<Session> & {
  text: Text; describe: (session: Session) => string;
  renderEditor?: (session: Session) => React.ReactNode;
}) {
  const { editing, text } = props;
  const tap = useTapButton();
  const pinnedIds = new Set(props.pinnedSessions?.map(session => session.id));
  return <section className="sidebar-section sessions-section" aria-label={text("sessionList")}>
    {!!props.pinnedSessions?.length && <div className="workspace-pinned-sessions" aria-label={text("pinnedSessions")} role="group">
      <span>{text("pinned")}</span>
      {props.pinnedSessions.map(session => <button key={session.id} type="button"
        aria-current={session.id === props.activeSessionId ? "page" : undefined}
        title={session.title} onClick={() => props.onSelect(session.id)}>{session.title || text("untitledSession")}</button>)}
    </div>}
    <div className="sessions-list">
      {props.sessions.map(session => <div
        key={session.id}
        className={`session-item${session.id === props.activeSessionId ? " active" : ""}${session.depth > 0 ? " branch" : ""}${editing?.deletingSessionId === session.id ? " deleting" : ""}`}
        style={{ paddingLeft: 10 + session.depth * 12 }}
      >
        {editing && (editing.deletingSessionId === session.id || editing.renamingSessionId === session.id)
          ? (props.renderEditor ? props.renderEditor(session) : <ConversationEditor session={session} editing={editing} text={text} />) : <>
          <button className="session-main" type="button" aria-current={session.id === props.activeSessionId ? "true" : undefined}
            {...tap(() => props.onSelect(session.id))}>
            <span className="session-title-line">
              {session.depth > 0 && <span className="tree-mark">↳</span>}
              <strong>{session.title}</strong>
            </span>
            <span>{props.describe(session)}</span>
          </button>
          {props.hasSessionChildren?.(session) && <button
            className={`session-tree-toggle${props.collapsedSessionIds?.[session.id] ? " collapsed" : ""}`}
            type="button"
            title={text(props.collapsedSessionIds?.[session.id] ? "expandSubsessions" : "collapseSubsessions")}
            aria-label={text(props.collapsedSessionIds?.[session.id] ? "expandSubsessions" : "collapseSubsessions")}
            onClick={event => { event.stopPropagation(); props.onToggleCollapsed?.(session.id); }}
          ><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg></button>}
          {(editing || props.onTogglePin) && <span className="session-hover-actions">
            {props.onTogglePin && <button className="session-icon-action" type="button"
              title={text(pinnedIds.has(session.id) ? "unpinSession" : "pinSession")}
              aria-label={text(pinnedIds.has(session.id) ? "unpinSession" : "pinSession")}
              onClick={() => props.onTogglePin?.(session.id, !pinnedIds.has(session.id))}>
              {pinnedIds.has(session.id) ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
            </button>}
            {editing?.onStartRename && <button className="session-icon-action" type="button" title={text("rename")} aria-label={text("rename")} onClick={event => { event.stopPropagation(); editing.onStartRename?.(session); }}><RenameIcon /></button>}
            {editing && <button className="session-icon-action danger" type="button" title={text("delete")} aria-label={text("delete")} onClick={event => { event.stopPropagation(); editing.onStartDelete(session.id); }}><DeleteIcon /></button>}
          </span>}
        </>}
      </div>)}
      {props.loading && <p className="settings-note" role="status">{text("readingSessions")}</p>}
      {props.pinError && <p className="project-custom-error" role="status">{props.pinError}</p>}
      {props.error && <p className="project-custom-error" role="status">{props.error}</p>}
      {props.notice && <p className="settings-note" role="status">{props.notice}</p>}
      {props.loadMore && <div className="message-history-gate"><button type="button" disabled={props.moreLoading} onClick={props.loadMore}>
        {text(props.moreLoading ? "reading" : "moreSessions")}
      </button></div>}
    </div>
  </section>;
}
