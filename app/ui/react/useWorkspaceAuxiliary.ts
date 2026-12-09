import { useState } from "react";

type AuxiliaryState = { scope: string; manual?: boolean; docked?: boolean; toolsSelected?: boolean };

/** Placement and visibility intent belong to the desktop, not the conversation or tool panel. */
export function useWorkspaceAuxiliary(scope: string, enabled: boolean) {
  const [stored, set] = useState<AuxiliaryState>({ scope });
  const state = stored.scope === scope ? stored : { scope };
  const change = (patch: Omit<AuxiliaryState, "scope">) =>
    set(current => current.scope === scope && Object.entries(patch).every(([key, value]) => current[key as keyof AuxiliaryState] === value)
      ? current : { ...(current.scope === scope ? current : { scope }), ...patch });
  return {
    manual: enabled && Boolean(state.manual),
    docked: enabled && Boolean(state.docked),
    toolsSelected: Boolean(state.toolsSelected),
    showTools: (manual?: boolean) => change({ ...(manual !== undefined && { manual }), toolsSelected: true }),
    revealChat: () => change({ toolsSelected: false }),
    dock: () => change({ docked: true, toolsSelected: false }),
    pop: (visibility: "keep" | "hide" | "preserve" = "preserve") =>
      change({ docked: false, toolsSelected: true, ...(visibility !== "preserve" && { manual: visibility === "keep" }) }),
    hide: () => change({ manual: false, toolsSelected: false }),
  };
}
