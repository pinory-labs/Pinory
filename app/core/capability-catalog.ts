import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectMcpServerPlans, type McpServerPlan } from "./mcp-plan.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import type { ExtensionInstallationScope } from "../shared/extension-scope.ts";
import { pathKey } from "./path-utils.ts";
import type { UiCapability, UiCapabilityKind, UiPluginCapabilitySet, UiExtensionManifest, UiSkillItem } from "./types.ts";

export type CapabilityCatalogEntry = UiCapability & {
  pluginPath?: string;
  pluginScope?: ExtensionInstallationScope;
  toolNames: string[];
  requiresTools: boolean;
  pendingToolMetadata: boolean;
  usesDeferredToolSearch: boolean;
};

export async function collectCapabilityCatalog(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  skills?: UiSkillItem[];
  skillRoots?: string[];
}): Promise<CapabilityCatalogEntry[]> {
  const resources = discoverExtensionResources({ cwd: options.cwd, agentDir: options.agentDir, includeDisabled: true });
  const plans = await collectMcpServerPlans({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager: options.settingsManager,
    includeDisabled: true
  });
  const plansByPluginPath = groupPlansByPluginPath(plans);
  const staticSkills = collectStaticSkills(options.skills ?? [], [...options.skillRoots ?? []]);
  const skillByPath = new Map(staticSkills.map((skill) => [pathKey(skill.filePath), skill]));
  const pluginOwnedSkillPaths = new Set<string>();
  const entries: CapabilityCatalogEntry[] = [];
  const coreBrowser = plans.find(plan => plan.coreService === "browser");
  if (coreBrowser) entries.push({ id: "builtin:browser", kind: "tool-set", label: "浏览器", description: "Pinory 内置浏览器、账号与确定性工作流。",
    manualOnly: false, toolSets: ["pinory-browser:browser"], toolNames: (coreBrowser.config.tools ?? []).map(t => `${coreBrowser.toolPrefix}${t.name}`),
    requiresTools: true, pendingToolMetadata: false, usesDeferredToolSearch: true, availability: "available" });

  for (const resource of resources) {
    const manifest = resource.manifest;
    const pluginSkills = collectPluginSkills(resource.path, manifest, skillByPath);
    for (const skill of pluginSkills) pluginOwnedSkillPaths.add(pathKey(skill.filePath));
    const pluginPlans = plansByPluginPath.get(pathKey(resource.path)) ?? [];
    const sets = normalizeCapabilitySets(manifest, pluginPlans);
    const resolvedSets = sets.map((set) => ({
      set,
      key: `${resource.kind}:${manifest.id}:${set.id}`,
      toolNames: toolNamesForSet(set, pluginPlans),
      pendingToolMetadata: capabilitySetMetadataPending(set, pluginPlans),
      usesDeferredToolSearch: capabilitySetUsesDeferredToolSearch(set, pluginPlans)
    }));
    const allToolNames = dedupe(resolvedSets.flatMap((item) => item.toolNames));
    const pluginSetAvailability = capabilitySetsAvailability(resolvedSets);

    entries.push({
      id: stableCapabilityId(resource.kind, resource.path, manifest.id),
      kind: resource.kind,
      label: manifest.name ?? manifest.id,
      description: manifest.description ?? "",
      extensionKind: resource.kind,
      pluginId: manifest.id,
      pluginEnabled: resource.enabled,
      pluginPath: resource.path,
      pluginScope: resource.scope,
      manualOnly: false,
      toolSets: resolvedSets.map((item) => item.key),
      toolNames: allToolNames,
      requiresTools: resolvedSets.some((item) => capabilitySetRequiresTools(item.set)),
      pendingToolMetadata: resolvedSets.some((item) => item.pendingToolMetadata),
      usesDeferredToolSearch: resolvedSets.some((item) => item.usesDeferredToolSearch),
      availability: resource.enabled ? pluginSetAvailability : "plugin-disabled"
    });

    for (const resolvedSet of resolvedSets) {
      entries.push({
        id: stableCapabilityId("tool-set", resource.path, resolvedSet.set.id),
        kind: "tool-set",
        label: resolvedSet.set.label ?? manifest.name ?? resolvedSet.set.id,
        description: resolvedSet.set.description ?? manifest.description ?? "",
        extensionKind: resource.kind,
      pluginId: manifest.id,
        pluginEnabled: resource.enabled,
        pluginPath: resource.path,
        pluginScope: resource.scope,
        manualOnly: false,
        toolSets: [resolvedSet.key],
        toolNames: resolvedSet.toolNames,
        requiresTools: capabilitySetRequiresTools(resolvedSet.set),
        pendingToolMetadata: resolvedSet.pendingToolMetadata,
        usesDeferredToolSearch: resolvedSet.usesDeferredToolSearch,
        availability: resource.enabled ? capabilitySetAvailability(resolvedSet) : "plugin-disabled"
      });
    }

    for (const skill of pluginSkills) {
      const matchingSets = resolvedSets.filter(({ set }) => set.skills.length === 0 || set.skills.includes(skill.name));
      const skillSets = matchingSets.length > 0 || manifest.capabilitySets.length > 0 ? matchingSets : resolvedSets;
      const toolNames = dedupe(skillSets.flatMap((item) => item.toolNames));
      const requiresTools = skillSets.some((item) => capabilitySetRequiresTools(item.set));
      const pendingToolMetadata = skillSets.some((item) => item.pendingToolMetadata);
      const usesDeferredToolSearch = skillSets.some((item) => item.usesDeferredToolSearch);
      entries.push({
        id: stableCapabilityId("skill", skill.filePath, skill.name),
        kind: "skill",
        label: skill.name,
        description: skill.description,
        skillName: skill.name,
        extensionKind: resource.kind,
      pluginId: manifest.id,
        pluginEnabled: resource.enabled,
        pluginPath: resource.path,
        pluginScope: resource.scope,
        manualOnly: skill.disableModelInvocation,
        toolSets: skillSets.map((item) => item.key),
        toolNames,
        requiresTools,
        pendingToolMetadata,
        usesDeferredToolSearch,
        availability: resource.enabled ? capabilitySetsAvailability(skillSets) : "plugin-disabled"
      });
    }
  }

  for (const skill of staticSkills) {
    if (pluginOwnedSkillPaths.has(pathKey(skill.filePath))) continue;
    entries.push({
      id: stableCapabilityId("skill", skill.filePath, skill.name),
      kind: "skill",
      label: skill.name,
      description: skill.description,
      skillName: skill.name,
      manualOnly: skill.disableModelInvocation,
      toolSets: [],
      toolNames: [],
      requiresTools: false,
      pendingToolMetadata: false,
      usesDeferredToolSearch: false,
      availability: "available"
    });
  }

  return dedupeCatalog(entries).sort(compareCapabilities);
}

