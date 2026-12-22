import { createContext, useContext, useMemo, type ReactNode } from "react";
import { workspaceThemeTranslator } from "../../../resources/extension-runtime/workspace-theme-text";
import type { WorkspaceTheme } from "../../../resources/extension-runtime/workspace-theme";
import { useInterfaceLanguage } from "../app/interface-language";

const ThemeTextContext = createContext(workspaceThemeTranslator());
export const useThemeText = () => useContext(ThemeTextContext);

export function useThemeTranslation(theme: WorkspaceTheme, preference?: string) {
  const host = useInterfaceLanguage();
  const language = preference ?? host;
  return useMemo(() => workspaceThemeTranslator(theme.localization, language), [theme.localization, language]);
}

export function WorkspaceThemeTextProvider({ theme, language, children }: { theme: WorkspaceTheme; language?: string; children: ReactNode }) {
  const translate = useThemeTranslation(theme, language);
  return <ThemeTextContext.Provider value={translate}>{children}</ThemeTextContext.Provider>;
}
