/** Project-owned UI preferences, not injected into the model context. */
export type AppLauncherPreferences = { pinnedKeys: string[]; orderKeys: string[]; view: "list" | "icons" };
export type AppLauncherChange =
  | { type: "pin"; key: string; pinned: boolean }
  | { type: "order"; keys: string[] }
  | { type: "view"; view: AppLauncherPreferences["view"] };

export const defaultAppLauncherPreferences = (): AppLauncherPreferences => ({ pinnedKeys: [], orderKeys: [], view: "list" });

export function applyAppLauncherChanges(value: AppLauncherPreferences, changes: AppLauncherChange[]): AppLauncherPreferences {
  const next = { ...value, pinnedKeys: [...value.pinnedKeys], orderKeys: [...value.orderKeys] };
  for (const change of changes) {
    if (change.type === "pin") {
      next.pinnedKeys = next.pinnedKeys.filter(key => key !== change.key);
      if (change.pinned) next.pinnedKeys.push(change.key);
    } else if (change.type === "order") next.orderKeys = [...new Set(change.keys)];
    else next.view = change.view;
  }
  return next;
}
