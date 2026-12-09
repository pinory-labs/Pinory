import { createContext } from "react";
import type { CSSProperties } from "react";
import { createHostThemeContext } from "../../../resources/extension-runtime/app-theme";
import { uiThemeColorKeys, uiThemeCssVariables, type UiThemeColors, type UiThemeMode } from "../../shared/ui-theme";

function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const channel = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function readable(ink: string, paper: string): string {
  const foreground = luminance(ink), background = luminance(paper);
  if ((Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) >= 4.5) return ink;
  return (background + 0.05) / 0.05 >= 4.5 ? "#000000" : "#ffffff";
}

export function resolveWorkspaceAppearance(mode: UiThemeMode, base: UiThemeColors[UiThemeMode],
  overrides?: Partial<UiThemeColors[UiThemeMode]>) {
  const colors = { ...base };
  if (overrides) {
    Object.assign(colors, overrides);
    colors.text = readable(colors.text, colors.surface);
    colors.textMuted = readable(colors.textMuted, colors.surface);
    colors.accentText = readable(colors.accentText, colors.accentSoft);
  }
  const variables = Object.fromEntries(uiThemeColorKeys.map(key => [uiThemeCssVariables[key], colors[key]]));
  return {
    colors,
    styles: variables as CSSProperties,
    app: createHostThemeContext(mode, true, name => variables[name] ?? "")!,
  };
}

export const WorkspaceAppAppearance = createContext<ReturnType<typeof resolveWorkspaceAppearance>["app"] | undefined>(undefined);
