import { fallbackUiColors, uiThemeColorKeys, uiThemeCssVariables, type UiThemeColors, type UiThemeMode } from "../../shared/ui-theme.ts";

export function applyDocumentTheme(mode: UiThemeMode, colors: UiThemeColors[UiThemeMode] = fallbackUiColors[mode]): void {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  for (const key of uiThemeColorKeys) root.style.setProperty(uiThemeCssVariables[key], colors[key]);
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", colors.canvas);
}
