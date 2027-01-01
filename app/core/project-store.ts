import { randomUUID } from "node:crypto";
import { existsSync,mkdirSync,readdirSync,rmSync } from "node:fs";
import { basename,join,parse,resolve } from "node:path";
import { defaultExecutionMode,isExecutionMode,projectCreationExecutionMode } from "../shared/execution-mode.ts";
import { closeAgentStateAt } from "./agent-state.ts";
import { controlPlane } from "./control-plane/index.ts";
import { adoptHostApprovalPolicy } from "./control-plane/security.ts";
import { forgetWorkspaceProject } from "./control-plane/workspace-presentation.ts";
import { nativeCanonicalPath } from "./security/resources.ts";
import { isPathInsideDirectory,isSameOrInsideDirectory,normalizePathInput,pathKey } from "./path-utils.ts";
import { appHomeDir,defaultProjectDir,projectRoot,projectsFile } from "./paths.ts";
import { forgetProjectSessions } from "./session-store.ts";
import type { UiProject,UiProjectFile } from "./types.ts";
import { currentRequestIdentity } from './request-identity.ts';
import { BotRepository } from "./bots/repository.ts";
import { removeProjectModelSecrets } from "./model-connection-secrets.ts";

function visibleProject(project: UiProject): boolean { const identity = currentRequestIdentity();
  return identity?.provider !== 'oidc' || identity.projectIds?.includes(project.id) === true;
}
function assertProjectOwner(): void { if (currentRequestIdentity()?.provider === 'oidc') throw new Error('项目登记和执行权限由宿主管理员管理'); }

export type ProjectSecuritySettings = Required<Pick<UiProject, "executionMode">>;

export type DeleteProjectMode = "keepData" | "deleteData";

const transientProjectSecuritySettings = new Map<string, ProjectSecuritySettings>();

const defaultProjectSecuritySettings: ProjectSecuritySettings = {
  executionMode: defaultExecutionMode
};

export function listProjects(): UiProject[] {
  ensureUserdata();
  const { database, projects } = controlPlane();
  if (!database.sql.prepare("SELECT 1 FROM metadata WHERE key='projects_initialized'").get()) {
    database.transaction(() => {
      if (database.sql.prepare("SELECT 1 FROM metadata WHERE key='projects_initialized'").get()) return;
      if (existsSync(projectsFile)) throw new Error("检测到旧项目登记文件；请先人工核对并导入控制库，不自动读取或覆盖旧数据");
      if (!projects.list().length) projects.create(createDefaultProject());
      database.sql.exec("INSERT INTO metadata VALUES ('projects_initialized','1')");
    });
  }
  return projects.list().filter(visibleProject);
}

export function addProject(path: string, name?: string, options: { isolationReady?: boolean } = {}): UiProject {
  assertProjectOwner();
  const projectPath = normalizeProjectPath(path);
  const existingProjects = listProjects();
  const { database, projects } = controlPlane();
  const projectName = normalizeAssistantName(name);
  return database.transaction(() => {
    const existing = projects.findByPath(projectPath);
    if (existing) {
      return projectName && existing.name !== projectName ? projects.update(existing.id, { name: projectName }) : existing;
    }
    const transientSettings = transientProjectSecuritySettings.get(pathKey(projectPath));
    const executionMode = transientSettings?.executionMode === "host-unrestricted"
      ? "host-unrestricted"
      : projectCreationExecutionMode(existingProjects.length, options.isolationReady === true);
    const project = projects.create({
      id: randomUUID(), executionMode,
      name: projectName || basename(projectPath) || "项目助手", path: projectPath, summary: "项目助手"
    });
    transientProjectSecuritySettings.delete(pathKey(projectPath));
    adoptHostApprovalPolicy(projectPath);
    return project;
  });
}

export function readProjectSecuritySettings(projectPath: string): ProjectSecuritySettings {
  const normalizedPath = normalizeProjectPath(projectPath);
  const project = controlPlane().projects.findByPath(normalizedPath);
  if (project) return withDefaultProjectSecuritySettings(project);
  return transientProjectSecuritySettings.get(pathKey(normalizedPath)) ?? { ...defaultProjectSecuritySettings };
}

export function writeProjectSecuritySettings(
  projectPath: string,
  patch: Partial<ProjectSecuritySettings>
): ProjectSecuritySettings {
  assertProjectOwner();
  const normalizedPath = normalizeProjectPath(projectPath);
  const current = readProjectSecuritySettings(normalizedPath);
  if (patch.executionMode !== undefined && !isExecutionMode(patch.executionMode)) throw new Error("执行模式无效");
  const next: ProjectSecuritySettings = { executionMode: patch.executionMode ?? current.executionMode };
  const project = controlPlane().projects.findByPath(normalizedPath);
  if (!project) {
    // Unregistered transient contexts must not create or rewrite host project registrations.
    transientProjectSecuritySettings.set(pathKey(normalizedPath), next);
    return next;
  }

  transientProjectSecuritySettings.delete(pathKey(normalizedPath));
  controlPlane().projects.update(project.id, next);
  return next;
}

