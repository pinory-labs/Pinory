import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { loadPiCodingAgent } from "./runtime-loader.ts";
import { agentAllowsCapability, type AgentExtensionPreference } from "../shared/agents.ts";
import type { ExtensionResource } from "./extension-discovery.ts";
import type { ExtensionSettingsDocuments } from "./extension-settings.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { resourcesDir, resourceSettingsFile, resourceSkillsDir } from "./paths.ts";
import { readJsonFile } from "./json-file.ts";
import { canonicalPath, pathInside } from "./security/resources.ts";
import { installedRequirements, installedVersionError } from "./platform/execution.ts";

export function additionalAgentSkillPaths(resources: readonly ExtensionResource[], configured?: readonly string[]): string[] {
  return [...new Set([
    ...(existsSync(resourceSkillsDir) ? [resourceSkillsDir] : []),
    ...(configured ?? []).map(path => isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")
      ? path : resolve(resourcesDir, path)),
    ...resources.flatMap(resource => resource.manifest.skills.map(entry => resolve(resource.path, entry))),
  ])];
}

export function configuredAgentSkillPaths() {
  let configured: unknown;
  try { configured = (readJsonFile(resourceSettingsFile) as { skills?: unknown } | undefined)?.skills; }
  catch { /* Malformed installation settings are reported by the main resource loader. */ }
  return Array.isArray(configured) ? configured.filter((path): path is string => typeof path === "string" && Boolean(path.trim())) : [];
}

/** Keep whole-package ownership ahead of independent Skill selection. */
export function agentSkillSelector(installed: readonly ExtensionResource[], preference?: AgentExtensionPreference) {
  const packages = installed.map(owner => ({ owner, root: canonicalPath(owner.path) }));
  return (skill: Skill, path = canonicalPath(skill.filePath)) => {
    const owner = packages.find(({ root }) => isSameOrInsideDirectory(root, path))?.owner;
    let selected = agentAllowsCapability(preference, { extensionKind: owner?.kind, pluginId: owner?.manifest.id, skillName: skill.name });
    // Bundled Skills inherit their owner. Only an independent package owns a separate contract.
    if (selected && !owner) {
      try { selected = !installedVersionError(installedRequirements(dirname(skill.filePath))); }
      catch { selected = false; }
    }
    return { owner, selected, id: owner ? `${owner.kind}:${owner.manifest.id}` : `skill:${skill.name}` };
  };
}

/** Resolve source Skill files without running extensions or installing missing packages. */
export async function resolveAgentSkillFiles(cwd: string, agentDir: string, resources: {
  installed: readonly ExtensionResource[];
  selected: readonly ExtensionResource[];
  documents: ExtensionSettingsDocuments;
}, preference?: AgentExtensionPreference) {
  if (preference?.mode === "select" && !preference.extensionIds.length) return [];
  const { DefaultPackageManager, loadSkills, SettingsManager } = await loadPiCodingAgent();
  const settingsManager = SettingsManager.fromStorage({
    withLock(scope, fn) { fn(JSON.stringify(resources.documents[scope])); },
  }, { projectTrusted: true });
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
  const roots = [resourceSkillsDir, join(agentDir, "skills"), join(cwd, ".pi", "skills"), join(cwd, ".agents", "skills")];
  const resolved = (await manager.resolve(async () => "skip")).skills.filter(item => item.enabled &&
    // Pi also discovers Skills in directories above the source project, and
    // in the OS user's home. Automatic discovery there is not an export grant.
    (item.metadata.source !== "auto" || roots.some(root => pathInside(root, item.path))));
  const { skills } = loadSkills({ cwd, agentDir, includeDefaults: false,
    skillPaths: [...resolved.map(item => item.path), ...additionalAgentSkillPaths(resources.selected, configuredAgentSkillPaths())] });
  const selectedOwners = new Set(resources.selected);
  const select = agentSkillSelector(resources.installed, preference);
  const dataRoots = [join(agentDir, "data"), join(cwd, ".pi", "data"), join(resourcesDir, "data")];
  return skills.flatMap(skill => {
    // An explicitly configured Skill outside a Skill tree grants just that
    // file. A link must not turn another directory into permission to share it.
    let canonical: string;
    try { canonical = realpathSync(skill.filePath); } catch { return []; }
    if (pathKey(canonical) !== pathKey(skill.filePath) || dataRoots.some(root => pathInside(root, canonical))) return [];
    const selection = select(skill, pathKey(canonical));
    if (!selection.selected || selection.owner && !selectedOwners.has(selection.owner)) return [];
    // SKILL.md at the collection root must not turn its sibling Skills into
    // an implicit grant. An independently packaged Skill can use its assets.
    const hasOwnDirectory = roots.some(root => relative(root, dirname(canonical)) !== "" && pathInside(root, canonical));
    return [{ skill, selection, hasOwnDirectory }];
  });
}
