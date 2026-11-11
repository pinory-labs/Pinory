import type { McpUiStyleVariableKey, McpUiTheme } from "@modelcontextprotocol/ext-apps";

type HostThemeToken = {
  key: McpUiStyleVariableKey;
  source: string;
  fallback: Record<McpUiTheme, string>;
};

export const hostThemeTokens = [
  { key: "--color-background-primary", source: "--ui-surface", fallback: { light: "#f5f7fa", dark: "#151e28" } },
  { key: "--color-background-secondary", source: "--ui-surface-soft", fallback: { light: "#eef3f7", dark: "#1b2733" } },
  { key: "--color-background-tertiary", source: "--ui-canvas", fallback: { light: "#eef2f7", dark: "#0f141d" } },
  { key: "--color-background-ghost", source: "--ui-hover", fallback: { light: "#e7edf3", dark: "#253544" } },
  { key: "--color-text-primary", source: "--ui-text", fallback: { light: "#1f2937", dark: "#e5e7eb" } },
  { key: "--color-text-secondary", source: "--ui-text-muted", fallback: { light: "#64748b", dark: "#9aa8bb" } },
  { key: "--color-border-primary", source: "--ui-border", fallback: { light: "#d6e0e8", dark: "#354655" } },
  { key: "--color-background-info", source: "--ui-accent-soft", fallback: { light: "#e9f0ff", dark: "#213b5c" } },
  { key: "--color-text-info", source: "--ui-accent-text", fallback: { light: "#2855aa", dark: "#a8cbfa" } },
  { key: "--color-border-info", source: "--ui-accent", fallback: { light: "#3568c6", dark: "#78a9ed" } },
  { key: "--color-ring-info", source: "--ui-accent", fallback: { light: "#3568c6", dark: "#78a9ed" } },
  { key: "--color-background-danger", source: "--ui-danger-soft", fallback: { light: "#fef2f2", dark: "#352027" } },
  { key: "--color-text-danger", source: "--ui-danger", fallback: { light: "#dc2626", dark: "#fca5a5" } },
  { key: "--color-border-danger", source: "--ui-danger", fallback: { light: "#dc2626", dark: "#fca5a5" } },
  { key: "--color-ring-danger", source: "--ui-danger", fallback: { light: "#dc2626", dark: "#fca5a5" } },
] as const satisfies readonly HostThemeToken[];

export type HostThemeVariableKey = (typeof hostThemeTokens)[number]["key"];
export type HostThemeVariables = Partial<Record<HostThemeVariableKey, string>>;
export type HostThemeContext = { theme: McpUiTheme; styles: { variables: HostThemeVariables } };

export function buildHostThemeVariables(theme: McpUiTheme, read: (name: string) => string): HostThemeVariables {
  const variables: HostThemeVariables = {};
  for (const token of hostThemeTokens) variables[token.key] = read(token.source).trim() || token.fallback[theme];
  return variables;
}

export function createHostThemeContext(
  theme: McpUiTheme,
  requested: boolean,
  read: (name: string) => string,
): HostThemeContext | undefined {
  if (!requested) return undefined;
  return { theme, styles: { variables: buildHostThemeVariables(theme, read) } };
}

export function selectHostThemeVariables(value: unknown): HostThemeVariables | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const variables: HostThemeVariables = {};
  for (const { key } of hostThemeTokens) {
    if (typeof source[key] === "string" && source[key] !== "") variables[key] = source[key] as string;
  }
  return Object.keys(variables).length ? variables : undefined;
}