function collectStaticSkills(knownSkills: UiSkillItem[], skillRoots: string[]): UiSkillItem[] {
  const result = new Map(knownSkills.map((skill) => [pathKey(skill.filePath), skill]));
  for (const root of skillRoots) {
    for (const skillFile of collectSkillFiles(root)) {
      const skill = readStaticSkill(skillFile);
      if (skill && !result.has(pathKey(skill.filePath))) result.set(pathKey(skill.filePath), skill);
    }
  }
  return [...result.values()];
}

export function publicCapability(entry: CapabilityCatalogEntry): UiCapability {
  const {
    pluginPath: _pluginPath,
    pluginScope: _pluginScope,
    toolNames: _toolNames,
    requiresTools: _requiresTools,
    pendingToolMetadata: _pendingToolMetadata,
    usesDeferredToolSearch: _usesDeferredToolSearch,
    ...capability
  } = entry;
  return capability;
}

function collectPluginSkills(pluginPath: string, manifest: UiExtensionManifest, knownSkills: Map<string, UiSkillItem>): UiSkillItem[] {
  const result = new Map<string, UiSkillItem>();
  for (const declaredPath of manifest.skills.map(entry => resolve(pluginPath, entry))) {
    for (const skillFile of collectSkillFiles(declaredPath)) {
      const known = knownSkills.get(pathKey(skillFile));
      const skill = known ?? readStaticSkill(skillFile);
      if (skill) result.set(pathKey(skill.filePath), skill);
    }
  }
  return [...result.values()];
}

function collectSkillFiles(path: string, depth = 0): string[] {
  if (!existsSync(path) || depth > 6) return [];
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return [];
  }
  if (stat.isFile()) return basename(path).toLowerCase() === "skill.md" ? [path] : [];
  if (!stat.isDirectory()) return [];
  const direct = resolve(path, "SKILL.md");
  if (existsSync(direct)) return [direct];
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && entry.name !== "vendor" && !entry.name.startsWith("."))
    .flatMap((entry) => collectSkillFiles(resolve(path, entry.name), depth + 1));
}

function readStaticSkill(filePath: string): UiSkillItem | undefined {
  try {
    const frontmatter = readFrontmatter(readFileSync(filePath, "utf8"));
    const name = stringValue(frontmatter.name) || basename(dirname(filePath));
    if (!name) return undefined;
    return {
      name,
      description: stringValue(frontmatter.description),
      filePath,
      baseDir: dirname(filePath),
      disableModelInvocation: frontmatter["disable-model-invocation"] === true,
      sourceInfo: { source: "plugin", scope: "temporary" }
    };
  } catch {
    return undefined;
  }
}

function readFrontmatter(content: string): Record<string, string | boolean> {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return {};
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return {};
  const result: Record<string, string | boolean> = {};
  for (const line of normalized.slice(4, end).split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
    result[key] = value === "true" ? true : value === "false" ? false : value;
  }
  return result;
}

