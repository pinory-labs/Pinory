import type { PluginPanel, ResourceItem } from "./types.ts";

export type RightPluginPanel = PluginPanel & {
  pluginId: string;
  pluginName: string;
  key: string;
};

export type RightPanelTab = "chat" | "review" | "browser" | `plugin:${string}:${string}`;

export function collectRightPluginPanels(resources: ResourceItem[]): RightPluginPanel[] {
  return resources
    .filter((resource) => resource.type === "extension" && resource.enabled && resource.manifest?.id !== "pi-browser-automation" && resource.manifest?.uiPanels)
    .flatMap((resource) => {
      const manifest = resource.manifest;
      if (!manifest) return [];
      return manifest.uiPanels
        .filter((panel) => panel.placement === "right")
        .map((panel) => ({
          ...panel,
          pluginId: manifest.id,
          pluginName: manifest.name ?? manifest.id,
          key: pluginPanelKey(manifest.id, panel.id)
        }));
    })
    .sort((left, right) => left.order - right.order || left.pluginName.localeCompare(right.pluginName) || left.label.localeCompare(right.label));
}

export function pluginPanelKey(pluginId: string, panelId: string): `plugin:${string}:${string}` {
  return `plugin:${pluginId}:${panelId}`;
}

export function activeRightPanelTab(tab: string, panels: RightPluginPanel[]): RightPanelTab {
  if (tab === "chat" || tab === "review" || tab === "browser") return tab;
  return panels.some((panel) => panel.key === tab) ? tab as RightPanelTab : "review";
}

export function buildPluginPanelUrl(options: {
  projectId: string;
  sessionId: string;
  panel: RightPluginPanel;
  darkMode: boolean;
}): string {
  const path = [options.projectId, options.sessionId, options.panel.pluginId, options.panel.id]
    .map((value) => encodeURIComponent(value))
    .join("/");
  const query = new URLSearchParams({ theme: options.darkMode ? "dark" : "light" });
  return `/api/extensions/ui-panel/${path}/?${query.toString()}`;
}

export function rightPanelMode(isMobile: boolean): "drawer" | "column" {
  return isMobile ? "drawer" : "column";
}
