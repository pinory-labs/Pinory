import { useEffect, useMemo, useState } from "react";
import type { WorkspaceView } from "../app/workspace-controller";
import type { Session } from "../app/types";
import { mutateAgentSession } from "../app/agent-session-mutation";
import { useBotSessions } from "./useBotSessions";
import type { WorkspaceNavigationModel } from "./WorkspaceFrontend";

const pageSize = 50;
type Browse = { owner: string; query: string; page: number; revision: number };
type Result = { key: string; rows: Session[]; failed?: boolean };

/** One transient directory per guest. Browsing must never activate a conversation. */
export function useThemeSessions(v: WorkspaceView, nav: WorkspaceNavigationModel, enabled: boolean, manage: boolean) {
  const [request, setRequest] = useState<Browse>();
  const [result, setResult] = useState<Result>();
  const project = v.activeProjectId;
  const entry = enabled && request ? nav.agents.find(item => item.key === request.owner) : undefined;
  const live = entry?.key === nav.activeAgent;
  const query = request?.query ?? "";
  const read = entry?.agent?.id!==v.agentWorkspace.activeId ? entry?.agent?.id : undefined;
  const key = JSON.stringify([project, read, request?.revision]);
  const remote = useBotSessions(project, v.authStatus?.user?.userId, !live || query ? entry?.bot : undefined,
    undefined, entry?.bot ? query : "", live ? nav.botSessions.syncEdit : undefined);
  const bot = live && !query ? nav.botSessions : remote;
  useEffect(() => {
    if (!read) { setResult(undefined); return; }
    const abort = new AbortController();
    void v.agentWorkspace.readSessions(read, abort.signal).then(rows => {
      if (!abort.signal.aborted) setResult({ key, rows });
    }, () => {
      if (!abort.signal.aborted) setResult({ key, rows: [], failed: true });
    });
    return () => abort.abort();
  }, [v.agentWorkspace, key, read]);
  const saved = result?.key === key ? result : undefined;
  const all = !entry ? [] : entry.bot ? bot.sessions : !read ? v.projectSessionsDirectory : saved?.rows ?? [];
  const visible = live && !query && entry?.agent ? v.visibleSessions : all;
  const pins = nav.personal.value.pins;
  const filtered = useMemo(() => {
    if (!entry) return [];
    const needle = query.toLocaleLowerCase();
    const matches = needle && !entry.bot ? visible.filter(row => row.title.toLocaleLowerCase().includes(needle)) : visible;
    const ids = pins.filter(pin => pin.owner === entry.key).map(pin => pin.session);
    if (!ids.length) return matches;
    const authorized = new Map((needle ? matches : all).map(item => [item.id, item]));
    return [...ids.flatMap(id => authorized.get(id) ?? []), ...matches.filter(row => !ids.includes(row.id))];
  }, [entry?.key, visible, all, query, pins]);
  const page=Math.min(request?.page ?? 0, Math.max(0,Math.ceil(filtered.length/pageSize)-1));
  const start=page*pageSize;
  const rows = filtered.slice(start,start+pageSize);
  const parents = useMemo(() => live && entry?.agent && !query
    ? new Set(all.map(row => row.parentSessionId)) : undefined, [live, entry?.key, query, all]);
  const mutable = manage && !!entry && !entry.bot?.invitationPending && !entry.bot?.sourceDetached;
  const items = rows.map(row => ({
    id:row.id, name:row.title, time:row.time, depth:row.depth,
    active:live && row.id === nav.activeSession,
    pinned:pins.some(pin => pin.owner === entry?.key && pin.session === row.id),
    canPin:mutable && nav.personal.available, canEdit:mutable,
    collapsible:!!parents?.has(row.id),
    collapsed:!!(live && entry?.agent && v.collapsedSessionIds[row.id]),
  }));
  const directory = entry && request ? {
    owner:entry.key, query, items, page, previous:page>0,
    loading:entry.bot ? bot.loading : !!read && !saved,
    failed:entry.bot ? !!bot.error : !!saved?.failed,
    more:filtered.length > start+rows.length || !!(entry.bot && bot.loadMore),
    loadingMore:!!(entry.bot && bot.moreLoading),
    pinFailed:!!nav.personal.error,
  } : undefined;
  const release = () => setRequest(undefined);
  const browse = (owner:string, filter:string) => {
    if (!enabled || !nav.agents.some(item => item.key === owner && !item.bot?.invitationPending && !item.bot?.sourceDetached)) return false;
    if (entry?.bot && entry.key === owner && bot.error) bot.refresh();
    setRequest(previous => ({ owner, query:filter.trim(), page:0,
      revision:(previous?.revision ?? 0) + (saved?.failed ? 1 : 0) }));
    return true;
  };
  const turn = async (owner:string,forward:boolean) => {
    if (!request || !directory || directory.owner !== owner || directory.loadingMore ||
        !(forward ? directory.more : directory.previous)) return false;
    if (forward && entry?.bot && start+rows.length === filtered.length) await bot.loadMore?.();
    setRequest(value => value === request ? { ...value, page:page+(forward?1:-1) } : value);
    return true;
  };
  const pin = (id:string, pinned:boolean) => {
    if (!entry || !items.some(item => item.id === id && item.canPin)) return false;
    const complete=entry.bot ? !query && !bot.loading && !bot.error && !bot.loadMore : !directory?.failed && !directory?.loading;
    return nav.personal.pin(entry.key,id,pinned,complete ? all : undefined);
  };
  const mutate = async (id:string, title?:string) => {
    const row = rows.find(item => item.id === id);
    if (!row || !entry || !mutable) return false;
    if (entry.bot) await bot.mutate(id,title);
    else if (entry.agent.id === v.agentWorkspace.activeId) {
      if (!v.projectSessionsDirectory.some(item => item.id === id)) return false;
      if (title) await v.renameSession(row,title);
      else if (!await v.confirmDeleteSession(id)) return false;
    } else {
      await mutateAgentSession({ ...row, projectId:project, agentId:entry.agent.id }, title ? {name:title} : {delete:true});
    }
    if (read) setResult(current => current?.key !== key ? current : { key, rows:title
      ? current.rows.map(item => item.id === id ? { ...item, title } : item)
      : current.rows.filter(item => item.id !== id) });
    if (!title && (!entry.bot || bot!==nav.botSessions)) nav.personal.pin(entry.key,id,false);
    return true;
  };
  return { directory, entry, browse, turn, release, mutate, pin };
}
