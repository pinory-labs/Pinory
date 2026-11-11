import { readLocalStorage } from "./local-storage.ts";
import { defaultUiTheme, uiThemeColorKeys, uiThemeCssVariables, type UiTheme as PinoryUiTheme } from "../../shared/ui-theme.ts";

export type UiTheme = "light" | "dark";

export const themeStorageKey = "pinory.theme";

export function resolveThemePreference(storedValue: string | null, prefersDark: boolean): UiTheme {
  if (storedValue === "dark" || storedValue === "light") return storedValue;
  return prefersDark ? "dark" : "light";
}

export function readThemePreference(): UiTheme {
  let storedValue: string | null = null;
  try {
    storedValue = readLocalStorage(themeStorageKey);
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
  const prefersDark = typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-color-scheme: dark)").matches;
  return resolveThemePreference(storedValue, prefersDark);
}

export function persistThemePreference(theme: UiTheme): void {
  try {
    window.localStorage.setItem(themeStorageKey, theme);
  } catch {
    // The current page still keeps the selected theme when storage is unavailable.
  }
}

export function applyDocumentTheme(mode: UiTheme, theme: PinoryUiTheme = defaultUiTheme): void {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  for (const key of uiThemeColorKeys) root.style.setProperty(uiThemeCssVariables[key], theme.colors[mode][key]);
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  themeColor?.setAttribute("content", theme.colors[mode].canvas);
}
