import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { controlPlane } from "./control-plane/index.ts";
import { LastProjectAgentError } from "./control-plane/agents.ts";
import { BotRepository } from "./bots/repository.ts";
import { projectAgentDir } from "./paths.ts";
import { currentProjectAgent, withProjectAgent } from "./agent-context.ts";
import { canonicalPath } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";
import { defaultAgentPreferences, type AgentPreferences, type ProjectAgent } from "../shared/agents.ts";

const configurationCache = new Map<string, { signature: string; value: AgentPreferences }>();
const initializedProjects = new WeakMap<object, Set<string>>();
const retiringAgents = new Set<string>();
const identityKey = (projectDir: string, id: string) => `${pathKey(resolve(projectDir))}\0${id}`;

export class ProjectAgentError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ProjectAgentError";
    this.statusCode = statusCode;
  }
}

function agentDirectory(projectDir: string, id: string): string {
  const directory = projectAgentDir(projectDir, id);
  if (pathKey(canonicalPath(directory)) !== pathKey(join(canonicalPath(projectDir), ".pi", "agents", id))) throw new ProjectAgentError("Agent 配置目录不能指向项目外部", 403);
  return directory;
}
function text(value: unknown, limit: number, required = false): string {
  if (typeof value !== "string" || value.length > limit || required && !value.trim()) throw new ProjectAgentError("Agent 配置内容无效");
  return value.trim();
}
export function validateAgentPreferences(value: unknown): AgentPreferences {
  if (!value || typeof value !== "object") throw new ProjectAgentError("Agent 配置无效");
  const data = value as AgentPreferences;
  const name = text(data.name, 100, true), description = text(data.description, 200);
  if (!data.model || !["inherit", "select"].includes(data.model.mode) || !data.extensions || !["inherit", "select"].includes(data.extensions.mode)) throw new ProjectAgentError("Agent 配置无效");
  const model: AgentPreferences["model"] = data.model.mode === "inherit" ? { mode: "inherit" } : {
    mode: "select", provider: text(data.model.provider, 200, true), modelId: text(data.model.modelId, 300, true),
    ...(data.model.thinking ? { thinking: text(data.model.thinking, 30) } : {}),
  };
  if (model.mode === "select" && model.thinking && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(model.thinking)) throw new ProjectAgentError("思考强度无效");
  if (data.extensions.mode === "select" && !Array.isArray(data.extensions.extensionIds)) throw new ProjectAgentError("扩展选择无效");
  const extensions: AgentPreferences["extensions"] = data.extensions.mode === "inherit" ? { mode: "inherit" } : {
    mode: "select", extensionIds: [...new Set(data.extensions.extensionIds)],
  };
  if (extensions.mode === "select" && (!Array.isArray(data.extensions.mode === "select" && data.extensions.extensionIds)
    || extensions.extensionIds.length > 1000 || extensions.extensionIds.some(id => typeof id !== "string" || !/^[\w.@:/-]{1,200}$/.test(id)))) throw new ProjectAgentError("扩展选择无效");
  return { name, description, model, extensions };
}
function writeConfiguration(projectDir: string, id: string, preferences: AgentPreferences, instructions?: string): void {
  const directory = agentDirectory(projectDir, id);
  mkdirSync(directory, { recursive: true });
  const file = checkedAgentFile(projectDir, id, "agent.json"), temporary = `${file}.${randomUUID()}.tmp`;
  const target = instructions === undefined ? undefined : checkedAgentFile(projectDir, id, "AGENTS.md");
  const draft = target ? `${target}.${randomUUID()}.tmp` : undefined;
  const previous = existsSync(file) ? readFileSync(file) : undefined;
  let published = false;
  try {
    // Prepare both files before publishing either. Ordinary write failures do
    // not leave new preferences paired with the previous instructions.
    writeFileSync(temporary, JSON.stringify(preferences, null, 2) + "\n");
    if (draft) writeFileSync(draft, instructions!);
    renameSync(temporary, file); published = true;
    if (draft) renameSync(draft, target!);
  } catch (error) {
    if (published) {
      if (previous) { writeFileSync(temporary, previous); renameSync(temporary, file); }
      else rmSync(file, { force: true });
    }
    throw error;
  } finally {
    rmSync(temporary, { force: true }); if (draft) rmSync(draft, { force: true }); configurationCache.delete(file);
  }
}
function readConfiguration(projectDir: string, id: string): AgentPreferences {
  const file = checkedAgentFile(projectDir, id, "agent.json"), stats = statSync(file);
  const signature = `${stats.size}:${stats.mtimeMs}`, cached = configurationCache.get(file);
  if (cached?.signature === signature) return structuredClone(cached.value);
  const value = validateAgentPreferences(JSON.parse(readFileSync(file, "utf8")));
  configurationCache.set(file, { signature, value });
  while (configurationCache.size > 2048) configurationCache.delete(configurationCache.keys().next().value!);
  return structuredClone(value);
}
function checkedAgentFile(projectDir: string, id: string, name: string): string {
  const directory = agentDirectory(projectDir, id), file = join(directory, name);
  if (pathKey(canonicalPath(file)) !== pathKey(join(canonicalPath(directory), name))) throw new ProjectAgentError("Agent 配置文件不能是外部链接", 403);
  if (existsSync(file) && (!statSync(file).isFile() || statSync(file).size > (name === "AGENTS.md" ? 400_000 : 256_000))) throw new ProjectAgentError("Agent 配置文件无效或过大");
  return file;
}
/** Register a fresh default Agent. Existing installations are migrated manually. */
export function ensureProjectAgents(projectDir: string): void {
  const plane = controlPlane(), project = plane.projects.findByPath(projectDir);
  if (!project) return;
  const initialized = initializedProjects.get(plane.database) ?? new Set<string>();
  initializedProjects.set(plane.database, initialized);
  if (initialized.has(project.id)) return;
  if (!plane.agents.list(project.id).length) {
    writeConfiguration(project.path, project.assistantId, defaultAgentPreferences(project.name));
    plane.database.transaction(() => plane.agents.create(project.id, project.assistantId));
  }
  initialized.add(project.id);
}
export function resolveProjectAgent(projectDir: string, agentId?: string): { projectId: string; agentId: string; projectDir: string } {
  const plane = controlPlane(), project = plane.projects.findByPath(projectDir);
  if (!project) {
    if (agentId && agentId !== "default") throw new ProjectAgentError("项目尚未登记", 404);
    return { projectId: "", agentId: "default", projectDir: resolve(projectDir) };
  }
  ensureProjectAgents(project.path);
  const id = agentId ?? currentProjectAgent(project.path)?.agentId ?? plane.projects.find(project.id)!.assistantId;
  if (retiringAgents.has(identityKey(project.path, id))) throw new ProjectAgentError("Agent 正在删除", 409);
  const registered = plane.agents.find(project.id, id);
  if (!registered || registered.archived) throw new ProjectAgentError("Agent 不存在或已删除", 404);
  return { projectId: project.id, agentId: id, projectDir: project.path };
}
export function defaultProjectAgentId(projectDir: string): string {
  ensureProjectAgents(projectDir);
  return controlPlane().projects.findByPath(projectDir)?.assistantId ?? "default";
}
export function inProjectAgent<T>(projectDir: string, agentId: string | undefined, run: () => T): T {
  return withProjectAgent(resolveProjectAgent(projectDir, agentId), run);
}
export function listProjectAgents(projectDir: string): ProjectAgent[] {
  const identity = resolveProjectAgent(projectDir), plane = controlPlane();
  if (!identity.projectId) return [];
  const defaultId = plane.projects.find(identity.projectId)!.assistantId;
  return plane.agents.list(identity.projectId).map(agent => ({ ...readConfiguration(projectDir, agent.id), id: agent.id,
    projectId: identity.projectId, isDefault: agent.id === defaultId, instructions: "" }));
}
/** Cached preferences without reading the Agent's instruction file. */
export function readProjectAgentPreferences(projectDir: string, agentId?: string): AgentPreferences | undefined {
  const identity = resolveProjectAgent(projectDir, agentId);
  return identity.projectId ? readConfiguration(projectDir, identity.agentId) : undefined;
}
export function readProjectAgent(projectDir: string, agentId?: string): ProjectAgent | undefined {
  const identity = resolveProjectAgent(projectDir, agentId);
  if (!identity.projectId) return;
  const instructionsPath = checkedAgentFile(projectDir, identity.agentId, "AGENTS.md");
  return { ...readConfiguration(projectDir, identity.agentId), id: identity.agentId, projectId: identity.projectId,
    isDefault: controlPlane().projects.find(identity.projectId)!.assistantId === identity.agentId,
    instructions: existsSync(instructionsPath) ? readFileSync(instructionsPath, "utf8") : "" };
}
export function createProjectAgent(projectDir: string, name: string, description: string): ProjectAgent {
  const identity = resolveProjectAgent(projectDir), preferences = validateAgentPreferences(defaultAgentPreferences(name, description));
  if (!identity.projectId) throw new ProjectAgentError("项目尚未登记", 404);
  const id = randomUUID();
  writeConfiguration(projectDir, id, preferences, "");
  try { controlPlane().agents.create(identity.projectId, id); }
  catch (error) { rmSync(agentDirectory(projectDir, id), { recursive: true, force: true }); throw error; }
  return readProjectAgent(projectDir, id)!;
}
export function updateProjectAgent(projectDir: string, agentId: string, patch: Partial<AgentPreferences> & { instructions?: string }): ProjectAgent {
  const existing = readProjectAgent(projectDir, agentId);
  if (!existing) throw new ProjectAgentError("Agent 不存在", 404);
  const preferences = validateAgentPreferences({ ...existing, ...patch });
  if (patch.instructions !== undefined && (typeof patch.instructions !== "string" || patch.instructions.length > 100_000)) throw new ProjectAgentError("Agent 指令过长");
  writeConfiguration(projectDir, agentId, preferences, patch.instructions);
  controlPlane().database.audit("agent.update", agentId);
  return readProjectAgent(projectDir, agentId)!;
}
export function archiveProjectAgent(projectDir: string, agentId: string): void {
  const project = controlPlane().projects.findByPath(projectDir);
  if (!project) throw new ProjectAgentError("项目不存在", 404);
  new BotRepository(controlPlane().database).assertSourceRemovable(project.id, agentId);
  try { controlPlane().agents.archive(project.id, agentId); }
  catch (error) {
    if (error instanceof LastProjectAgentError) throw new ProjectAgentError(error.message);
    throw error;
  }
}
export async function withAgentRetirement(projectDir: string, agentId: string, run: () => Promise<void>): Promise<void> {
  resolveProjectAgent(projectDir, agentId);
  const key = identityKey(projectDir, agentId); retiringAgents.add(key);
  try { await run(); } finally { retiringAgents.delete(key); }
}
export function setDefaultProjectAgent(projectDir: string, agentId: string): void {
  const identity = resolveProjectAgent(projectDir, agentId), plane = controlPlane();
  plane.database.transaction(() => { plane.database.sql.prepare("UPDATE projects SET assistant_id=?,updated_at=? WHERE id=?").run(agentId, Date.now(), identity.projectId); plane.database.audit("agent.default", agentId); });
}
