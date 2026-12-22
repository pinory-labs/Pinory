import { createContext } from "react";
import type { WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import { builtinWorkspaceThemes, type InstalledWorkspaceTheme, type WorkspacePreset, type WorkspaceThemeLibraryEntry, type WorkspaceThemeScope } from "../../shared/workspace-presentation";

export type WorkspaceThemeChoice = { preset: WorkspacePreset; installed?: InstalledWorkspaceTheme };
export const workspaceThemeOf = ({ installed, preset }: WorkspaceThemeChoice) => installed?.theme ?? builtinWorkspaceThemes[preset];
export const workspaceThemeChoiceKey = ({ installed, preset }: WorkspaceThemeChoice) => installed?.key ?? preset;
export function themeChoiceNeedsProjectScope(scope: WorkspaceThemeScope | undefined, choice: WorkspaceThemeChoice) {
  return scope === "global" && choice.installed?.layer === "project";
}

type LibraryAction = { file: File; layer?: "global" | "project" } | { themeKey: string } | { download: InstalledWorkspaceTheme };

export type WorkspaceThemeSettingsState = {
  current: WorkspaceThemeChoice;
  scope: WorkspaceThemeScope;
  canChooseScope: boolean;
  scopeBusy: boolean;
  changeScope: (scope: WorkspaceThemeScope) => Promise<void>;
  pendingScope: boolean;
  saveScope: () => Promise<void>;
  cancelScope: () => void;
  preferences?: WorkspaceThemePreferences;
  canChange: (choice: WorkspaceThemeChoice) => boolean;
  canCustomize: boolean;
  notice: string;
  apply: (choice: WorkspaceThemeChoice) => Promise<void>;
  customize: (change: (preferences: WorkspaceThemePreferences) => WorkspaceThemePreferences) => void;
  loadPreview?: (preset: WorkspacePreset, themeKey: string | undefined, path: string, signal: AbortSignal) => Promise<Blob>;
  library?: {
    themes: readonly WorkspaceThemeLibraryEntry[];
    busy: boolean;
    notice: string;
    canManageGlobalThemes: boolean;
    refresh: () => Promise<void>;
    change: (action: LibraryAction) => Promise<void>;
  };
};

export const WorkspaceThemeSettingsContext = createContext<WorkspaceThemeSettingsState | null>(null);
