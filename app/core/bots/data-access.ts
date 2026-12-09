import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { ProjectAgent } from "../../shared/agents.ts";
import {
  botLocalVaultExtension,
  type BotDataAccessCatalog,
  type BotDataAccessPolicy,
} from "../../shared/bots.ts";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { agentExtensionResources } from "../agent-extension-selection.ts";
import { resolveAgentSkillFiles } from "../agent-skill-resources.ts";
import { agentDir } from "../paths.ts";
import { isSameOrInsideDirectory, pathKey } from "../path-utils.ts";
import { isPrivateManagedStoragePath, managedStorageRoot } from "../project-storage-location.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import { extensionInstallations } from "../extension-installations.ts";
import { readAppManifest } from "../apps/manifest.ts";
import { readPluginManifest } from "../plugin-manifest.ts";
import { isBundledInstallation } from "../builtin-trust.ts";

export type BotReadOnlyMount = { source: string; target: string };

export const emptyBotDataAccess: BotDataAccessPolicy = {
  directories: [],
  extensionData: [],
};
const maxDirectories = 16;
const maxExtensionData = 128;
const maxPathBytes = 1024;
const forbiddenDirectoryNames = new Set([
  ".pi",
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
]);
const browserDataId = "app:pinory-browser";
const extensionDataId = /^(app|plugin|skill):(.+)$/;
const stableId = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 20);
export const botExtensionDataTarget = (identity: string) => {
  const match = extensionDataId.exec(identity);
  if (!match) throw new Error("Bot 扩展数据身份无效");
  return `/workspace/extension-data/${match[1]}-${stableId(identity)}`;
};

export function parseBotDataAccess(value: unknown): BotDataAccessPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Bot 数据授权格式无效");
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some(
      (key) => key !== "directories" && key !== "extensionData",
    ) ||
    !Array.isArray(record.directories) ||
    !Array.isArray(record.extensionData) ||
    record.directories.length > maxDirectories ||
    record.extensionData.length > maxExtensionData ||
    record.directories.some((path) => typeof path !== "string") ||
    record.extensionData.some((id) => typeof id !== "string")
  )
    throw new Error("Bot 数据授权格式无效");

  const directories = [
    ...new Set(
      (record.directories as string[]).map(normalizeRelativeDirectory),
    ),
  ].sort();
  for (let index = 0; index < directories.length; index++) {
    if (
      directories.some(
        (path, other) =>
          other !== index && path.startsWith(`${directories[index]}/`),
      )
    )
      throw new Error("已授权的文件夹不能重复包含彼此");
  }
  const extensionData = [...new Set(record.extensionData as string[])].sort();
  if (extensionData.some((id) => !extensionDataId.test(id)))
    throw new Error("Bot 扩展数据身份无效");
  return { directories, extensionData };
}

export function readBotDataAccess(
  value: string | undefined,
): BotDataAccessPolicy {
  if (value === undefined || value === "") return { ...emptyBotDataAccess };
  try {
    const stored = JSON.parse(value);
    // The former switch only granted the fixed HTTPS query feature. Never turn
    // it into permission to use all of the source Agent's approved vault actions.
    if (stored && typeof stored === "object" && typeof stored.credentialActions === "boolean")
      delete stored.credentialActions;
    return parseBotDataAccess(stored);
  } catch (error) {
    throw new Error("Bot 数据授权配置无效，请重新保存", { cause: error });
  }
}

/** The vault is mediated by Core. It is never a mount or a path in a model prompt. */
export function botMountableDataAccess(policy: BotDataAccessPolicy): BotDataAccessPolicy {
  return { directories: policy.directories, extensionData: policy.extensionData.filter(id => id !== botLocalVaultExtension) };
}

/** Find the grants retained by a policy change, so revocations can stop active work. */
export function effectiveBotDataAccess(
  version: BotDataAccessPolicy,
  current: BotDataAccessPolicy,
): BotDataAccessPolicy {
  const directories = new Set(current.directories),
    extensionData = new Set(current.extensionData);
  return {
    directories: version.directories.filter((path) => directories.has(path)),
    extensionData: version.extensionData.filter((id) => extensionData.has(id)),
  };
}

function normalizeRelativeDirectory(value: string): string {
  if (
    !value ||
    Buffer.byteLength(value) > maxPathBytes ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /[\0-\x1f\x7f]/.test(value)
  )
    throw new Error("请选择项目内的普通文件夹");
  const parts = value.split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        forbiddenDirectoryNames.has(part.toLowerCase()) ||
        /[<>:"|?*\p{Cs}]/u.test(part) ||
        /[. ]$/.test(part),
    )
  )
    throw new Error("该文件夹不能授权给 Bot");
  return parts.join("/");
}

