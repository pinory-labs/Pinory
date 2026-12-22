import { importedPluginManifest } from "./import-plugin-manifest.ts";
import { displayIndexFile, prepareDisplayCatalog } from "./extension-display-catalog.ts";
import { chmodSync, cpSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { agentDir } from "./paths.ts";
import { readAppManifest } from "./apps/manifest.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { installedVersionError, installedRequirements, requireExecutionRequirements } from "./platform/execution.ts";
import { UnsupportedAppRuntime } from "../../resources/extension-runtime/app-runtime-contract.ts";
import { assertManifestToolInputs, ToolInputError } from "../../resources/extension-runtime/tool-input-contract.ts";
import { extensionDataScopeError } from "./extension-installations.ts";
import { isValidExtensionIdentity } from "../../resources/extension-runtime/extension-data.ts";
import { pathInside } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";
import { packageInstallDirectory } from "../../resources/extension-runtime/dependency-layout.mjs";
import { assertResourceScopeAllowed } from "./resource-scope.ts";
import { resourceOriginKey } from "./resource-origin.ts";
import { declaredIdentity, importIdentity, originFile, readResourceOrigin, type ManagedResourceOrigin } from "./installation-identity.ts";
export { readResourceOrigin, type ManagedResourceOrigin } from "./installation-identity.ts";
export type ResourceImportKind = "app" | "plugin" | "skill";
export type ResourceImportScope = "global" | "project";

export type ResourceImportPreview = {
  kind: ResourceImportKind;
  scope: ResourceImportScope;
  sourcePath: string;
  sourceType: "directory" | "file";
  name: string;
  id: string;
  declaredId?: string;
  manifestFormat: "app" | "plugin" | "openclaw" | "none";
  targetPath: string;
  detailPath: string;
  targetLabel: string;
  exists: boolean;
  openClawMigration: boolean;
  actions: string[];
  warnings: string[];
  skills: string[];
};

export type ResourceImportApplyResult = {
  preview: ResourceImportPreview;
  transaction: import("./plugin-transaction.ts").PluginTransactionResult;
};

export type ResourceImportOptions = {
  offline?: boolean;
  kind: ResourceImportKind;
  scope: ResourceImportScope;
  sourcePath: string;
  projectDir: string;
  managedOrigin?: ManagedResourceOrigin;
};

export type ResourceImportApplyOptions = ResourceImportOptions & {
  overwrite: boolean;
  expectedTargetPath?: string;
  validateSource?: () => void | Promise<void>;
  validateSourceFile?: (path: string) => void;
  beforeStop?: (preview: ResourceImportPreview) => void | Promise<void>;
  stopResources?: (preview: ResourceImportPreview) => void | Promise<void>;
  stopBeforeRollback?: (preview: ResourceImportPreview) => void | Promise<void>;
  refresh?: (preview: ResourceImportPreview) => void | Promise<void>;
  restoreAfterRollback?: (preview: ResourceImportPreview) => void | Promise<void>;
};

type ManifestInfo = {
  id: string;
  name: string;
  format: "plugin" | "openclaw";
  manifestPath: string;
  raw: Record<string, unknown>;
  skills: string[];
  runtimeEntries: string[];
};

const manifestFileNames = ["plugin.json", "openclaw.plugin.json"] as const;
const scriptPluginExtensions = new Set([".js", ".ts"]);

export class ResourceImportValidationError extends Error {}

function checkImportTools(raw: Record<string, unknown>) {
  try { assertManifestToolInputs(raw); }
  catch (error) {
    if (error instanceof ToolInputError) throw new ResourceImportValidationError(error.message, { cause: error });
    throw error;
  }
}

export function previewResourceImport(options: ResourceImportOptions): ResourceImportPreview {
  assertResourceScopeAllowed(options.projectDir, options.scope, "资源导入");
  const source = options.sourcePath.trim();
  if (!source) {
    throw new ResourceImportValidationError("先填写来源路径");
  }
  const sourcePath = resolve(source);
  if (!existsSync(sourcePath)) {
    throw new ResourceImportValidationError("来源路径不存在");
  }
  const sourceStat = statSync(sourcePath);
  const targetRoot = targetRootFor(options.scope, options.projectDir);
  if (sourceStat.isDirectory() || options.kind === "skill") {
    const packageRoot = sourceStat.isDirectory() ? sourcePath : dirname(sourcePath);
    const reason = installedVersionError(installedRequirements(packageRoot));
    if (reason) throw new ResourceImportValidationError(reason);
  }
  if (options.kind === "app") {
    if (!sourceStat.isDirectory()) throw new ResourceImportValidationError("应用来源必须是包含 app.json 的目录");
    let manifest: ReturnType<typeof readAppManifest>;
    try { manifest = readAppManifest(sourcePath, { preflight: true }); }
    catch (error) { throw new ResourceImportValidationError(error instanceof UnsupportedAppRuntime || error instanceof ToolInputError ? error.message : "无法读取应用清单，请检查 app.json 和清单中声明的路径。", { cause: error }); }
    const dataError = extensionDataScopeError(manifest.dataScopes, options.scope);
    if (dataError) throw new ResourceImportValidationError(dataError);
    if (options.scope === "project" && manifest.apps.some(app => app.instanceScope === "global")) throw new ResourceImportValidationError("项目安装的应用不能使用全局实例数据");
    const targetAppsRoot = join(targetRoot, "apps");
    const declaredId = declaredIdentity(sourcePath, "app", manifest.id);
    const id = importIdentity("app", declaredId, options.managedOrigin);
    const targetPath = assertTargetPath(join(targetAppsRoot, id), targetAppsRoot);
    return { kind: "app", scope: options.scope, sourcePath, sourceType: "directory", name: manifest.name, id, declaredId,
      manifestFormat: "app", targetPath, detailPath: targetPath, targetLabel: targetLabel(options.scope, "apps", id),
      exists: existsSync(targetPath), openClawMigration: false, actions: ["复制整个应用目录", "按 app.json 注册应用及设置"], warnings: [], skills: manifest.skills };
  }
  return options.kind === "plugin"
    ? previewPluginImport(sourcePath, sourceStat.isDirectory(), options.scope, targetRoot, options.managedOrigin)
    : previewSkillImport(sourcePath, sourceStat.isDirectory(), options.scope, targetRoot);
}

export async function applyResourceImport(options: ResourceImportApplyOptions): Promise<ResourceImportApplyResult> {
  await options.validateSource?.();
  const preview = previewResourceImport(options);
  if (options.expectedTargetPath && pathKey(preview.targetPath) !== pathKey(options.expectedTargetPath)) throw new Error("安装包身份已改变，请重新预览后安装");
  const sourceRoot = importSourceRoot(preview);
  const validateTarget = () => {
    assertImportTarget(preview.targetPath, targetRootFor(options.scope, options.projectDir));
    if (pathInside(sourceRoot, preview.targetPath) || pathInside(preview.targetPath, sourceRoot)) throw new Error("来源和安装目标不能相同或互相包含，请先复制到独立工作目录");
    if (existsSync(preview.targetPath)) {
      const installed = readResourceOrigin(preview.targetPath);
      const incoming = options.managedOrigin;
      if (resourceOriginKey(installed) !== resourceOriginKey(incoming)) {
        throw new Error("此扩展 ID 已被其他来源使用。请在「扩展」查看原安装并保留所需数据，再决定是否卸载。");
      }
    }
  };
  validateTarget();
  if (preview.exists && !options.overwrite) {
    throw new Error("目标已存在，确认覆盖后再导入");
  }

  const { replacePathTransaction } = await import("./plugin-transaction.ts");
  const transaction = await replacePathTransaction({
    targetPath: preview.targetPath,
    overwrite: options.overwrite,
    validateTarget,
    async stage(stagePath) {
      await options.validateSource?.();
      const sourceRoot = importSourceRoot(preview);
      const filter = (path: string) => {
        if (basename(path) === originFile || path === join(sourceRoot, displayIndexFile)
          || [packageInstallDirectory, "node_modules", ".venv", "venv", "__pycache__", ".cache"].includes(basename(path).toLowerCase()) && path !== sourceRoot) return false;
        if (lstatSync(path).isSymbolicLink()) throw new Error(`安装包不能包含符号链接：${path}`);
        options.validateSourceFile?.(path);
        return true;
      };
      if (preview.sourceType === "file" && preview.kind === "plugin") {
        cpSync(preview.sourcePath, stagePath, { force: true, filter });
      } else {
        cpSync(sourceRoot, stagePath, { recursive: true, force: true, filter });
      }
      if (options.managedOrigin) {
        writeFileSync(join(stagePath, originFile), JSON.stringify(options.managedOrigin), { flag: "wx", mode: 0o444 });
      }
      if (preview.kind === "plugin" && preview.manifestFormat === "openclaw") {
        writeMigratedPluginManifest(stagePath, preview.sourcePath);
      }
      if (preview.kind === "app" || preview.kind === "plugin" && preview.sourceType === "directory") {
        const staged = readJsonObject(join(stagePath, `${preview.kind}.json`));
        checkImportTools(staged);
        if (preview.manifestFormat !== "openclaw") prepareDisplayCatalog(stagePath, staged);
      }
      // Installed package code is mounted read-only into isolated Workers. A
      // user-provided package can arrive with a private 0700 umask (common on
      // NAS), which the capability-dropped Worker cannot traverse even when
      // it runs as root. Keep writes owned by the installing user, but make
      // package directories traversable and code readable by the Worker.
      if (preview.kind === "app" || preview.kind === "plugin") normalizeInstalledPackagePermissions(stagePath);
    },
    async validate(stagePath) {
      if (preview.kind === "app" || preview.kind === "plugin") {
        const manifest = preview.kind === "app" ? readAppManifest(stagePath) : readPluginManifest(stagePath);
        if (manifest.executionRequirements) await requireExecutionRequirements(manifest.executionRequirements, options.projectDir);
        const declaredId = preview.kind === "app" ? manifest.id : preview.sourceType === "directory" ? readPluginManifestInfo(stagePath).raw.id : undefined;
        if (typeof declaredId === "string" && declaredId !== (preview.declaredId ?? preview.id)) throw new Error("安装包身份在准备期间发生变化，请重新预览");
        const dataError = extensionDataScopeError(manifest.dataScopes, preview.scope);
        if (dataError) throw new Error(dataError);
      }
      if (preview.kind === "skill" && !existsSync(join(stagePath, "SKILL.md"))) throw new Error("Staged Skill is missing SKILL.md");
      if (preview.kind === "skill") {
        const requirements = installedRequirements(stagePath);
        if (requirements) await requireExecutionRequirements(requirements, options.projectDir);
        const name = readSkillName(join(stagePath, "SKILL.md"));
        if (name && sanitizePathSegment(name) !== preview.id) throw new Error("Skill 名称在准备期间发生变化，请重新预览");
      }
    },
    beforeStop: options.beforeStop ? () => options.beforeStop?.(preview) : undefined,
    stopResources: options.stopResources ? () => options.stopResources?.(preview) : undefined,
    refresh: options.refresh ? () => options.refresh?.(preview) : undefined,
    stopBeforeRollback: options.stopBeforeRollback ? () => options.stopBeforeRollback?.(preview) : options.stopResources ? () => options.stopResources?.(preview) : undefined,
    restoreAfterRollback: options.restoreAfterRollback ? () => options.restoreAfterRollback?.(preview) : undefined
  });

  return {
    preview: { ...preview, exists: true },
    transaction
  };
}

function normalizeInstalledPackagePermissions(root: string): void {
  const visit = (path: string): void => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`安装包不能包含符号链接：${path}`);
    if (stat.isDirectory()) {
      chmodSync(path, 0o755);
      for (const name of readdirSync(path)) visit(join(path, name));
      return;
    }
    if (stat.isFile()) chmodSync(path, (stat.mode & 0o111) !== 0 ? 0o755 : 0o644);
  };
  visit(root);
}

