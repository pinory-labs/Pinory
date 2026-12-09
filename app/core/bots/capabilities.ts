import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { AgentExtensionPreference, ProjectAgent } from "../../shared/agents.ts";
import { agentExtensionResources } from "../agent-extension-selection.ts";
import { resolveAgentSkillFiles } from "../agent-skill-resources.ts";
import { resolveExtensionRuntimeEntry } from "../extension-assets.ts";
import { isPackageCodePath } from "../extension-code.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import type { ExtensionSettingsDocuments } from "../extension-settings.ts";
import { agentDir, resourcesDir } from "../paths.ts";
import { pathKey } from "../path-utils.ts";
import { mcpToolPrefix } from "../mcp-tool-definition.ts";
import type { BotCapabilityIssue, BotDataAccessPolicy } from "../../shared/bots.ts";
import type { BotPackage, BotPackageMcp, TaskFile } from "./task-files.ts";
import type { UiMcpServerConfig } from "../types.ts";
import { botHostCapabilitySources, type BotHostCapabilityGrant } from "./host-capabilities.ts";
import { snapshotBotExtensionConfig } from "./configuration-snapshot.ts";
import type { BotWorkspaceSourceMount } from "../security/sandbox/task-workspace.ts";
import { botDataAccessMounts, emptyBotDataAccess } from "./data-access.ts";
import { BotPackageAssetPlanner, isBotPackageAsset } from "./package-assets.ts";
import { botMcpCommandIssue, planBotMcpCommand } from "./package-mcp-plan.ts";
import { botExtensionDependencyMounts } from "./package-dependencies.ts";
import { readSkillScriptEnvironments } from "../skill-runtime.ts";
import type { RuntimeEnvironmentDeclaration } from "../../../resources/extension-runtime/runtime-manager.mjs";

