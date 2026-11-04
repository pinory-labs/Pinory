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
  const skillResources = skills.map(skill => ({ skill, root: dirname(resolve(skill.filePath)) }));
  const tokens = commandTokens(command);
  const invocations: SkillScriptInvocation[] = [];
  let segment: typeof tokens = [];
  const inspect = () => {
    if (segment.length < 2) return;
    const interpreter = segment[0]!;
    const language = commandLanguage(interpreter.value);
      if (!language) return;
    for (const script of segment.slice(1)) {
      if (script.value.startsWith("-")) continue;
      const scriptPath = resolveShellPath(script.value, cwd, projectDir);
      if (!scriptPath) continue;
      if (!existsSync(scriptPath) || !new RegExp(`\\.(?:${language === "python" ? "py" : "[cm]?js"})$`, "i").test(scriptPath)) continue;
      const owner = skillResources.find(({ root }) => findAgentResource([{ path: root, directory: true, executable: true } satisfies AgentResource], scriptPath, cwd));
      if (!owner) continue;
      if (owner.skill.loadedInstructionRevision
        && skillInstructionRevision(owner.skill.filePath) !== owner.skill.loadedInstructionRevision) {
        throw new Error(`Skill ${owner.skill.id} changed after this Agent loaded it; command was not started. Read the current Skill instructions and rebuild the command from that version.`);
      }
      const scriptRelativePath = relative(owner.root, scriptPath).split(sep).join("/");
      const environment = readSkillScriptEnvironments(owner.root).get(scriptRelativePath);
      if (!environment) continue;
      if (environment.language !== language) throw new Error(`Skill runtime for ${scriptRelativePath} declares ${environment.language}, but command uses ${language}`);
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

function commandLanguage(command: string): "node" | "python" | undefined {
  const executable = basename(command.replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase();
  if (executable === "node") return "node";
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(executable)) return "python";
}