function normalizeCapabilitySets(manifest: UiExtensionManifest, plans: McpServerPlan[]): UiPluginCapabilitySet[] {
  if (manifest.capabilitySets.length > 0) return manifest.capabilitySets;
  if (plans.length === 0 && (manifest.contracts?.tools?.length ?? 0) === 0) return [];
  return [{
    id: "default",
    label: manifest.name ?? manifest.id,
    description: manifest.description,
    skills: [],
    mcpServers: plans.map((plan) => plan.serverName),
    tools: manifest.contracts?.tools ?? []
  }];
}

function toolNamesForSet(set: UiPluginCapabilitySet, plans: McpServerPlan[]): string[] {
  const allowedServers = new Set(set.mcpServers);
  const declaredTools = new Set(set.tools);
  const restrictServers = allowedServers.size > 0;
  const restrictTools = declaredTools.size > 0;
  const mcpTools = plans.flatMap((plan) => {
    if (restrictServers && !allowedServers.has(plan.serverName)) return [];
    if (!restrictTools && plan.config.toolLoading === "deferred") return [];
    return (plan.config.tools ?? []).flatMap((tool) => {
      const qualified = `${plan.toolPrefix}${sanitizeToolSegment(tool.name)}`;
      if (restrictTools && !declaredTools.has(tool.name) && !declaredTools.has(qualified)) return [];
      return [qualified];
    });
  });
  const runtimeTools = plans.length === 0 || (!restrictServers && mcpTools.length === 0) ? set.tools : [];
  return dedupe([...runtimeTools, ...mcpTools]);
}

function capabilitySetAvailable(set: UiPluginCapabilitySet, toolNames: string[], usesDeferredToolSearch: boolean): boolean {
  return (set.mcpServers.length === 0 && set.tools.length === 0) || toolNames.length > 0 || usesDeferredToolSearch;
}

type ResolvedCapabilitySet = {
  set: UiPluginCapabilitySet;
  toolNames: string[];
  pendingToolMetadata: boolean;
  usesDeferredToolSearch: boolean;
};

function capabilitySetAvailability(item: ResolvedCapabilitySet): UiCapability["availability"] {
  if (item.pendingToolMetadata) return "metadata-pending";
  return capabilitySetAvailable(item.set, item.toolNames, item.usesDeferredToolSearch) ? "available" : "unavailable";
}

function capabilitySetsAvailability(items: ResolvedCapabilitySet[]): UiCapability["availability"] {
  if (items.length === 0) return "available";
  const statuses = items.map(capabilitySetAvailability);
  if (statuses.includes("unavailable")) return "unavailable";
  return statuses.includes("metadata-pending") ? "metadata-pending" : "available";
}

function capabilitySetMetadataPending(set: UiPluginCapabilitySet, plans: McpServerPlan[]): boolean {
  if (set.mcpServers.length === 0) return false;
  const requestedServers = new Set(set.mcpServers);
  const matchingPlans = plans.filter((plan) => requestedServers.has(plan.serverName));
  if (matchingPlans.length !== requestedServers.size) return false;
  return matchingPlans.some((plan) => plan.config.tools === undefined);
}

function capabilitySetUsesDeferredToolSearch(set: UiPluginCapabilitySet, plans: McpServerPlan[]): boolean {
  if (set.tools.length > 0 || set.mcpServers.length === 0) return false;
  const requestedServers = new Set(set.mcpServers);
  const matchingPlans = plans.filter((plan) => requestedServers.has(plan.serverName));
  if (matchingPlans.length !== requestedServers.size) return false;
  return matchingPlans.some((plan) => plan.config.toolLoading === "deferred"
    && (plan.config.tools === undefined || plan.config.tools.length > 0));
}

function capabilitySetRequiresTools(set: UiPluginCapabilitySet): boolean {
  return set.mcpServers.length > 0 || set.tools.length > 0;
}

function groupPlansByPluginPath(plans: McpServerPlan[]): Map<string, McpServerPlan[]> {
  const result = new Map<string, McpServerPlan[]>();
  for (const plan of plans) {
    const key = pathKey(plan.pluginPath);
    result.set(key, [...(result.get(key) ?? []), plan]);
  }
  return result;
}

function stableCapabilityId(kind: string, path: string, name: string): string {
  const hash = createHash("sha256").update(`${pathKey(path)}\0${name}`).digest("hex").slice(0, 16);
  return `${kind}:${hash}`;
}

function dedupeCatalog(entries: CapabilityCatalogEntry[]): CapabilityCatalogEntry[] {
  const result = new Map<string, CapabilityCatalogEntry>();
  for (const entry of entries) if (!result.has(entry.id)) result.set(entry.id, entry);
  return [...result.values()];
}

function compareCapabilities(left: CapabilityCatalogEntry, right: CapabilityCatalogEntry): number {
  const order: Record<UiCapabilityKind, number> = { skill: 0, "tool-set": 1, plugin: 2, app: 3 };
  return order[left.kind] - order[right.kind] || left.label.localeCompare(right.label, "zh-CN") || left.id.localeCompare(right.id);
}

function sanitizeToolSegment(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function stringValue(value: string | boolean | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}
