import type { UiThemeColors } from "../../resources/extension-runtime/ui-theme.ts";
export * from "../../resources/extension-runtime/ui-theme.ts";

/** Used before the workspace loads and for colors omitted by a theme. */
export const fallbackUiColors: UiThemeColors = {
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
};
