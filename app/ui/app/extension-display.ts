import { displayText } from "../../shared/extension-display.ts";
import type { AppWorkspaceSnapshot } from "./app-workspace-controller";
import type { AppDefinition, ResourceItem } from "./types";

export function presentApps(snapshot: AppWorkspaceSnapshot, language: string): AppWorkspaceSnapshot {
  const cache = new Map<AppDefinition,AppDefinition>();
  const present = (app: AppDefinition) => {
    if (!app.displayLocales && !app.packageDisplayLocales) return app;
    const existing = cache.get(app);
    if (existing) return existing;
    const name = displayText(app.packageDisplayLocales,language,"name");
    const view = { ...app, packageName: name ?? app.packageName,
      label: displayText(app.displayLocales,language,"name") ?? (app.label === app.packageName ? name : undefined) ?? app.label,
      description: displayText(app.displayLocales,language,"description") ?? displayText(app.packageDisplayLocales,language,"description") ?? app.description };
    cache.set(app,view);
    return view;
  };
  const tabs = snapshot.appTabs.map(t => ({...t,definition:present(t.definition)}));
  return {...snapshot,apps:snapshot.apps.map(present),availableApps:snapshot.availableApps.map(present),
    pinnedApps:snapshot.pinnedApps.map(present),appTabs:tabs,activeAppTab:tabs.find(t=>t.id===snapshot.activeAppTab?.id)??null};
}
export function presentResource(resource: ResourceItem, language: string): ResourceItem {
  const manifest=resource.manifest;
  if (!manifest?.displayLocales) return resource;
  const name=displayText(manifest.displayLocales,language,"name")??resource.name;
  const description=displayText(manifest.displayLocales,language,"description")??resource.description;
  return {...resource,name,description,manifest:{...manifest,name,description}};
}