function assertImportTarget(target: string, owner: string): void {
  const parts = relative(resolve(owner), resolve(target)).split(/[\\/]/);
  if (!parts.length || parts.some(part => !part || part === ".." || part.startsWith("."))) throw new Error("安装目标无效");
  let current = resolve(owner);
  // The project .pi itself must not redirect an installation into another owner.
  if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error("安装目录不能是符号链接");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    if (!existsSync(current)) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || i < parts.length - 1 && !stat.isDirectory()) throw new Error("安装目标不能经过链接或普通文件");
  }
}

function previewPluginImport(
  sourcePath: string,
  isDirectory: boolean,
  scope: ResourceImportScope,
  targetRoot: string,
  origin?: ManagedResourceOrigin
): ResourceImportPreview {
  const extensionRoot = join(targetRoot, "extensions");
  const actions: string[] = [];
  const warnings: string[] = [];

  if (!isDirectory) {
    const extension = extname(sourcePath).toLowerCase();
    if (!scriptPluginExtensions.has(extension)) {
      throw new ResourceImportValidationError("单文件插件只支持 .js 或 .ts");
    }
    const id = sanitizePathSegment(basename(sourcePath, extension));
    const targetPath = assertTargetPath(join(extensionRoot, `${id}${extension}`), extensionRoot);
    return {
      kind: "plugin",
      scope,
      sourcePath,
      sourceType: "file",
      name: id,
      id,
      manifestFormat: "none",
      targetPath,
      detailPath: targetPath,
      targetLabel: targetLabel(scope, "extensions", `${id}${extension}`),
      exists: existsSync(targetPath),
      openClawMigration: false,
      actions: ["复制单文件插件"],
      warnings: ["单文件插件没有 manifest，无法生成配置表单或附带 Skill"],
      skills: []
    };
  }

  const manifest = readPluginManifestInfo(sourcePath);
  checkImportTools(manifest.raw);
  const declaredId = sanitizePathSegment(manifest.id);
  const id = importIdentity("plugin", declaredId, origin);
  const targetPath = assertTargetPath(join(extensionRoot, id), extensionRoot);
  actions.push("复制整个插件目录");
  if (manifest.format === "openclaw") {
    actions.push("转换 openclaw.plugin.json 为 plugin.json");
    warnings.push("OpenClaw 插件会迁移 manifest、MCP、channels 和 UI runtime 入口；hook、provider 与 channel runtime 不会因打开右栏而自动启动");
  }
  if (manifest.skills.length > 0) {
    actions.push("保留 manifest skills 声明的插件附带 Skill");
  }

  return {
    kind: "plugin",
    scope,
    sourcePath,
    sourceType: "directory",
    name: manifest.name,
    id,
    declaredId,
    manifestFormat: manifest.format,
    targetPath,
    detailPath: targetPath,
    targetLabel: targetLabel(scope, "extensions", id),
    exists: existsSync(targetPath),
    openClawMigration: manifest.format === "openclaw",
    actions,
    warnings,
    skills: manifest.skills
  };
}

