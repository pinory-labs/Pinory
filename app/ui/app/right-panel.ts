import type { PluginPanel, ResourceItem } from "./types.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import type { ExtensionKind } from "../../shared/extension-runtime.ts";

export type RightExtensionPanel = PluginPanel & {
  extensionId: string;
  extensionKind: ExtensionKind;
  extensionName: string;
  languages?: string[];
  key: string;
};

export type RightPanelTab = "" | "chat" | "review" | `${ExtensionKind}:${string}:${string}`;

export function collectRightExtensionPanels(resources: ResourceItem[], apps: Pick<AppDefinition, "enabled" | "available" | "packageId" | "packageName" | "uiPanels" | "languages">[] = []): RightExtensionPanel[] {
  const packages = resources
    .filter((resource) => resource.type === "extension" && resource.enabled && resource.manifest?.uiPanels)
    .flatMap(resource => resource.manifest ? [{ kind: "plugin" as ExtensionKind, id: resource.manifest.id,
      name: resource.manifest.name ?? resource.manifest.id, panels: resource.manifest.uiPanels, languages: resource.manifest.languages }] : []);
  packages.push(...apps.filter(app => app.enabled && app.available)
    .map(app => ({ kind: "app" as ExtensionKind, id: app.packageId, name: app.packageName, panels: app.uiPanels, languages: app.languages })));
  const unique = new Map<string, RightExtensionPanel>();
  for (const item of packages) {
    for (const panel of item.panels) {
      if (panel.placement !== "right") continue;
      const key = extensionPanelKey(item.kind, item.id, panel.id);
      unique.set(key, { ...panel, extensionId: item.id, extensionKind: item.kind, extensionName: item.name, languages: item.languages, key });
    }
  }
  return [...unique.values()]
    .sort((left, right) => left.order - right.order || left.extensionName.localeCompare(right.extensionName) || left.label.localeCompare(right.label));
}

export function extensionPanelKey(kind: ExtensionKind, extensionId: string, panelId: string): `${ExtensionKind}:${string}:${string}` {
  return `${kind}:${extensionId}:${panelId}`;
}

export function activeRightPanelTab(tab: string, panels: RightExtensionPanel[]): RightPanelTab {
  if (tab === "chat" || tab === "review") return tab;
  return panels.some((panel) => panel.key === tab) ? tab as RightPanelTab : "";
}

export function buildExtensionPanelUrl(options: {
  projectId: string;
  sessionId: string;
  panel: RightExtensionPanel;
  darkMode: boolean;
}): string {
  const path = [options.panel.extensionKind, options.projectId, options.sessionId, options.panel.extensionId, options.panel.id]
    .map((value) => encodeURIComponent(value))
    .join("/");
  const query = new URLSearchParams({ theme: options.darkMode ? "dark" : "light" });
  return `/api/extensions/ui-panel/${path}/?${query.toString()}`;
}

export function rightPanelMode(isMobile: boolean): "drawer" | "column" {
  return isMobile ? "drawer" : "column";
}