export type BotCapability = { id: string; digest: string; description: string };
export type BotSkill = { name: string; description: string; selectionId: string; path: string; digest: string };
export type BotLoadout = { capabilities: BotCapability[]; skills: BotSkill[] };
export type BotStdioMcpSource = { path: string; kind: "app" | "plugin"; extensionId: string; agentId: string; command: string };
export type BotExecutionAssets = {
  sourceProject: string;
  skills?: readonly BotSkill[];
  skillRuntimeRoots?: ReadonlyMap<string, string>;
  files: TaskFile[];
  extensions: BotPackage[];
  hostCapabilities: BotHostCapabilityGrant[];
  /** Core-only authorization targets, never serialized to the task. */
  stdioMcpSources?: ReadonlyMap<string, BotStdioMcpSource>;
  sourceDirectories?: { path: string; target: string }[];
  extensionDataViews?: Record<string, string>;
  /** Read-only source directories mounted into the task namespace by the Supervisor. */
  sourceMounts: BotWorkspaceSourceMount[];
};
const runnerRoot = "/workspace";
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const capabilityId = (resource: ExtensionResource) => `${resource.kind}_${resource.manifest.id}`;
const capabilitySelectionId = (id: string) => id.replace(/^(app|plugin)_/, "$1:");
const sorted = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function packagedNodeEntry(config: UiMcpServerConfig) {
  const [entry] = config.args ?? [];
  if (config.transport === "stdio" && config.command === "node" && !config.environment && !config.cwd &&
      !Object.keys(config.env ?? {}).length && entry && /^(?:\.\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:mjs|js|cjs|ts|mts|cts)$/i.test(entry) &&
      !entry.replace(/^\.\//, "").split("/").some(part => part.startsWith("."))) return entry;
}

function unavailableBotServer(resource: ExtensionResource, config: UiMcpServerConfig) {
  if (config.transport === "stdio") return botMcpCommandIssue(config);
  if (config.adapter) return packagedBusinessApi(resource, config) ? undefined : "需要项目宿主运行的服务";
  if (!config.entry || !config.handler || config.protocolVersion !== "2026-07-28") return "需要外部 MCP 服务";
}

function packagedBusinessApi({ manifest }: ExtensionResource, config: UiMcpServerConfig) {
  const api = config.adapter && manifest.serverApis[config.adapter.api];
  return api?.transport === "http" && !api.process ? api : undefined;
}

function assessBotCapabilities(project: string, selected: readonly ExtensionResource[], documents: ExtensionSettingsDocuments) {
  const issues: BotCapabilityIssue[] = [];
  const plans = new Map<ExtensionResource, {
    servers: Array<[string, UiMcpServerConfig]>;
    config?: ReturnType<typeof snapshotBotExtensionConfig>["state"];
  }>();
  for (const resource of selected) {
    const manifest = resource.manifest, label = manifest.name ?? manifest.id;
    const servers = Object.entries(manifest.mcp?.servers ?? {}).filter(([name, config]) => {
      const reason = unavailableBotServer(resource, config);
      if (!reason) return true;
      issues.push({ name: `${label} / ${name}`, reason: `此服务在 Bot 中不可用：${reason}` });
      return false;
    });
    const snapshot = manifest.runtimeEntries.length || servers.length
      ? snapshotBotExtensionConfig(project, resource, agentDir, documents) : undefined;
    if (snapshot?.requiredExcluded.length) {
      issues.push({ name: label, reason: `此扩展在 Bot 中不可用：必填配置「${snapshot.requiredExcluded.slice(0, 4).join("、")}」包含不会共享的密钥或本机路径` });
      continue;
    }
    if (snapshot?.excluded.length) issues.push({ name: label,
      reason: `这些密钥或本机路径不会带入 Bot：${snapshot.excluded.slice(0, 4).join("、")}` });
    plans.set(resource, { servers, config: snapshot?.state });
  }
  return { issues, plans };
}

export function botCapabilityIssues(project: string, preference: AgentExtensionPreference): BotCapabilityIssue[] {
  const { selected, documents } = agentExtensionResources(project, agentDir, preference);
  return assessBotCapabilities(project, selected, documents).issues;
}

/** Resolve the real Agent selection, then turn it into a closed set of immutable execution inputs. */
export async function resolveBotLoadout(project: string, agent: ProjectAgent,
  dataAccess: BotDataAccessPolicy = emptyBotDataAccess): Promise<BotLoadout & BotExecutionAssets> {
  const assets = new BotPackageAssetPlanner();
  const capabilities: BotCapability[] = [], skills: BotSkill[] = [], extensions: BotExecutionAssets["extensions"] = [],
    hostCapabilities: BotHostCapabilityGrant[] = [];
  if (agent.extensions.mode === "select" && !agent.extensions.extensionIds.length) {
    const dataViews = botDataAccessMounts(project, dataAccess, [], []);
    return { sourceProject: project, capabilities, skills, extensions, hostCapabilities,
      sourceDirectories: dataViews.directoryViews, extensionDataViews: dataViews.extensionDataViews,
      sourceMounts: dataViews.mounts, files: [] };
  }
  const resources = agentExtensionResources(project, agentDir, agent.extensions);
  const { selected, documents } = resources;
  const stdioMcpSources = new Map<string, BotStdioMcpSource>();
  const { plans } = assessBotCapabilities(project, selected, documents);
  const catalog = await resolveAgentSkillFiles(project, agentDir, resources, agent.extensions);
  const dataViews = botDataAccessMounts(project, dataAccess, selected, catalog);
  const covered = new Set<string>(), packageRoots = new Map<string, { root: string; staged: string; digest: string }>();
  const dependencyMounts: BotWorkspaceSourceMount[] = [];
  let sdkDigest: string | undefined;
  for (const resource of selected.sort((a, b) => sorted(capabilityId(a), capabilityId(b)))) {
    const manifest = resource.manifest, key = `${resource.kind}:${manifest.id}`;
    const label = manifest.name ?? manifest.id;
    covered.add(key);
    const plan = plans.get(resource);
    if (!plan) continue;
    const { servers: declaredServers, config } = plan;
    const providerSources = botHostCapabilitySources(resource);
    if (!manifest.runtimeEntries.length && !manifest.skills.length && !declaredServers.length) continue;
    try {
      const direct = !(await lstat(resource.path)).isDirectory();
      const root = direct ? dirname(resource.path) : resource.path;
      // Keep each extension and the shared SDK at the same relative locations
      // used by installed packages, whether it exposes Pi entries, MCP, or both.
      const staged = `package/extensions/extension-${capabilities.length + 1}`;
      function entryName(entry: string) {
        const result = resolveExtensionRuntimeEntry(resource.path, entry);
        if (pathKey(resolve(root, entry)) !== pathKey(result.entryPath)) throw new Error("运行入口不能是链接");
        return relative(root, result.entryPath).replaceAll("\\", "/");
      }
      const entries = manifest.runtimeEntries.map(entryName);
      if ((entries.length || declaredServers.length) && !config) throw new Error("Bot 扩展缺少分层配置快照");
      const safeManifest = structuredClone(manifest);
      safeManifest.manifestPath = `${runnerRoot}/${staged}/${manifest.format === "app" ? "app.json" : "plugin.json"}`;
      safeManifest.installationScope = "project";
      if (safeManifest.mcp) safeManifest.mcp.servers = Object.fromEntries(declaredServers);
      const required = [...entries, ...(manifest.manifestPath && !direct ? [basename(manifest.manifestPath)] : [])];
      const directory = `${runnerRoot}/${staged}`;
      const includeServerFile = (file: string) => {
        const entry = entryName(file);
        required.push(entry);
        return entry;
      };
      if (declaredServers.length && direct) throw new Error("MCP 服务必须随完整扩展包安装");
      const servers = declaredServers.map(([name, config]): BotPackageMcp => {
        const { handler, tools, toolLoading, connectionTimeoutMs, requestTimeoutMs, toolTimeouts } = config;
        const metadata = { name, tools, toolLoading, connectionTimeoutMs, requestTimeoutMs, toolTimeouts };
        const stdio = packagedNodeEntry(config);
        if (config.transport === "stdio") {
          const plan = stdio ? { transport: "stdio" as const, entry: includeServerFile(stdio),
            args: config.args!.slice(1), protocolVersion: config.protocolVersion }
            : planBotMcpCommand(config, root, directory, includeServerFile);
          stdioMcpSources.set(mcpToolPrefix(resource.kind, manifest.id, name),
            { path: resource.path, kind: resource.kind, extensionId: manifest.id, agentId: agent.id, command: config.command! });
          return { ...metadata, ...plan };
        }
        const business = packagedBusinessApi(resource, config);
        if (business && config.adapter) return { ...metadata, transport: "business", entry: includeServerFile(business.entry), handler: business.handler,
          adapter: config.adapter, version: manifest.version ?? "1.0.0" };
        if (!config.entry || !handler) throw new Error(`「${name}」缺少 MCP 入口`);
        return { ...metadata, entry: includeServerFile(config.entry), handler };
      });
      const dependencies = !direct && (entries.length || servers.length)
        ? await botExtensionDependencyMounts(project,
          { id: manifest.id, kind: resource.kind }, root, directory,
          declaredServers.flatMap(([, server]) => server.environment ? [server.environment] : []), true) : [];
      const contents = await assets.mount(root, directory, isBotPackageAsset,
        [...required, ...providerSources.flatMap(provider => provider.packageFiles)],
        { direct, childMounts: dependencies.map(mount => mount.target) });
      dependencyMounts.push(...dependencies);
      if (entries.length || servers.length) sdkDigest ??= await assets.mount(join(resourcesDir, "extension-runtime"),
        `${runnerRoot}/package/extension-runtime`, name => isPackageCodePath(name) && !/\.test\./.test(name), []);
      capabilities.push({ id: capabilityId(resource), digest: sha(JSON.stringify(
        [entries, servers, contents, sdkDigest, providerSources, config])), description: label });
      packageRoots.set(key, { root, staged, digest: contents });
      for (const provider of providerSources) {
        if (hostCapabilities.some(capability => capability.id === provider.id))
          throw new Error(`Bot 宿主能力重复提供：${provider.id}`);
        hostCapabilities.push({ id: provider.id,
          ...(provider.packageFiles.length ? { packageDirectory: `${runnerRoot}/${staged}` } : {}) });
      }
      if (entries.length || servers.length) {
        extensions.push({ label, entries: entries.map(name => `${directory}/${name}`), package: {
          id: manifest.id, kind: resource.kind, directory, manifest: safeManifest, config: config!,
          sourceDataTarget: dataViews.extensionDataViews[key],
          servers: servers.map(server => "entry" in server ? { ...server, entry: `${directory}/${server.entry}` } : server),
        } });
      }
    } catch (error) {
      throw new Error(`「${label}」无法在 Bot 中使用：${error instanceof Error ? error.message : "扩展包无效"}`);
    }
  }
  const stagedSkillRoots = new Map<string, { digest: string; target: string }>();
  const skillRuntimeRoots = new Map<string, string>();
  for (const { skill, selection: { id: selectionId, owner }, hasOwnDirectory } of catalog) {
    if (owner && !packageRoots.has(selectionId)) continue;
    covered.add(selectionId);
    if (skill.disableModelInvocation) continue;
    if (skills.length >= 128) throw new Error("Agent 启用的 Skill 过多");
    const root = dirname(skill.filePath), name = basename(skill.filePath);
    const flat = name !== "SKILL.md" || !owner && !hasOwnDirectory;
    let environments: RuntimeEnvironmentDeclaration[] = [];
    if (!flat) {
      try { environments = [...readSkillScriptEnvironments(root).values()]; }
      catch { /* A declaration error is reported only when the script is requested. */ }
    }
    const skillDependencies = (target: string) => botExtensionDependencyMounts(project,
      { id: skill.name, kind: "skill" }, root, target, environments);
    const parent = packageRoots.get(selectionId);
    let staged: string, digest: string;
    if (parent) {
      staged = `${parent.staged}/${relative(parent.root, skill.filePath).replaceAll("\\", "/")}`;
      const relativeSkill = relative(parent.root, skill.filePath).replaceAll("\\", "/");
      if (!assets.hasFile(parent.root, relativeSkill)) throw new Error(`「${skill.name}」的 Skill 不在扩展发布包内`);
      digest = sha(JSON.stringify([parent.digest, relativeSkill]));
      if (environments.length) {
        const target = `${runnerRoot}/package/skill-${skills.length + 1}`;
        assets.projectSubtree(parent.root, relative(parent.root, root).replaceAll("\\", "/"), target);
        skillRuntimeRoots.set(skill.name, target);
        dependencyMounts.push(...await skillDependencies(target));
      }
    } else {
      // A flat skill does not grant access to its siblings. A SKILL.md package
      // may use its own scripts and assets (but not arbitrary project paths).
      let snapshot = !flat ? stagedSkillRoots.get(root) : undefined;
      if (!snapshot) {
        const target = `package/skill-${skills.length + 1}`;
        const directory = `${runnerRoot}/${target}`;
        const dependencies = environments.length ? await skillDependencies(directory) : [];
        snapshot = { digest: await assets.mount(root, directory, isBotPackageAsset, [name],
          { direct: flat, childMounts: dependencies.map(mount => mount.target) }), target };
        dependencyMounts.push(...dependencies);
        if (!flat) stagedSkillRoots.set(root, snapshot);
      }
      if (environments.length) skillRuntimeRoots.set(skill.name, `${runnerRoot}/${snapshot.target}`);
      staged = `${snapshot.target}/${name}`; digest = snapshot.digest;
    }
    skills.push({ name: skill.name, description: skill.description ?? "", selectionId, path: `${runnerRoot}/${staged}`, digest });
  }
  if (agent.extensions.mode === "select") for (const key of agent.extensions.extensionIds)
    if (!covered.has(key)) throw new Error(`「${key}」已停用、未安装或不支持在 Bot 中运行。`);
  return { sourceProject: project, capabilities, skills, skillRuntimeRoots, extensions, hostCapabilities, stdioMcpSources,
    sourceDirectories: dataViews.directoryViews, extensionDataViews: dataViews.extensionDataViews,
    sourceMounts: [...dataViews.mounts, ...assets.mounts, ...dependencyMounts], files: [] };
}

export function sourceAllowsBotCapabilities(preference: AgentExtensionPreference, capabilities: readonly BotCapability[] = [],
  skills: readonly Pick<BotSkill, "selectionId">[] = []) {
  if (preference.mode === "inherit") return true;
  const selected = new Set(preference.extensionIds);
  return capabilities.every(({ id }) => selected.has(capabilitySelectionId(id))) &&
    skills.every(({ selectionId }) => selected.has(selectionId));
}

export function botVersionExtensionSelection(capabilities: readonly BotCapability[] = [],
  skills: readonly Pick<BotSkill, "selectionId">[] = []): AgentExtensionPreference {
  return { mode: "select", extensionIds: [...new Set([
    ...capabilities.map(({ id }) => capabilitySelectionId(id)),
    ...skills.map(({ selectionId }) => selectionId),
  ])] };
}

export function installedBotCapabilities(project: string, preference: AgentExtensionPreference, capabilities: readonly BotCapability[] = []) {
  if (!capabilities.length) return true;
  const { selected } = agentExtensionResources(project, agentDir, preference);
  const enabled = new Set(selected.map(capabilityId));
  return capabilities.every(({ id }) => enabled.has(id));
}