function previewSkillImport(
  sourcePath: string,
  isDirectory: boolean,
  scope: ResourceImportScope,
  targetRoot: string
): ResourceImportPreview {
  const skillRoot = isDirectory ? sourcePath : dirname(sourcePath);
  const skillFile = isDirectory ? join(sourcePath, "SKILL.md") : sourcePath;
  if (basename(skillFile).toLowerCase() !== "skill.md" || !existsSync(skillFile)) {
    throw new ResourceImportValidationError("Skill 来源必须是 SKILL.md 文件或包含 SKILL.md 的目录");
  }

  const skillName = sanitizePathSegment(readSkillName(skillFile) || basename(skillRoot));
  if (!isValidExtensionIdentity(skillName, "skill")) throw new ResourceImportValidationError("Skill 名称包含不支持的字符");
  const targetSkillsRoot = join(targetRoot, "skills");
  const targetPath = assertTargetPath(join(targetSkillsRoot, skillName), targetSkillsRoot);
  const warnings = isLikelyOpenClawWorkspaceSkill(skillRoot)
    ? ["OpenClaw workspace/skills 只作为导入来源，导入后不会运行时扫描原路径"]
    : [];

  return {
    kind: "skill",
    scope,
    sourcePath,
    sourceType: isDirectory ? "directory" : "file",
    name: skillName,
    id: skillName,
    manifestFormat: "none",
    targetPath,
    detailPath: join(targetPath, "SKILL.md"),
    targetLabel: targetLabel(scope, "skills", skillName),
    exists: existsSync(targetPath),
    openClawMigration: warnings.length > 0,
    actions: ["复制整个 Skill 目录"],
    warnings,
    skills: []
  };
}

