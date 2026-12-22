export const uiThemeColorKeys = [
  "text", "textMuted", "surface", "surfaceSoft", "canvas", "hover", "border",
  "accent", "accentStrong", "accentSoft", "accentText", "danger", "dangerSoft", "dangerHover",
  "sidebarSurface", "sidebarText", "sidebarTextMuted", "sidebarHover", "sidebarActive", "sidebarActiveText"
] as const;

export type UiThemeColorKey = (typeof uiThemeColorKeys)[number];
export type UiThemeMode = "light" | "dark";
export type UiThemeColors = Record<UiThemeMode, Record<UiThemeColorKey, string>>;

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
