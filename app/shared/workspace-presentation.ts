import type { WorkspaceTheme, WorkspaceThemePreferences } from "../../resources/extension-runtime/workspace-theme.ts";

import standard from "../../resources/themes/standard/theme.json" with { type: "json" };
import desktop from "../../resources/themes/desktop/theme.json" with { type: "json" };
import * as themeLocales from "./theme-locale-index.ts";

const builtinManifests = {
  standard: { ...standard, localization: { ...standard.localization, catalogs: themeLocales.standard } },
  desktop: { ...desktop, localization: { ...desktop.localization, catalogs: themeLocales.desktop } },
};

export type WorkspacePreset = keyof typeof builtinManifests;
export function isWorkspacePreset(value: unknown): value is WorkspacePreset {
  return typeof value === "string" && Object.hasOwn(builtinManifests, value);
}

type BuiltinWorkspaceTheme = WorkspaceTheme & Required<Pick<WorkspaceTheme, "wide" | "narrow">>;
// The host build checks both variants and the tuple fields that JSON imports widen.
export const builtinWorkspaceThemes = builtinManifests as unknown as Record<WorkspacePreset, BuiltinWorkspaceTheme>;

export function resolveWorkspaceThemeVariant(theme: WorkspaceTheme, isNarrow: boolean, preferences?: WorkspaceThemePreferences) {
  const variant = isNarrow ? theme.narrow : theme.wide;
  const palette = theme.palettes?.find(item => item.id === preferences?.palette) ?? theme.palettes?.[0];
  const backgroundColor = theme.customization?.backgroundColor ? preferences?.backgroundColor : undefined;
  const colors = { ...palette?.colors, ...palette?.[isNarrow ? "narrow" : "wide"],
    ...(backgroundColor ? { canvas: backgroundColor } : {}) };
  const wallpaper = theme.customization?.wallpapers && preferences?.wallpaper !== undefined
    ? theme.customization.wallpapers.find(item => item.id === preferences.wallpaper)?.asset : backgroundColor ? undefined : variant?.wallpaper;
  return {
    density: isNarrow ? "standard" : variant?.density ?? "standard",
    wallpaper,
    mode: palette?.mode ?? "light" as const,
    colors,
    backgroundColor,
    hideWallpaper: Boolean(theme.customization?.wallpapers && preferences?.wallpaper === null),
  };
}

export type WorkspaceThemeLayer = "system" | "global" | "project";
export type WorkspaceThemeScope = "global" | "project";
export type InstalledWorkspaceTheme = { key: string; layer?: WorkspaceThemeLayer; theme: WorkspaceTheme; version?: string; installation?: string };
export type WorkspaceThemeLibraryEntry = InstalledWorkspaceTheme | { key: string; layer?: WorkspaceThemeLayer; version?: string; theme?: never };

export type WorkspaceBootAttempt = {
  kind: "saved";
  revision: string;
  scope?: WorkspaceThemeScope;
  canChooseScope?: boolean;
  inherited?: boolean;
  canManageGlobalThemes?: boolean;
  globalRevision?: string | null;
  migrationNotice?: "ownership" | "conflict";
  preset: WorkspacePreset;
  installed?: InstalledWorkspaceTheme;
  preferences?: WorkspaceThemePreferences;
  /** Only a pending project activation needs a presentation receipt. */
  token?: string;
};

export type WorkspaceBoot =
  | { kind: "default"; revision: string | null; recovered?: boolean; scope?: WorkspaceThemeScope; canChooseScope?: boolean; canManageGlobalThemes?: boolean; globalRevision?: string | null; migrationNotice?: "ownership" | "conflict" }
  | WorkspaceBootAttempt;
