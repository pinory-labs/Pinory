import { createContext } from "react";
import type { WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import { builtinWorkspaceThemes, type InstalledWorkspaceTheme, type WorkspacePreset, type WorkspaceThemeLibraryEntry } from "../../shared/workspace-presentation";

export type WorkspaceThemeChoice = { preset: WorkspacePreset; installed?: InstalledWorkspaceTheme };
export const workspaceThemeOf = ({ installed, preset }: WorkspaceThemeChoice) => installed?.theme ?? builtinWorkspaceThemes[preset];
export const workspaceThemeChoiceKey = ({ installed, preset }: WorkspaceThemeChoice) => installed?.key ?? preset;

type LibraryAction = { file: File } | { themeKey: string } | { download: InstalledWorkspaceTheme };

export type WorkspaceThemeSettingsState = {
  current: WorkspaceThemeChoice;
  preferences?: WorkspaceThemePreferences;
  canChange: boolean;
  canCustomize: boolean;
  notice: string;
  apply: (choice: WorkspaceThemeChoice) => Promise<void>;
  customize: (change: (preferences: WorkspaceThemePreferences) => WorkspaceThemePreferences) => void;
  loadPreview?: (preset: WorkspacePreset, themeKey: string | undefined, path: string, signal: AbortSignal) => Promise<Blob>;
  library?: {
    themes: readonly WorkspaceThemeLibraryEntry[];
    busy: boolean;
    notice: string;
    refresh: () => Promise<void>;
    change: (action: LibraryAction) => Promise<void>;
  };
};

export const WorkspaceThemeSettingsContext = createContext<WorkspaceThemeSettingsState | null>(null);
