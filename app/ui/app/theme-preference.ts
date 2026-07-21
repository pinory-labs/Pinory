export type UiTheme = "light" | "dark";

export const themeStorageKey = "piagentui.theme";

export function resolveThemePreference(storedValue: string | null, prefersDark: boolean): UiTheme {
  if (storedValue === "dark" || storedValue === "light") return storedValue;
  return prefersDark ? "dark" : "light";
}

export function readThemePreference(): UiTheme {
  let storedValue: string | null = null;
  try {
    storedValue = window.localStorage.getItem(themeStorageKey);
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

export function applyDocumentTheme(theme: UiTheme): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  themeColor?.setAttribute("content", theme === "dark" ? "#0f141d" : "#f7f8fa");
}
