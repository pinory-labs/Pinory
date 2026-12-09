import { useCallback, useEffect, useRef, useState } from "react";
import type { BotCard, BotSessionPage } from "../../shared/bots.ts";
import { botApi, botTargetPath } from "../app/bot-client.ts";
import { createClientId } from "../app/client-id.ts";
import { formatEventTime } from "../app/workspace-message-format.ts";
import type { Session } from "../app/types.ts";

type Directory = BotSessionPage & { scope: string; active?: string; loading: boolean; moreLoading?: boolean; error?: string;
  deletingId?: string; deleting?: boolean; notice?: string; rename?: { id: string; title: string } };
const empty = (scope: string): Directory => ({ scope, sessions: [], loading: true });

/** Adapts a Bot's server-side conversations to the workspace's existing session sidebar. */
export function useBotSessions(project: string, user: string | undefined, bot?: BotCard, initialSession?: string, search = "",
  onEdit?: (id: string, title?: string) => void) {
  const scope = JSON.stringify([project, user, bot?.kind, bot?.id, search]);
  const target = bot ? botTargetPath(bot) : "";
  const path = target ? `${target}/runs` : "";
  const ready = Boolean(path && !bot?.invitationPending && !bot?.sourceDetached);
  const [directory, setDirectory] = useState(() => empty(scope));
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(value => value + 1), []);
  const generation = useRef({ scope, value: 0 });
  const renamed = useRef<Promise<unknown>>(undefined);
  const current = directory.scope === scope ? directory : empty(scope);
  useEffect(() => {
    if (generation.current.scope !== scope) generation.current = { scope, value: 0 };
    setDirectory(previous => previous.scope === scope
      ? previous.active || !initialSession ? previous : { ...previous, active: initialSession }
      : { ...empty(scope), active: initialSession });
    if (!ready) return;
    const controller = new AbortController();
    const started = generation.current.value;
    void botApi<BotSessionPage>(project, path, "GET", undefined, controller.signal,
      { view: "conversations", ...(search && { search }) })
      .then(page => {
        if (controller.signal.aborted || started !== generation.current.value) return;
        setDirectory(previous => {
          if (previous.scope !== scope) return previous;
          const known = new Set(page.sessions.map(item => item.id));
          const keepOlder = previous.sessions.length > page.sessions.length && !!page.before;
          return { ...previous, scope, loading: false, error: undefined, active: previous.active ?? page.sessions[0]?.id ?? createClientId(),
            sessions: [...page.sessions, ...(keepOlder ? previous.sessions.filter(item => !known.has(item.id)) : [])],
            before: keepOlder ? previous.before : page.before };
        });
      }).catch(error => {
        if (!controller.signal.aborted) setDirectory(previous => previous.scope === scope
          ? { ...previous, loading: false, error: error.message, active: previous.active ?? createClientId() } : previous);
      });
    return () => controller.abort();
  }, [scope, ready, refresh, project, path, initialSession]);
  const select = (active: string) => setDirectory(previous => ({ ...(previous.scope === scope ? previous : empty(scope)), active }));
  const sessions: Session[] = current.sessions.map(item => ({
    id: item.id, title: item.title, time: formatEventTime(item.updatedAt), projectId: project, branch: "", depth: 0,
  }));
  const loadMore = async () => {
    if (!current.before || current.moreLoading) return;
    const before = current.before;
    const started = generation.current.value;
    setDirectory(previous => previous.scope === scope ? { ...previous, moreLoading: true, error: undefined } : previous);
    try {
      const page = await botApi<BotSessionPage>(project, path, "GET", undefined, undefined,
        { view: "conversations", before, ...(search && { search }) });
      setDirectory(previous => {
        if (previous.scope !== scope || previous.before !== before || started !== generation.current.value) return previous;
        const known = new Set(previous.sessions.map(item => item.id));
        return { ...previous, moreLoading: false, before: page.before, sessions: [...previous.sessions, ...page.sessions.filter(item => !known.has(item.id))] };
      });
    } catch (error) {
      setDirectory(previous => previous.scope === scope
        ? { ...previous, moreLoading: false, error: error instanceof Error ? error.message : "无法读取会话列表" } : previous);
    }
  };
  const syncEdit = (id: string, title?: string, notice?: string) => {
    if (generation.current.scope !== scope) return;
    generation.current.value++;
    setDirectory(previous => {
      if (previous.scope !== scope) return previous;
      const sessions = title === undefined ? previous.sessions.filter(item => item.id !== id)
        : previous.sessions.map(item => item.id === id ? { ...item, title } : item);
      return { ...previous, sessions, active: title === undefined && previous.active === id
        ? sessions[0]?.id ?? createClientId() : previous.active, moreLoading: false, notice };
    });
    reload();
  };
  const confirmDelete = async (id: string) => {
    if (!ready || current.deleting || current.deletingId !== id) return;
    setDirectory(previous => previous.scope === scope ? { ...previous, deleting: true, error: undefined } : previous);
    try {
      const result = await botApi<{ pending?: boolean }>(project, `${target}/conversations/${id}`, "DELETE");
      if (generation.current.scope !== scope) return;
      setDirectory(previous => previous.scope === scope ? { ...previous, deleting: false, deletingId: undefined } : previous);
      syncEdit(id, undefined, result.pending ? "已停止此会话的定时任务。作者主机收到请求后会清理会话。" : undefined);
      onEdit?.(id);
    } catch (error) {
      setDirectory(previous => previous.scope === scope ? { ...previous, deleting: false,
        error: error instanceof Error ? error.message : "无法删除会话" } : previous);
    }
  };
  const rename = () => {
    const entry = current.rename;
    if (!entry || renamed.current) return;
    const title = entry.title.trim().slice(0, 120);
    if (!title) {
      setDirectory(previous => previous.scope === scope ? { ...previous, rename: undefined } : previous);
      return;
    }
    renamed.current = botApi(project, `${target}/conversations/${entry.id}`, "PATCH", { title }).then(() => {
      if (generation.current.scope !== scope) return;
      setDirectory(previous => previous.scope === scope ? { ...previous, rename: undefined, error: undefined } : previous);
      syncEdit(entry.id, title);
      onEdit?.(entry.id, title);
    }).catch(error => {
      setDirectory(previous => previous.scope === scope ? { ...previous, rename: undefined, error: error.message } : previous);
    }).finally(() => { renamed.current = undefined; });
  };
  return { sessions, active: current.active ?? initialSession, loading: current.loading && ready, error: current.error, notice: current.notice, select, syncEdit,
    create: () => { const id = createClientId(); select(id); return id; }, refresh: reload,
    loadMore: current.before ? loadMore : undefined, moreLoading: current.moreLoading,
    editing: ready ? {
      botConversation: true, botSchedules: bot?.kind === "external", deletingSessionId: current.deletingId ?? null, deleting: current.deleting,
      renamingSessionId: current.rename?.id, sessionNameDraft: current.rename?.title,
      onStartRename: (session: Session) => setDirectory(previous => previous.scope === scope
        ? { ...previous, rename: { id: session.id, title: session.title } } : previous),
      onSessionNameDraftChange: (title: string) => setDirectory(previous => previous.scope === scope && previous.rename
        ? { ...previous, rename: { ...previous.rename, title } } : previous),
      onApplyRename: rename,
      onCancelRename: () => setDirectory(previous => previous.scope === scope ? { ...previous, rename: undefined } : previous),
      onStartDelete: (id: string) => setDirectory(previous => previous.scope === scope && !previous.deleting ? { ...previous, deletingId: id } : previous),
      onCancelDelete: () => setDirectory(previous => previous.scope === scope && !previous.deleting ? { ...previous, deletingId: undefined } : previous),
      onConfirmDelete: (id: string) => void confirmDelete(id),
    } : undefined };
}
