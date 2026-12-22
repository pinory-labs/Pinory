import { createContext, createElement, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceThemeDataTransport } from "../app/workspace-presentation";
import { WorkspaceThemeLayout, type ThemeViewState } from "../app/workspace-theme-layout";

export const ThemeViewStateContext = createContext<ThemeViewState | null>(null);
const inert: ThemeViewState = { data: {}, ready: false, set: () => undefined };
const noopSubscribe = () => () => {};
const inertSnapshot = () => inert;

export function WorkspaceThemeDataProvider({ projectId, themeId, transport, children }: {
  projectId: string; themeId: string; transport?: WorkspaceThemeDataTransport; children: ReactNode;
}) {
  const [clearRevision, reset] = useState(0);
  const state = useMemo(() => projectId && transport ? new WorkspaceThemeLayout(projectId, transport) : undefined,
    [projectId, transport, clearRevision]);
  useLayoutEffect(() => {
    if (!state) return;
    const disconnect = state.connect();
    const cleared = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.projectId !== projectId || detail.themeId !== themeId) return;
      state.discard();
      reset(n => n + 1);
    };
    window.addEventListener("pinory:theme-data-cleared", cleared);
    return () => {
      window.removeEventListener("pinory:theme-data-cleared", cleared);
      disconnect();
    };
  }, [state, projectId, themeId]);
  const snapshot = useSyncExternalStore(state?.subscribe ?? noopSubscribe, state?.snapshot ?? inertSnapshot);
  return createElement(ThemeViewStateContext.Provider, { value: snapshot }, children);
}