function projectRoot(project: string): string {
  const root = resolve(project);
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Bot 来源项目目录无效");
  return realpathSync(root);
}

function checkedDirectory(root: string, relativePath: string): string {
  const parts = normalizeRelativeDirectory(relativePath).split("/");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error("Bot 授权路径必须是项目内、不经过链接的文件夹");
  }
  const target = realpathSync(current);
  if (protectedStoragePath(target)) throw new Error("该文件夹不能授权给 Bot");
  const rel = relative(root, target);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    pathKey(join(root, rel)) !== pathKey(target)
  )
    throw new Error("Bot 授权文件夹必须位于来源项目内");
  return target;
}

function protectedStoragePath(path: string) {
  return isPrivateManagedStoragePath(path) || isSameOrInsideDirectory(path, managedStorageRoot);
}

type SourceSkills = Awaited<ReturnType<typeof resolveAgentSkillFiles>>;

function extensionOptions(
  project: string,
  selected: readonly ExtensionResource[],
  skills: SourceSkills,
  protectedExtensions = credentialProviderData(project, selected),
) {
  const options: BotDataAccessCatalog["extensions"] = [];
  for (const resource of selected) {
    if (resource.kind !== "app" && resource.kind !== "plugin") continue;
    const id = `${resource.kind}:${resource.manifest.id}`;
    const option = { id, name: resource.manifest.name ?? resource.manifest.id, kind: resource.kind };
    if (id === botLocalVaultExtension) {
      if (resource.scope === "system" && resource.enabled && !resource.error &&
          resource.manifest.secretProvider?.provider === "local" &&
          isBundledInstallation(resource.kind, resource.manifest.id, resource.path))
        options.push({ ...option, access: "core-vault" });
    } else if (!protectedExtensions.has(id)) {
      options.push(id === browserDataId ? { ...option, access: "browser-workflows" } : option);
    }
  }
  for (const { skill } of skills) {
    options.push({
      id: `skill:${skill.name}`,
      name: skill.name,
      kind: "skill" as const,
    });
  }
  return [
    ...new Map(options.map((option) => [option.id, option])).values(),
  ].sort(
    (a, b) => a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id),
  );
}

let systemCredentialData: Set<string> | undefined;
function credentialProviderData(project: string, selected: readonly ExtensionResource[]): Set<string> {
  // Installing a package over a bundled provider does not turn the existing
  // data directory into ordinary shareable data. System packages are part of
  // this host's installation and only change when the host is upgraded.
  if (!systemCredentialData) {
    const bundled = new Set<string>();
    for (const kind of ["app", "plugin"] as const) {
      for (const installation of extensionInstallations(project, agentDir, kind)) {
        if (installation.scope !== "system") continue;
        const manifest = (kind === "app" ? readAppManifest : readPluginManifest)(installation.path);
        if (manifest.secretProvider) bundled.add(`${kind}:${manifest.id}`);
      }
    }
    systemCredentialData = bundled;
  }
  const protectedExtensions = new Set(systemCredentialData);
  for (const resource of selected) if (resource.manifest.secretProvider) protectedExtensions.add(`${resource.kind}:${resource.manifest.id}`);
  return protectedExtensions;
}

