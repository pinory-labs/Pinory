import { observable } from "mobx";
import type { ExtensionUninstallRequest } from "../../shared/extension-uninstall.ts";
import { refreshExtensionDrafts, type ExtensionDraft } from "./extension-drafts.ts";
import { ProjectRequests } from "./project-requests.ts";
import type { ResourceImportKind, ResourceImportPreview, ResourceImportScope, ResourceItem, SkillItem } from "./types.ts";
import { cloneConfig, sameJsonObject } from "./extension-config-values.ts";

export class ExtensionSettingsController {
  readonly state = observable({
    extensionTab: ("apps") as "apps" | "plugins" | "skills",
    selectedAppKey: ("") as string,
    extensionDetailTab: ("settings") as "settings" | "permissions",
    appAvailabilityBusy: (false) as boolean,
    appDrafts: ({}) as Record<string, ExtensionDraft>,
    appAdvancedOpen: (false) as boolean,
    appPanelNeedsReload: (false) as boolean,
    appSaveStatus: ("") as string,
    resources: ([]) as ResourceItem[],
    uninstallRequest: (null) as ExtensionUninstallRequest | null,
    skills: ([]) as SkillItem[],
    selectedSkillPath: ("") as string,
    isLoadingSkills: (false) as boolean,
    skillTogglePath: ("") as string,
    skillError: ("") as string,
    skillAddMode: (false) as boolean,
    skillAddSource: ("search") as "search" | "local",
    skillPluginMode: (false) as boolean,
    skillInstallScope: ("global") as "global" | "project",
    skillSearchQuery: ("") as string,
    skillSearchResults: ([]) as Array<{ package: string; installs: string; url: string }>,
    isSearchingSkills: (false) as boolean,
    skillSearchError: ("") as string,
    installingSkillPackage: ("") as string,
    resourceImportKind: ("skill") as ResourceImportKind,
    resourceImportScope: ("project") as ResourceImportScope,
    resourceImportPath: ("") as string,
    resourceImportPreview: (null) as ResourceImportPreview | null,
    resourceImportOverwrite: (false) as boolean,
    resourceImportError: ("") as string,
    isPreviewingResourceImport: (false) as boolean,
    isApplyingResourceImport: (false) as boolean,
    extensionTogglePath: ("") as string,
    extensionError: ("") as string,
    extensionDrafts: ({}) as Record<string, ExtensionDraft>,
    isSavingExtensions: (false) as boolean,
    extensionSaveStatus: ("") as string,
    extensionPanelNeedsReload: (false) as boolean,
    selectedExtensionPath: ("") as string,
    extensionConfigGroupId: ("") as string,
    extensionAdvancedOpen: (false) as boolean
  }, {});

  readonly reloadPaths = new Set<string>();
  private readonly requests = new ProjectRequests("");
  private readonly fetch: typeof globalThis.fetch;
  constructor(fetch: typeof globalThis.fetch) { this.fetch = fetch; }
  setProject = (projectId: string) => { this.requests.setProject(projectId); this.resetProject(); };
  dispose = () => this.requests.dispose();
  private resetProject() {
    this.state.appDrafts = {}; this.state.extensionDrafts = {}; this.state.resources = [];
    this.state.appPanelNeedsReload = false; this.state.extensionPanelNeedsReload = false;
    this.reloadPaths.clear(); this.state.appSaveStatus = ""; this.state.extensionSaveStatus = "";
    this.state.isSavingExtensions = false; this.state.extensionError = "";
  }
  initialDraft(resource: ResourceItem): ExtensionDraft {
    return { enabled: resource.enabled, backgroundEnabled: resource.projectBackgroundConfigured ? resource.projectBackgroundEnabled ?? false : resource.globalBackgroundEnabled ?? false, config: cloneConfig(resource.config?.effective ?? {}) };
  }
  draft(resource: ResourceItem): ExtensionDraft { return this.state.extensionDrafts[resource.path] ?? this.initialDraft(resource); }
  resetDrafts() {
    const resources = this.state.resources.filter(item => item.type === "extension");
    this.state.extensionDrafts = Object.fromEntries(resources.map(resource => [resource.path, this.initialDraft(resource)]));
    if (!this.state.selectedExtensionPath && resources.length) this.state.selectedExtensionPath = resources[0].path;
    this.state.extensionPanelNeedsReload = false; this.reloadPaths.clear(); this.state.extensionSaveStatus = "";
  }
  async save(afterSaved: (current: () => boolean) => Promise<void>): Promise<string | undefined> {
    if (this.state.isSavingExtensions) return;
    const request = this.requests.begin("save");
    if (!request.projectId) return;
    const state = this.state, resources = state.resources.filter(item => item.type === "extension");
    const submitted = Object.fromEntries(resources.map(resource => {
      const draft = this.draft(resource);
      return [resource.path, { ...draft, config: cloneConfig(draft.config) }];
    }));
    const changes = resources.flatMap(resource => { const draft = this.draft(resource); return draft.enabled !== resource.enabled ? [{ path: resource.path, enabled: draft.enabled, targetScope: "project" }] : []; });
    const configPatches = resources.flatMap(resource => { const draft = this.draft(resource); return !sameJsonObject(draft.config, resource.config?.effective ?? {}) ? [{ path: resource.path, config: draft.config, targetScope: "project" }] : []; });
    const backgroundChanges = resources.flatMap(resource => { const draft = this.draft(resource); return Object.keys(resource.manifest?.projectServices ?? {}).length > 0 && draft.backgroundEnabled !== this.initialDraft(resource).backgroundEnabled ? [{ path: resource.path, targetScope: "project", backgroundEnabled: draft.backgroundEnabled }] : []; });
    state.isSavingExtensions = true; state.extensionTogglePath = ""; state.extensionError = ""; state.extensionSaveStatus = "";
    try {
      const response = await this.fetch("/api/extensions", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: request.projectId, changes, configPatches, backgroundChanges, reload: state.extensionPanelNeedsReload, reloadPaths: [...this.reloadPaths] }) });
      const data = await response.json() as { error?: string; resources?: ResourceItem[]; mcpToolCache?: Array<{ pluginId: string; serverName: string; success: boolean; stale?: boolean; error?: string }> };
      if (!response.ok || data.error) throw new Error(data.error ?? "HTTP " + response.status);
      if (!request.current()) return;
      state.resources = data.resources ?? [];
      const next = Object.fromEntries(state.resources.filter(item => item.type === "extension").map(resource => [resource.path, this.initialDraft(resource)]));
      state.extensionDrafts = refreshExtensionDrafts(submitted, next, state.extensionDrafts);
      state.extensionPanelNeedsReload = false; this.reloadPaths.clear();
      await afterSaved(request.current);
      if (!request.current()) return;
      const failed = (data.mcpToolCache ?? []).filter(item => !item.success);
      if (failed.length) {
        const detail = failed.map(item => item.pluginId + "/" + item.serverName + ": " + (item.error ?? "刷新失败") + (item.stale ? "（仍保留旧缓存）" : "")).join("；");
        state.extensionError = "插件设置已保存，但 MCP 工具清单刷新失败：" + detail; state.extensionSaveStatus = "已保存，MCP 刷新失败"; return state.extensionError;
      }
      state.extensionSaveStatus = "已保存并重载"; return "插件设置已保存并重载。";
    } catch (error) {
      if (request.current()) { state.extensionError = error instanceof Error ? error.message : String(error); state.extensionSaveStatus = "保存失败"; }
    } finally { if (request.current()) state.isSavingExtensions = false; }
  }
}

