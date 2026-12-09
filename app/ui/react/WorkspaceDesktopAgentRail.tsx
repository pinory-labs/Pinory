import { useEffect, useRef, useState, type ReactNode } from "react";
import { workspaceInteractionActions, type WorkspaceInteractionRule } from "../../../resources/extension-runtime/workspace-theme";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller";
import { botBadgeLabel, type AgentPickerEntry } from "../app/agent-picker-entries";
import type { Session } from "../app/types";
import { mutateAgentSession } from "../app/agent-session-mutation";
import { SessionEditor, SessionList, type SessionListEditing, type SessionListProps } from "./SessionList";
import { useBotSessions } from "./useBotSessions";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";
import { useUiText } from "../app/interface-messages";
import { useThemeText } from "./workspace-theme-text";

function agentData(entry: AgentPickerEntry, retiredLabel: string): ThemeViewRecord {
  const description = entry.description.trim();
  const [initial] = entry.name.trim();
  return { key: entry.key, fields: { name: entry.name, label: entry.name, description, initial: initial || "·",
    type: entry.bot?.state === "retired" ? retiredLabel : entry.bot ? botBadgeLabel(entry.bot) : "Agent", pending: Boolean(entry.bot?.invitationPending),
    note: description ? `${entry.name}\n${description}` : entry.name } };
}