/** Enumerate one level only. Reading files is not needed to render the picker. */
export function browseBotProjectDirectories(
  project: string,
  directory = "",
  search = "",
) {
  const root = projectRoot(project);
  const current = directory ? checkedDirectory(root, directory) : root;
  const parent = relative(root, current).split(sep).filter(Boolean).join("/");
  const query = search.trim().normalize("NFC").toLowerCase();
  const limit = 300;
  const folders = readdirSync(current, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !entry.name.startsWith(".") &&
        !protectedStoragePath(join(current, entry.name)) &&
        entry.name.normalize("NFC").toLowerCase().includes(query),
    )
    .flatMap((entry) => {
      const path = parent ? `${parent}/${entry.name}` : entry.name;
      try {
        normalizeRelativeDirectory(path);
        return [{ name: entry.name, path }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  return {
    directory: parent,
    folders: folders.slice(0, limit),
    hasMoreFolders: folders.length > limit,
  };
}

export async function botDataAccessCatalog(
  project: string,
  agent: ProjectAgent,
  policy: BotDataAccessPolicy,
  directory = "",
  search = "",
): Promise<BotDataAccessCatalog> {
  const listing = browseBotProjectDirectories(project, directory, search);
  const resources = agentExtensionResources(project, agentDir, agent.extensions);
  const extensions = extensionOptions(project, resources.selected,
    await resolveAgentSkillFiles(project, agentDir, resources, agent.extensions));
  if (policy.extensionData.includes(botLocalVaultExtension) && !extensions.some(item => item.id === botLocalVaultExtension)) {
    extensions.push({ id: botLocalVaultExtension, name: "本地凭据保险库", kind: "plugin", access: "core-vault", unavailable: true });
  }
  return { policy, ...listing, extensions };
}

/**
 * Turn user-visible grants into exact source paths and safe virtual targets.
 * Author directories are bind-mounted live, so updates are visible on the next run.
 */
export function botDataAccessMounts(
  project: string,
  rawPolicy: unknown,
  selected: readonly ExtensionResource[],
  skills: SourceSkills,
): {
  mounts: BotReadOnlyMount[];
  directoryViews: { path: string; target: string }[];
  extensionDataViews: Record<string, string>;
} {
  const policy = botMountableDataAccess(parseBotDataAccess(rawPolicy));
  const root = projectRoot(project);
  const protectedExtensions = policy.extensionData.length ? credentialProviderData(project, selected) : new Set<string>();
  const selectedExtensions = new Map(
    (policy.extensionData.length
      ? extensionOptions(project, selected, skills, protectedExtensions)
      : []
    ).map((option) => [option.id, option]),
  );
  const mounts: BotReadOnlyMount[] = [];
  const directoryViews = policy.directories.map((path, index) => {
    const source = checkedDirectory(root, path);
    const target = `/workspace/source/folder-${index + 1}`;
    mounts.push({ source, target });
    return { path, target };
  });
  const extensionDataViews: Record<string, string> = {};
  for (const identity of policy.extensionData) {
    if (protectedExtensions.has(identity)) continue;
    const option = selectedExtensions.get(identity);
    if (!option)
      throw new Error(
        `来源 Agent 已不再启用「${identity}」，请更新 Bot 的扩展数据授权`,
      );
    const dataRoot = extensionDataPath(
      project,
      identity.slice(identity.indexOf(":") + 1),
      option.kind,
    );
    const source = identity === browserDataId ? join(dataRoot, "workflows") : dataRoot;
    const stat = existsSync(source) ? lstatSync(source) : undefined;
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory()))
      throw new Error(`「${option.name}」的数据目录不是安全的普通文件夹`);
    if (!stat) continue;
    // Reject linked ancestors as well as a linked data root.
    const relativePath = relative(root, source);
    if (relativePath.startsWith(`..${sep}`) || relativePath === "..")
      throw new Error(`「${option.name}」的数据目录不属于来源项目`);
    let current = root;
    for (const part of relativePath.split(sep)) {
      current = join(current, part);
      const component = lstatSync(current);
      if (component.isSymbolicLink())
        throw new Error(`「${option.name}」的数据目录不能经过链接`);
    }
    const target = botExtensionDataTarget(identity);
    if (identity === browserDataId) {
      mounts.push({ source: realpathSync(source), target: `${target}/workflows` });
    } else {
      // A grant covers business data. Runtime artifacts must be selected by
      // the runner, independently of this grant, for its actual platform.
      for (const item of readdirSync(source, { withFileTypes: true })) {
        if (["dependencies", "runtime-home"].includes(item.name.toLowerCase()) || !item.isDirectory() && !item.isFile()) continue;
        if (/[\\,\r\n]/.test(item.name)) continue;
        mounts.push({ source: join(source, item.name), target: `${target}/${item.name}` });
      }
    }
    extensionDataViews[identity] = target;
  }
  return { mounts, directoryViews, extensionDataViews };
}

/** Validate a changed policy against the current Agent before it is saved. */
export async function validateBotDataAccess(
  project: string,
  agent: ProjectAgent,
  value: unknown,
) {
  const policy = parseBotDataAccess(value);
  if (policy.extensionData.length) {
    const resources = agentExtensionResources(project, agentDir, agent.extensions);
    const skills = policy.extensionData.some(id => id.startsWith("skill:"))
      ? await resolveAgentSkillFiles(project, agentDir, resources, agent.extensions) : [];
    const allowed = new Set(extensionOptions(project, resources.selected, skills).map(option => option.id));
    if (policy.extensionData.some((id) => !allowed.has(id)))
      throw new Error("只能授权来源 Agent 已启用扩展的数据");
  }
  if (policy.directories.length) {
    const root = projectRoot(project);
    for (const path of policy.directories) checkedDirectory(root, path);
  }
  return policy;
}
