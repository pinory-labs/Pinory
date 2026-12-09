import { createContext, createElement, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { WorkspacePresentationError, type WorkspaceThemeDataTransport } from "../app/workspace-presentation";
import type { ThemeData, ThemeDataSnapshot, ThemeDataValue } from "../../shared/workspace-theme-data";
import { createThemeProgramClient, ThemeProgramContext, type ProgramFailure } from "./workspace-theme-program-client";

export type ThemeViewState = {
  data: ThemeData;
  ready: boolean;
  error?: string;
  update: (key: string, change: (previous: ThemeDataValue | undefined) => ThemeDataValue | undefined) => void;
};
export const ThemeViewStateContext = createContext<ThemeViewState | null>(null);
type Change = (data: ThemeData) => ThemeData;
const inert: ThemeViewState = { data: {}, ready: false, update: () => undefined };
const noopSubscribe = () => () => {};
const inertSnapshot = () => inert;

function createThemeState(projectId: string, transport: WorkspaceThemeDataTransport) {
  let saved: ThemeDataSnapshot = { revision: null, data: {} };
  let scope: AbortController | undefined;
  let ready = false, running = false, error: string | undefined;
  const queue: Change[] = [];
  const listeners = new Set<() => void>();
  let snapshot: ThemeViewState = { ...inert, update: (key, change) => {
    if (!scope || !ready || queue.length >= 16) return;
    let memo: { input: ThemeDataValue | undefined; output: ThemeDataValue | undefined } | undefined;
    const update: Change = data => {
      const previous = Object.hasOwn(data, key) ? data[key] : undefined;
      if (!memo || !Object.is(memo.input, previous)) memo = { input: previous, output: change(previous) };
      const value = memo.output;
      if (Object.is(previous, value)) return data;
      const next = { ...data };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    };
    if (update(snapshot.data) === snapshot.data) return;
    queue.push(update);
    error = undefined;
    publish();
    void flush(scope.signal);
  } };
  function publish() {
    snapshot = { ...snapshot, data: queue.reduce((value, change) => change(value), saved.data), ready, error };
    for (const listener of listeners) listener();
  }
  async function flush(signal: AbortSignal) {
    if (running) return;
    running = true;
    try {
      while (!signal.aborted && queue.length) {
        const change = queue[0]!;
        let retry = 0;
        try {
          while (!signal.aborted) {
            try {
              const data = change(saved.data);
              if (data === saved.data) break;
              const next = await transport(projectId, signal, { revision: saved.revision, data });
              if (!signal.aborted) saved = next;
              break;
            } catch (cause) {
              if (!(cause instanceof WorkspacePresentationError) || retry++ >= 3) throw cause;
              if (cause.status === 409) saved = await transport(projectId, signal);
              else if (cause.status === 429) await new Promise(resolve => setTimeout(resolve, 185));
              else throw cause;
            }
          }
        } catch {
          if (!signal.aborted) error = "未能保存主题数据，请重试。";
        }
        if (signal.aborted) return;
        queue.shift();
        publish();
      }
    } finally { running = false; }
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    connect() {
      const connection = new AbortController();
      scope = connection;
      // No writes and no startup dependency. Ignore old results when switching scope.
      void transport(projectId, connection.signal).then(value => {
        if (connection.signal.aborted) return;
        saved = value;
        ready = true;
        publish();
      }, () => {
        if (connection.signal.aborted) return;
        error = "无法读取主题数据。界面仍可使用。";
        publish();
      });
      return () => {
        connection.abort();
        if (scope !== connection) return;
        scope = undefined;
        queue.length = 0;
        ready = false;
      };
    },
  };
}

export function WorkspaceThemeDataProvider({ projectId, transport, children, onProgramError, programScope }: {
  projectId: string; transport?: WorkspaceThemeDataTransport; children: ReactNode;
  onProgramError?: (kind: ProgramFailure) => void; programScope: object;
}) {
  const [faulted, setFaulted] = useState<{ client: ReturnType<typeof createThemeProgramClient>; kind: ProgramFailure }>();
  const client = useMemo(() => {
    const instance = createThemeProgramClient(kind => setFaulted({ client: instance, kind }));
    return instance;
  }, [projectId, transport, programScope]);
  useLayoutEffect(() => client.connect(), [client]);
  // Retain the failure for the current scope even while a preference save
  // temporarily suppresses automatic recovery.
  useEffect(() => { if (faulted?.client === client) onProgramError?.(faulted.kind); }, [faulted, client, onProgramError]);
  const [clearRevision, reset] = useState(0);
  useEffect(() => {
    const cleared = (event: Event) => { if ((event as CustomEvent).detail?.projectId === projectId) reset(n => n + 1); };
    window.addEventListener("pinory:theme-data-cleared", cleared);
    return () => window.removeEventListener("pinory:theme-data-cleared", cleared);
  }, [projectId]);
  const state = useMemo(() => projectId && transport ? createThemeState(projectId, transport) : undefined, [projectId, transport, clearRevision]);
  useLayoutEffect(() => state?.connect(), [state]);
  const snapshot = useSyncExternalStore(state?.subscribe ?? noopSubscribe, state?.snapshot ?? inertSnapshot);
  return createElement(ThemeProgramContext.Provider, { value: client },
    createElement(ThemeViewStateContext.Provider, { value: snapshot }, children));
}
