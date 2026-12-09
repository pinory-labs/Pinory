import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { findAgentResource, type AgentResource } from "./agent-resources.ts";
import { commandTokens, resolveShellPath } from "./command-paths.ts";
import { readRuntimeEnvironment } from "./plugin-manifest.ts";
import { packagePath } from "../../resources/extension-runtime/runtime-manager.mjs";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";

export type LoadedSkillPackage = { id: string; filePath: string; loadedInstructionRevision?: string };
export type SkillScriptInvocation = {
  skillId: string;
  skillRoot: string;
  environment: RuntimeEnvironmentDeclaration;
  interpreter: { value: string; start: number; end: number };
  script: { value: string; start: number; end: number };
  scriptRelativePath: string;
};

const runtimeManifestFile = "pinory.runtime.json";
const scriptExtensions = { python: /\.py$/i, node: /\.[cm]?js$/i, dotnet: /\.dll$/i };

export function skillInstructionRevision(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function readSkillScriptEnvironments(skillRoot: string): Map<string, RuntimeEnvironmentDeclaration> {
  const candidate = resolve(skillRoot, runtimeManifestFile);
  if (!existsSync(candidate)) return new Map();
  const file = packagePath(skillRoot, runtimeManifestFile);
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  if (Object.keys(manifest).some(key => key !== "version" && key !== "scripts") || manifest.version !== 1
    || !manifest.scripts || typeof manifest.scripts !== "object" || Array.isArray(manifest.scripts)) {
    throw new Error(`${runtimeManifestFile} must contain version 1 and a scripts object`);
  }
  const result = new Map<string, RuntimeEnvironmentDeclaration>();
  for (const [path, value] of Object.entries(manifest.scripts as Record<string, unknown>)) {
    if (!path || path.includes("\\") || path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === ".."))
      throw new Error(`${runtimeManifestFile} script paths must be normalized package-relative paths`);
    const environment = readRuntimeEnvironment(value);
    if (!environment) throw new Error(`${runtimeManifestFile} has an empty runtime declaration for ${path}`);
    result.set(path, environment as RuntimeEnvironmentDeclaration);
  }
  return result;
}

export function findSkillScriptInvocations(command: string, cwd: string, skills: readonly LoadedSkillPackage[], projectDir?: string): SkillScriptInvocation[] {
  const skillResources = skills.filter(skill => basename(skill.filePath).toLowerCase() === "skill.md")
    .map(skill => ({ skill, root: dirname(resolve(skill.filePath)) }));
  const tokens = commandTokens(command);
  const invocations: SkillScriptInvocation[] = [];
  let segment: typeof tokens = [];
  const inspect = () => {
    if (segment.length < 2) return;
    const interpreter = segment[0]!;
    const language = commandLanguage(interpreter.value);
    if (!language) return;
    const scripts = language === "dotnet" ? segment.slice(segment[1]?.value === "exec" ? 2 : 1).slice(0, 1) : segment.slice(1);
    for (const script of scripts) {
      if (script.value.startsWith("-")) continue;
      const scriptPath = resolveShellPath(script.value, cwd, projectDir);
      if (!scriptPath) continue;
      if (!scriptExtensions[language].test(scriptPath) || !existsSync(scriptPath)) continue;
      const owner = skillResources.find(({ root }) => findAgentResource([{ path: root, directory: true, executable: true } satisfies AgentResource], scriptPath, cwd));
      if (!owner) continue;
      if (owner.skill.loadedInstructionRevision
        && skillInstructionRevision(owner.skill.filePath) !== owner.skill.loadedInstructionRevision) {
        throw new Error(`Skill ${owner.skill.id} changed after this Agent loaded it; command was not started. Read the current Skill instructions and rebuild the command from that version.`);
      }
      const scriptRelativePath = relative(owner.root, scriptPath).split(sep).join("/");
      const environment = readSkillScriptEnvironments(owner.root).get(scriptRelativePath);
      if (!environment) continue;
      if (environment.language !== language && !(language === "dotnet" && environment.language === "dotnet-aspnetcore"))
        throw new Error(`Skill runtime for ${scriptRelativePath} declares ${environment.language}, but command uses ${language}`);
      invocations.push({ skillId: owner.skill.id, skillRoot: owner.root, environment, interpreter,
        script, scriptRelativePath });
      return;
    }
  };
  for (const token of tokens) {
    if (token.operator) { inspect(); segment = []; }
    else segment.push(token);
  }
  inspect();
  return invocations;
}

/** Use the same Skill command recognition and shell rewriting for both
 * workspaces. The caller provides an authorized install or read-only launch. */
export async function prepareSkillShellCommand(command: string, cwd: string, skills: readonly LoadedSkillPackage[],
  prepare: (invocation: SkillScriptInvocation) => Promise<{ executable: string; script: string }>, projectDir?: string) {
  const replacements = [];
  for (const invocation of findSkillScriptInvocations(command, cwd, skills, projectDir)) {
    const { executable, script } = await prepare(invocation);
    replacements.push({ ...invocation.interpreter, value: shellLiteral(executable) },
      { ...invocation.script, value: shellLiteral(script) });
  }
  for (const replacement of replacements.sort((left, right) => right.start - left.start))
    command = command.slice(0, replacement.start) + replacement.value + command.slice(replacement.end);
  return command;
}

function shellLiteral(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function commandLanguage(command: string): keyof typeof scriptExtensions | undefined {
  const executable = basename(command.replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase();
  if (executable === "node" || executable === "dotnet") return executable;
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(executable)) return "python";
}