function targetRootFor(scope: ResourceImportScope, projectDir: string): string {
  return scope === "global" ? agentDir : join(projectDir, ".pi");
}

function targetLabel(scope: ResourceImportScope, folder: "apps" | "extensions" | "skills" | "themes", name: string): string {
  return scope === "global"
    ? `~/.pi/${folder}/${name}`
    : `.pi/${folder}/${name}`;
}

function readPluginManifestInfo(pluginDir: string): ManifestInfo {
  for (const fileName of manifestFileNames) {
    const manifestPath = join(pluginDir, fileName);
    if (!existsSync(manifestPath)) continue;
    const raw = readJsonObject(manifestPath);
    if (raw.apps !== undefined) throw new ResourceImportValidationError("应用应使用 app.json 并导入 apps 目录");
    const fallbackId = basename(pluginDir);
    const id = readNonEmptyString(raw.id) ?? fallbackId;
    return {
      id,
      name: readNonEmptyString(raw.name) ?? id,
      format: fileName === "openclaw.plugin.json" ? "openclaw" : "plugin",
      manifestPath,
      raw,
      skills: readStringArray(raw.skills),
      runtimeEntries: readPluginRuntimeEntries(pluginDir, fileName, raw)
    };
  }
  throw new ResourceImportValidationError("插件目录必须包含 plugin.json 或 openclaw.plugin.json");
}

