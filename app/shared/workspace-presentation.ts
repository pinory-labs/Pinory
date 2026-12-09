import type { WorkspaceTheme, WorkspaceThemePreferences } from "../../resources/extension-runtime/workspace-theme.ts";

import standard from "../../resources/workspace-themes/standard/theme.json" with { type: "json" };
import desktop from "../../resources/workspace-themes/desktop/theme.json" with { type: "json" };

const builtinManifests = { standard, desktop };

export type WorkspacePreset = keyof typeof builtinManifests;
export function isWorkspacePreset(value: unknown): value is WorkspacePreset {
  return typeof value === "string" && Object.hasOwn(builtinManifests, value);
}

type BuiltinWorkspaceTheme = WorkspaceTheme & Required<Pick<WorkspaceTheme, "wide" | "narrow">>;
// The host build checks both variants and the tuple fields that JSON imports widen.
export const builtinWorkspaceThemes = builtinManifests as unknown as Record<WorkspacePreset, BuiltinWorkspaceTheme>;

export function resolveWorkspaceThemeVariant(theme: WorkspaceTheme, isNarrow: boolean, preferences?: WorkspaceThemePreferences) {
  const standard = builtinWorkspaceThemes.standard;
  const declared = isNarrow ? theme.narrow : theme.wide;
  const variant = declared ?? (isNarrow ? standard.narrow : standard.wide);
  const selectedLayout = declared && preferences?.layout?.[isNarrow ? "narrow" : "wide"];
  let ui = variant.ui;
  if (ui && variant.layoutOptions) {
    const looks = { ...ui.looks };
    for (const group of variant.layoutOptions) {
      const choice = group.choices.find(item => item.id === (selectedLayout || undefined)?.[group.id]) ?? group.choices[0];
      for (const [name, patch] of Object.entries(choice?.looks ?? {})) looks[name] = { ...looks[name], ...patch };
    }
    ui = { ...ui, looks };
  }
  const wide = theme.wide ?? standard.wide;
  const palette = declared
    ? theme.palettes?.find(item => item.id === preferences?.palette) ?? theme.palettes?.[0]
    : standard.palettes?.[0];
  const backgroundColor = declared && theme.customization?.backgroundColor ? preferences?.backgroundColor : undefined;
  const colors = { ...palette?.colors, ...palette?.[isNarrow ? "narrow" : "wide"],
    ...(backgroundColor ? { canvas: backgroundColor } : {}) };
  const wallpaper = declared && theme.customization?.wallpapers && preferences?.wallpaper !== undefined
    ? theme.customization.wallpapers.find(item => item.id === preferences.wallpaper)?.asset : backgroundColor ? undefined : variant.wallpaper;
  return {
    themeId: declared ? theme.id : standard.id,
    layout: variant.layout.windows ? "desktop" : variant.layout.grid ? "grid" : "workbench",
    density: isNarrow ? "standard" : wide.density ?? "standard",
    grid: variant.layout.grid,
    regions: variant.regions,
    ui,
    wallpaper,
    stylesheet: variant.stylesheet,
    composition: variant.layout,
    mode: palette?.mode ?? "light" as const,
    colors,
    backgroundColor,
    hideWallpaper: Boolean(declared && theme.customization?.wallpapers && preferences?.wallpaper === null),
  };
}

export type InstalledWorkspaceTheme = { key: string; theme: WorkspaceTheme; version?: string };
export type WorkspaceThemeLibraryEntry = InstalledWorkspaceTheme | { key: string; version?: string; theme?: never };

export type WorkspaceBootAttempt = {
  kind: "saved";
  revision: string;
  preset: WorkspacePreset;
  installed?: InstalledWorkspaceTheme;
  preferences?: WorkspaceThemePreferences;
  token: string;
};

export type WorkspaceBoot =
  | { kind: "default"; revision: string | null; recovered?: boolean }
  | WorkspaceBootAttempt;
