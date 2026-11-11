import type { WorkspaceView } from "../app/workspace-controller";
import type { SettingsPageKey } from "./SettingsPageFrame";
import type { SettingsPageKey as WorkspacePage } from "../app/types";

const refs = new WeakMap<WorkspaceView, Map<keyof WorkspaceView, (element: never) => void>>();
/** Stable callbacks prevent a render from detaching and reattaching DOM observers. */
export function workspaceRef<T>(view: WorkspaceView, key: keyof WorkspaceView): (element: T | null) => void {
  let map = refs.get(view);
  if (!map) { map = new Map(); refs.set(view, map); }
  let callback = map.get(key);
  if (!callback) { callback = element => { Reflect.set(view, key, element); }; map.set(key, callback); }
  return callback as (element: T | null) => void;
}
export function settingsPageKey(key: WorkspacePage): SettingsPageKey {
  return key === "modelManager" ? "models" : key === "skillManager" ? "extensions" : key;
}
export function workspacePageKey(key: SettingsPageKey): WorkspacePage {
  return key === "models" ? "modelManager" : key === "extensions" ? "skillManager" : key;
}