export function findProject(projectId: string): (UiProject & ProjectSecuritySettings) | undefined {
  const project = controlPlane().projects.find(projectId); return project && visibleProject(project) ? project : undefined;
}

/** Only an omitted project ID selects a default; unknown IDs must fail. */
export function findProjectOrDefault(projectId?: string | null): UiProject | undefined {
  const project = projectId ? findProject(projectId) : listProjects()[0];
  if (!project && currentRequestIdentity()?.provider === 'oidc') throw new Error('系统不存在或无访问权');
  return project;
}

export function findProjectNameByPath(projectPath: string): string | undefined {
  return controlPlane().projects.findByPath(projectPath)?.name;
}

export function renameProject(projectId: string, name: string): { projects: UiProject[]; changed?: UiProject } {
  assertProjectOwner();
  const projectName = normalizeAssistantName(name);
  const repository = controlPlane().projects;
  const existing = projectName ? repository.find(projectId) : undefined;
  const changed = projectName && projectName !== existing?.name ? repository.update(projectId, { name: projectName }) : undefined;
  return { projects: listProjects(), changed };
}

export function deleteProject(projectId: string, mode: DeleteProjectMode): UiProject[] {
  assertProjectOwner();
  const projects = listProjects();
  const target = projects.find((project) => project.id === projectId);
  if (!target) throw new Error("项目不存在");
  if (target.managedStorage) throw new Error("在账号系统开通的托管项目不能从此处删除");

  new BotRepository(controlPlane().database).assertSourceRemovable(projectId);
  const canonicalPath = nativeCanonicalPath(target.path);
  if (mode === "deleteData") deleteProjectData(target.path);

  controlPlane().database.transaction(() => {
    controlPlane().projects.remove(projectId);
  });
  forgetWorkspaceProject(projectId, canonicalPath);
  forgetProjectSessions(target.path);
  return listProjects();
}

function normalizeAssistantName(name: string | undefined): string {
  return name?.replace(/\s+/g, " ").trim() ?? "";
}

export function listProjectFiles(projectId: string): UiProjectFile[] {
  const project = listProjects().find((item) => item.id === projectId);
  if (!project || !existsSync(project.path)) return [];
  // Root names used by the chat reference picker; file management belongs to Apps.
  return readdirSync(project.path, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith(".") && !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 300).map(entry => ({ name: entry.name, path: entry.name, type: entry.isDirectory() ? "folder" : "file", depth: 0, canDelete: false }));
}

function ensureUserdata(): void {
  mkdirSync(appHomeDir, { recursive: true });
  mkdirSync(defaultProjectDir, { recursive: true });
}

function withDefaultProjectSecuritySettings(project: UiProject): ProjectSecuritySettings {
  return { executionMode: isExecutionMode(project.executionMode) ? project.executionMode : defaultExecutionMode };
}

function normalizeProjectPath(projectPath: string): string {
  return resolve(normalizePathInput(projectPath));
}

export function deleteProjectData(projectPath: string): void {
  const resolvedPath = resolve(projectPath);
  assertDeletableProjectPath(resolvedPath);
  forgetProjectSessions(resolvedPath);
  closeAgentStateAt(join(resolvedPath, ".pi", "pinory"));
  if (existsSync(resolvedPath)) {
    rmSync(resolvedPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  if (existsSync(resolvedPath)) {
    throw new Error(`项目目录删除失败，目录仍然存在：${resolvedPath}`);
  }
  removeProjectModelSecrets(resolvedPath);
}

function assertDeletableProjectPath(projectPath: string): void {
  if (isFilesystemRoot(projectPath)) {
    throw new Error("不能删除磁盘根目录");
  }

  if (isSameOrParent(projectPath, projectRoot)) {
    throw new Error("不能删除 Pinory 安装目录或它的上级目录");
  }

  if (isPathInsideDirectory(projectRoot, projectPath) && !isPathInsideDirectory(appHomeDir, projectPath)) {
    throw new Error("不能删除 Pinory 程序目录内的非 userdata 路径");
  }

  if (isSameOrParent(projectPath, appHomeDir)) {
    throw new Error("不能删除 userdata 根目录或它的上级目录");
  }

  if (isPathInsideDirectory(join(appHomeDir, ".pi"), projectPath)) {
    throw new Error("不能删除 Pinory 全局配置目录");
  }
}

function isFilesystemRoot(filePath: string): boolean {
  const normalizedPath = pathKey(filePath);
  const root = pathKey(parse(filePath).root);
  return normalizedPath === root;
}

function isSameOrParent(candidatePath: string, targetPath: string): boolean {
  return isSameOrInsideDirectory(candidatePath, targetPath);
}

function createDefaultProject(): UiProject {
  return {
    id: randomUUID(),
    executionMode: "host-unrestricted",
    name: "默认项目",
    path: defaultProjectDir,
    summary: "默认工作目录"
  };
}
