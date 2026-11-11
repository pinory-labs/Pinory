export const uiThemeColorKeys = [
  "text", "textMuted", "surface", "surfaceSoft", "canvas", "hover", "border",
  "accent", "accentStrong", "accentSoft", "accentText", "danger", "dangerSoft", "dangerHover",
  "sidebarSurface", "sidebarText", "sidebarTextMuted", "sidebarHover", "sidebarActive", "sidebarActiveText"
] as const;

export type UiThemeColorKey = (typeof uiThemeColorKeys)[number];
export type UiThemeMode = "light" | "dark";
export type UiThemeSource = "builtin" | "global" | "project";
export type UiThemeColors = Record<UiThemeMode, Record<UiThemeColorKey, string>>;
export type UiTheme = { schemaVersion: 1; id: string; name: string; colors: UiThemeColors; source?: UiThemeSource };

export const uiThemeCssVariables: Record<UiThemeColorKey, string> = {
  text: "--ui-text",
  textMuted: "--ui-text-muted",
  surface: "--ui-surface",
  surfaceSoft: "--ui-surface-soft",
  canvas: "--ui-canvas",
  hover: "--ui-hover",
  border: "--ui-border",
  accent: "--ui-accent",
  accentStrong: "--ui-accent-strong",
  accentSoft: "--ui-accent-soft",
  accentText: "--ui-accent-text",
  danger: "--ui-danger",
  dangerSoft: "--ui-danger-soft",
  dangerHover: "--ui-danger-hover",
  sidebarSurface: "--ui-sidebar-surface",
  sidebarText: "--ui-sidebar-text",
  sidebarTextMuted: "--ui-sidebar-text-muted",
  sidebarHover: "--ui-sidebar-hover",
  sidebarActive: "--ui-sidebar-active",
  sidebarActiveText: "--ui-sidebar-active-text"
};

export const defaultUiTheme: UiTheme = {
  schemaVersion: 1,
  id: "default",
  name: "Pinory",
  colors: {
    light: {
      text: "#1f2937", textMuted: "#64748b", surface: "#ffffff", surfaceSoft: "#eef3f7", canvas: "#f5f7fa",
      hover: "#e7edf3", border: "#d6e0e8", accent: "#3568c6", accentStrong: "#2855aa", accentSoft: "#e9f0ff",
      accentText: "#2855aa", danger: "#dc2626", dangerSoft: "#fef2f2", dangerHover: "#fee2e2",
      sidebarSurface: "#e7edf2", sidebarText: "#263746", sidebarTextMuted: "#64778a",
      sidebarHover: "#e1e9f0", sidebarActive: "#dce8f6", sidebarActiveText: "#234b82"
    },
    dark: {
      text: "#e5e7eb", textMuted: "#9aa8bb", surface: "#151e28", surfaceSoft: "#1b2733", canvas: "#151e28",
      hover: "#253544", border: "#354655", accent: "#78a9ed", accentStrong: "#9ac1f7", accentSoft: "#213b5c",
      accentText: "#a8cbfa", danger: "#fca5a5", dangerSoft: "#352027", dangerHover: "#4c252e",
      sidebarSurface: "#18222d", sidebarText: "#e5eaf0", sidebarTextMuted: "#a0adba",
      sidebarHover: "#293846", sidebarActive: "#294361", sidebarActiveText: "#c1dcff"
    }
  }
};

export function isUiTheme(value: unknown): value is UiTheme {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const theme = value as Record<string, unknown>;
  if (theme.schemaVersion !== 1 || typeof theme.id !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(theme.id)) return false;
  if (typeof theme.name !== "string" || !theme.name.trim() || theme.name.length > 48) return false;
  if (!theme.colors || typeof theme.colors !== "object" || Array.isArray(theme.colors)) return false;
  const colors = theme.colors as Record<string, unknown>;
  for (const mode of ["light", "dark"] as const) {
    const palette = colors[mode];
    if (!palette || typeof palette !== "object" || Array.isArray(palette)) return false;
    const entries = palette as Record<string, unknown>;
    if (Object.keys(entries).length !== uiThemeColorKeys.length) return false;
    for (const key of uiThemeColorKeys) {
      if (typeof entries[key] !== "string" || !/^#[0-9a-fA-F]{6}$/.test(entries[key] as string)) return false;
    }
  }
  return Object.keys(theme).every(key => ["schemaVersion", "id", "name", "colors"].includes(key));
}