function writeMigratedPluginManifest(targetPath: string, sourcePath: string): void {
  const sourceManifest = readPluginManifestInfo(sourcePath);
  const migrated = importedPluginManifest(sourceManifest.raw, sourceManifest.id, sourceManifest.runtimeEntries);

  writeFileSync(join(targetPath, "plugin.json"), `${JSON.stringify(migrated, null, 2)}\n`, "utf8");
  rmSync(join(targetPath, "openclaw.plugin.json"), { force: true });
}

function readPluginRuntimeEntries(pluginDir: string, manifestFileName: string, raw: Record<string, unknown>): string[] {
  const declaredEntries = readStringArray(raw.runtimeEntries);
  if (declaredEntries.length > 0 || manifestFileName !== "openclaw.plugin.json") return declaredEntries;
  const packagePath = join(pluginDir, "package.json");
  if (!existsSync(packagePath)) return [];
  const packageJson = readJsonObject(packagePath);
  const openClaw = isRecord(packageJson.openclaw) ? packageJson.openclaw : undefined;
  return readStringArray(openClaw?.extensions);
}

function importSourceRoot(preview: ResourceImportPreview): string {
  if (preview.kind === "skill") {
    return preview.sourceType === "directory" ? preview.sourcePath : dirname(preview.sourcePath);
  }
  return preview.sourcePath;
}

function readSkillName(skillFile: string): string | undefined {
  const content = stripBom(readFileSync(skillFile, "utf8"));
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return undefined;
  for (const line of match[1].split(/\r?\n/)) {
    const nameMatch = /^name\s*:\s*(.+)\s*$/.exec(line);
    if (!nameMatch) continue;
    return nameMatch[1].trim().replace(/^["']|["']$/g, "");
  }
  return undefined;
}

function isLikelyOpenClawWorkspaceSkill(skillRoot: string): boolean {
  const parts = resolve(skillRoot).split(/[\\/]+/).map((part) => part.toLowerCase());
  return parts.includes("workspace") && parts.includes("skills");
}

function assertTargetPath(targetPath: string, targetRoot: string): string {
  const resolvedTarget = resolve(targetPath);
  const resolvedRoot = resolve(targetRoot);
  const relativePath = relative(resolvedRoot, resolvedTarget);
  if (relativePath === "" || relativePath.startsWith("..") || relativePath.includes(":")) {
    throw new ResourceImportValidationError("目标路径越界");
  }
  return resolvedTarget;
}

function sanitizePathSegment(value: string): string {
  const sanitized = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").trim();
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new ResourceImportValidationError("无法从来源识别有效名称");
  }
  return sanitized;
}

function readJsonObject(filePath: string): Record<string, unknown> {
  const content = stripBom(readFileSync(filePath, "utf8"));
  let parsed: unknown;
  try { parsed = JSON.parse(content); }
  catch (error) { throw new ResourceImportValidationError(`${basename(filePath)} 不是有效 JSON`, { cause: error }); }
  if (isRecord(parsed)) return parsed;
  throw new ResourceImportValidationError(`${basename(filePath)} 必须是 JSON 对象`);
}

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