function SessionDirectory({ views, entry, project, user, controller, live, choose, dismiss, syncBotEdit }: {
  views: WorkspaceViews;
  entry: AgentPickerEntry; project: string; user?: string; controller: AgentWorkspaceController;
  live?: SessionListProps; choose: (session?: string) => void; dismiss: () => void;
  syncBotEdit: (id: string, title?: string) => void;
}) {
  const text = useUiText();
  const [result, setResult] = useState<{ sessions: Session[]; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [remoteQuery, setRemoteQuery] = useState("");
  const [agentEdit, setAgentEdit] = useState<{ session: Session; kind: "rename" | "delete"; name: string }>();
  const agentSaving = useRef(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentError, setAgentError] = useState("");
  const filter = query.trim();
  useEffect(() => {
    if (!entry.bot) return;
    const timer = setTimeout(() => setRemoteQuery(filter), filter ? 250 : 0);
    return () => clearTimeout(timer);
  }, [entry.bot?.id, filter]);
  const readAgent = !live ? entry.agent?.id : undefined;
  const browseBot = useBotSessions(project, user, !live || remoteQuery ? entry.bot : undefined, undefined, remoteQuery,
    live ? syncBotEdit : undefined);
  useEffect(() => {
    if (!readAgent) return;
    const abort = new AbortController();
    void controller.readSessions(readAgent, abort.signal).then(sessions => {
      if (!abort.signal.aborted) setResult({ sessions });
    }, () => { if (!abort.signal.aborted) setResult({ sessions: [], failed: true }); });
    return () => abort.abort();
  }, [controller, readAgent, attempt]);
  const data = agentData(entry, text("botRetiredLabel"));
  const invited = Boolean(entry.bot?.invitationPending);
  const searchingBot = !!entry.bot && !!filter;
  const saveAgent = async () => {
    if (!agentEdit || agentSaving.current) return;
    const { session, kind, name } = agentEdit;
    const title = name.trim();
    if (kind === "rename" && (!title || title === session.title)) { setAgentEdit(undefined); return; }
    agentSaving.current = true;
    setAgentBusy(true);
    setAgentError("");
    try {
      await mutateAgentSession(session, kind === "delete" ? { delete: true } : { name: title });
      setResult(previous => previous && { ...previous,
        sessions: kind === "delete" ? previous.sessions.filter(row => row.id !== session.id)
          : previous.sessions.map(row => row.id === session.id ? { ...row, title } : row) });
      setAgentEdit(undefined);
    } catch (error) {
      setAgentError(error instanceof Error ? error.message : text("updateSessionFailed"));
    } finally {
      agentSaving.current = false;
      setAgentBusy(false);
    }
  };
  const agentEditor: SessionListEditing = {
    deletingSessionId: agentEdit?.kind === "delete" ? agentEdit.session.id : null,
    renamingSessionId: agentEdit?.kind === "rename" ? agentEdit.session.id : null,
    deleting: agentBusy, sessionNameDraft: agentEdit?.name,
    onStartRename: session => { if (!agentSaving.current) setAgentEdit({ session, kind: "rename", name: session.title }); },
    onStartDelete: id => {
      const session = result?.sessions.find(row => row.id === id);
      if (session && !agentSaving.current) setAgentEdit({ session, kind: "delete", name: session.title });
    },
    onSessionNameDraftChange: name => setAgentEdit(current => current && { ...current, name }),
    onApplyRename: () => void saveAgent(), onConfirmDelete: () => void saveAgent(),
    onCancelRename: () => setAgentEdit(undefined), onCancelDelete: () => setAgentEdit(undefined),
  };
  const list: Omit<SessionListProps, "onSelect"> = !searchingBot && live ? live : entry.bot ? {
    sessions: searchingBot && filter !== remoteQuery ? [] : browseBot.sessions, error: browseBot.error,
    loading: browseBot.loading || searchingBot && filter !== remoteQuery, activeSessionId: live?.activeSessionId,
    loadMore: filter === remoteQuery ? browseBot.loadMore : undefined, moreLoading: browseBot.moreLoading, editing: browseBot.editing,
  } : { sessions: result?.sessions ?? [], error: result?.failed ? text("readSessionsFailed") : (agentError || undefined), loading: !result, editing: agentEditor };
  const pinned = new Set(list.pinnedSessions?.map(session => session.id));
  const rows = [...(list.pinnedSessions ?? []), ...list.sessions.filter(session => !pinned.has(session.id))];
  const sessions = invited ? [] : filter && !entry.bot
    ? rows.filter(session => session.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) : rows;
  return views.panels.directory && <WorkspaceThemeView views={views} panel={views.panels.directory} model={{
    search: invited ? undefined : { query, change: setQuery },
    current: { ...data, fields: { ...data.fields, label: text(invited ? "showInvite" : "newConversationButton"),
      note: list.error ?? list.pinError ?? list.notice ?? (list.loading ? text("readingSessions")
        : filter && !sessions.length ? text("noMatches") : undefined) } },
    sources: { sessions: sessions.map(session => {
      const editor = list.editing;
      const editing = Boolean(editor && (editor.renamingSessionId === session.id || editor.deletingSessionId === session.id));
      return {
        key: session.id, fields: { name: session.title || text("untitledSession"), active: session.id === list.activeSessionId, editing,
          description: [session.time, session.branch].filter(Boolean).join(" · "), pinned: pinned.has(session.id) },
        invoke: () => choose(session.id), actions: {
          pin: list.onTogglePin && (() => list.onTogglePin?.(session.id, !pinned.has(session.id))),
          rename: editor?.onStartRename && (() => editor.onStartRename?.(session)),
          delete: editor && (() => editor.onStartDelete(session.id)),
        },
        slots: { "session-editor": editing && editor && <div className="workspace-inline-session-editor">
          <SessionEditor session={session} editing={editor} />
        </div> },
      };
    }) },
    actions: {
      "new-session": () => choose(), dismiss,
      retry: (!live || searchingBot) && (entry.bot ? list.error : result?.failed) ? () => {
        if (entry.bot) browseBot.refresh();
        else { setResult(undefined); setAttempt(value => value + 1); }
      } : undefined,
      "load-more": !list.moreLoading ? list.loadMore : undefined,
    },
    slots: { sessions: !invited && list.editing ? <details><summary>{text("manageSessions")}</summary><SessionList {...list} onSelect={choose} /></details> : undefined },
  }} />;
}

export function WorkspaceDesktopAgentRail({ views, side, panel, rules, project, user, controller, entries, active, live, picker, pickerOpen, choose, open, syncBotEdit }: {
  views: WorkspaceViews;
  side: "start" | "end"; panel: "start" | "end" | "inline"; rules?: readonly WorkspaceInteractionRule[];
  project: string; user?: string; controller: AgentWorkspaceController;
  entries: readonly AgentPickerEntry[]; active: string; live: SessionListProps; picker: ReactNode; pickerOpen: boolean;
  choose: (entry: AgentPickerEntry, session?: string) => Promise<boolean>; open: (entry: AgentPickerEntry) => void;
  syncBotEdit: (id: string, title?: string) => void;
}) {
  const text = useUiText();
  const [expanded, setExpanded] = useState<string>();
  const region = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const directory = useRef<HTMLElement>(null);
  const intent = useRef(0);
  const selected = pickerOpen || !expanded ? undefined : entries.find(entry => entry.key === expanded);
  const dismiss = (restore = false) => {
    intent.current++;
    setExpanded(undefined);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!selected) return;
    directory.current?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !region.current?.contains(event.target)) dismiss();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [Boolean(selected)]);
  const translate = useThemeText();
  const definition = views.panels.rail;
  if (!definition) return null;
  const activate = (entry: AgentPickerEntry) => {
    if (entry.bot?.sourceDetached) { dismiss(); open(entry); return; }
    if (document.activeElement instanceof HTMLButtonElement && region.current?.contains(document.activeElement))
      trigger.current = document.activeElement;
    intent.current++;
    const actions = workspaceInteractionActions(rules, "agent.select", { expanded: entry.key === selected?.key });
    if (actions.includes("directory.show")) setExpanded(entry.key);
    if (actions.includes("directory.hide")) dismiss(true);
    if (actions.includes("conversation.open")) open(entry);
  };
  return <nav ref={region} className="workspace-desktop-agents" data-theme-layout-region="agents" data-side={side} data-panel={panel} data-menu-open={Boolean(selected) || pickerOpen || undefined}
    aria-label={translate(definition.label)} onKeyDown={event => {
      if (selected && event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); dismiss(true); }
    }}>
    <WorkspaceThemeView views={views} panel={definition} model={{
      sources: { entries: entries.map(entry => {
        const data = agentData(entry, text("botRetiredLabel"));
        return { ...data, fields: { ...data.fields, active: entry.key === active, expanded: entry.key === selected?.key },
          invoke: () => activate(entry) };
      }) },
      slots: { "project-management": <div className="workspace-desktop-agent-project" onPointerDownCapture={() => dismiss()}>{picker}</div> },
    }} />
    {selected && <section ref={directory} tabIndex={-1} className="desktop-agent-sessions" aria-label={text("sessionsFor", { name: selected.name })}>
      <SessionDirectory views={views} key={selected.key} entry={selected} project={project} user={user} controller={controller}
        live={selected.key === active ? live : undefined} choose={session => {
          const token = ++intent.current;
          void choose(selected, session).then(opened => {
            if (opened && token === intent.current && workspaceInteractionActions(rules, "session.opened").includes("directory.hide")) dismiss();
          });
        }}
        dismiss={() => dismiss(true)} syncBotEdit={syncBotEdit} />
    </section>}
  </nav>;
}
