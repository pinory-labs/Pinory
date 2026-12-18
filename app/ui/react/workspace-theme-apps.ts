import type { AppDefinition } from "../../shared/apps";
import type { ThemeViewRecord } from "./WorkspaceThemeView";
import type { UiText } from "../app/interface-messages";

export type ToggleWorkspaceAppPin = (app: AppDefinition) => Promise<void>;

export function workspaceAppRecord(app: AppDefinition, open: (app: AppDefinition) => void, text: UiText, options: {
  active?: boolean;
  disabled?: boolean;
  pin?: { pinned: boolean; toggle: ToggleWorkspaceAppPin };
} = {}): ThemeViewRecord {
  const { active = false, disabled = false, pin } = options;
  return {
    key: app.key,
    appKey: app.key,
    fields: {
      type: "app", name: app.label, label: text("openAppName", { name: app.label }), icon: "app", active, disabled,
      pinned: pin?.pinned, pinLabel: pin ? text(pin.pinned ? "unpinAppName" : "pinAppName", { name: app.label }) : undefined,
    },
    invoke: () => open(app),
    actions: pin ? { pin: () => pin.toggle(app) } : undefined,
  };
}
