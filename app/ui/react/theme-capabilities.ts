import { useLayoutEffect, useMemo, useState } from "react";
import type { WorkspaceView } from "../app/workspace-controller";

/** Subscribe to the composer's catalog, never to tool schemas or implementations. */
export function useThemeCapabilities(v: WorkspaceView, owner: string | undefined) {
  const scope = owner && v.activeProjectId ? JSON.stringify([v.activeProjectId, owner]) : undefined;
  const [request, setRequest] = useState<{ scope: string }>();
  const active = !!request && request.scope === scope;
  const ready = active && v.capabilityCatalogReady;
  const loading = active && v.isCapabilitiesLoading;
  useLayoutEffect(() => {
    if (request && !active) setRequest(undefined);
    else if (active) return v.observeCapabilityCatalog();
  }, [v, request, active]);

  const available = ready ? v.availableCapabilities : undefined;
  const selected = ready ? v.selectedCapabilityIds : undefined;
  const items = useMemo(() => available?.map(({ id, label, kind, availability }) => ({
    id, name:label, kind, availability, selected:!!selected?.has(id),
  })) ?? [], [available, selected]);
  return {
    snapshot: active ? { items, loading, failed: !ready && !loading } : undefined,
    browse() {
      if (!scope) return false;
      setRequest({ scope });
      return true;
    },
    toggle(id: string) {
      const item = available?.find(row => row.id === id);
      if (!item || item.availability === "unavailable" || !v.capabilityCatalogReady || v.isSubmittingPrompt) return false;
      const previous = v.selectedCapabilityIds.has(id);
      v.selectCapability(item);
      return previous !== v.selectedCapabilityIds.has(id);
    },
    release() { setRequest(undefined); },
  };
}
