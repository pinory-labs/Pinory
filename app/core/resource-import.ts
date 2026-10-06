import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { agentDir } from "./paths.ts";
import type { JsonValue } from "./types.ts";
import { readAppManifest } from "./apps/manifest.ts";

export type ResourceImportKind = "app" | "plugin" | "skill";
export type ResourceImportScope = "global" | "project";

export type ResourceImportPreview = {
  kind: ResourceImportKind;
  scope: ResourceImportScope;
  sourcePath: string;
  sourceType: "directory" | "file";
  name: string;
  id: string;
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

type ResourceImportOptions = {
  kind: ResourceImportKind;
  scope: ResourceImportScope;
  sourcePath: string;
  projectDir: string;
};

type ResourceImportApplyOptions = ResourceImportOptions & {
  overwrite: boolean;
  stopResources?: (preview: ResourceImportPreview) => void | Promise<void>;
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

export function previewResourceImport(options: ResourceImportOptions): ResourceImportPreview {
  const sourcePath = resolve(options.sourcePath.trim());
  if (!sourcePath) {
    throw new Error("先填写来源路径");
  }
  if (!existsSync(sourcePath)) {
    throw new Error(`来源路径不存在：${options.sourcePath}`);
  }
  const sourceStat = statSync(sourcePath);
  const targetRoot = targetRootFor(options.scope, options.projectDir);
  if (options.kind === "app") {
    if (!sourceStat.isDirectory()) throw new Error("应用来源必须是包含 app.json 的目录");
    const manifest = readAppManifest(sourcePath);
    if (options.scope === "project" && manifest.apps.some(app => app.instanceScope === "global")) throw new Error("项目安装的应用不能使用全局实例数据");
    const targetAppsRoot = join(targetRoot, "apps");
    const targetPath = assertTargetPath(join(targetAppsRoot, manifest.id), targetAppsRoot);
    return { kind: "app", scope: options.scope, sourcePath, sourceType: "directory", name: manifest.name, id: manifest.id,
      manifestFormat: "app", targetPath, detailPath: targetPath, targetLabel: targetLabel(options.scope, "apps", manifest.id),
      exists: existsSync(targetPath), openClawMigration: false, actions: ["复制整个应用目录", "按 app.json 注册应用及设置"], warnings: [], skills: manifest.skills };
  }
  return options.kind === "plugin"
    ? previewPluginImport(sourcePath, sourceStat.isDirectory(), options.scope, targetRoot)
    : previewSkillImport(sourcePath, sourceStat.isDirectory(), options.scope, targetRoot);
}

export async function applyResourceImport(options: ResourceImportApplyOptions): Promise<ResourceImportApplyResult> {
  const preview = previewResourceImport(options);
  if (preview.exists && !options.overwrite) {
    throw new Error("目标已存在，确认覆盖后再导入");
  }

  const { replacePathTransaction } = await import("./plugin-transaction.ts");
  const transaction = await replacePathTransaction({
    targetPath: preview.targetPath,
    overwrite: options.overwrite,
    stage(stagePath) {
      const sourceRoot = importSourceRoot(preview);
      if (preview.sourceType === "file" && preview.kind === "plugin") {
        cpSync(preview.sourcePath, stagePath, { force: true });
      } else {
        cpSync(sourceRoot, stagePath, { recursive: true, force: true });
      }
      if (preview.kind === "plugin" && preview.manifestFormat === "openclaw") {
        writeMigratedPluginManifest(stagePath, preview.sourcePath);
      }
    },
    validate(stagePath) {
      if (preview.kind === "app") readAppManifest(stagePath);
      if (preview.kind === "plugin" && preview.sourceType === "directory") readPluginManifestInfo(stagePath);
      if (preview.kind === "skill" && !existsSync(join(stagePath, "SKILL.md"))) throw new Error("Staged Skill is missing SKILL.md");
    },
    stopResources: options.stopResources ? () => options.stopResources?.(preview) : undefined,
    refresh: options.refresh ? () => options.refresh?.(preview) : undefined,
    restoreAfterRollback: options.restoreAfterRollback ? () => options.restoreAfterRollback?.(preview) : undefined
  });

  return {
    preview: { ...preview, exists: true },
    transaction
  };
}

function previewPluginImport(
  sourcePath: string,
  isDirectory: boolean,
  scope: ResourceImportScope,
  targetRoot: string
): ResourceImportPreview {
  const extensionRoot = join(targetRoot, "extensions");
  const actions: string[] = [];
  const warnings: string[] = [];

  if (!isDirectory) {
    const extension = extname(sourcePath).toLowerCase();
    if (!scriptPluginExtensions.has(extension)) {
      throw new Error("单文件插件只支持 .js 或 .ts");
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
  const id = sanitizePathSegment(manifest.id);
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
    throw new Error("Skill 来源必须是 SKILL.md 文件或包含 SKILL.md 的目录");
  }

  const skillName = sanitizePathSegment(readSkillName(skillFile) || basename(skillRoot));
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

function targetLabel(scope: ResourceImportScope, folder: "apps" | "extensions" | "skills", name: string): string {
  return scope === "global"
    ? `~/.pi/${folder}/${name}`
    : `.pi/${folder}/${name}`;
}

function readPluginManifestInfo(pluginDir: string): ManifestInfo {
  for (const fileName of manifestFileNames) {
    const manifestPath = join(pluginDir, fileName);
    if (!existsSync(manifestPath)) continue;
    const raw = readJsonObject(manifestPath);
    if (raw.apps !== undefined) throw new Error("应用应使用 app.json 并导入 apps 目录");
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
  throw new Error("插件目录必须包含 plugin.json 或 openclaw.plugin.json");
}

function writeMigratedPluginManifest(targetPath: string, sourcePath: string): void {
  const sourceManifest = readPluginManifestInfo(sourcePath);
  const raw = sourceManifest.raw;
  const migrated: Record<string, JsonValue> = {
    id: sourceManifest.id,
    name: sourceManifest.name,
    skills: sourceManifest.skills,
    runtimeEntries: sourceManifest.runtimeEntries
  };
  const description = readNonEmptyString(raw.description);
  const version = readNonEmptyString(raw.version);
  const lifecycle = toJsonValue(raw.lifecycle);
  const projectServices = toJsonValue(raw.projectServices);
  const serverApis = toJsonValue(raw.serverApis);
  const configPanel = toJsonValue(raw.configPanel);
  const uiPanels = toJsonValue(raw.uiPanels);
  const configSchema = toJsonValue(raw.configSchema);
  const uiHints = toJsonValue(raw.uiHints);
  const mcp = toJsonValue(raw.mcp);
  const channels = toJsonValue(raw.channels);
  const capabilities = migrateOpenClawCapabilities(raw);
  if (description) migrated.description = description;
  if (version) migrated.version = version;
  if (lifecycle !== undefined) migrated.lifecycle = lifecycle;
  if (projectServices !== undefined) migrated.projectServices = projectServices;
  if (serverApis !== undefined) migrated.serverApis = serverApis;
  if (configPanel !== undefined) migrated.configPanel = configPanel;
  if (uiPanels !== undefined) migrated.uiPanels = uiPanels;
  if (mcp !== undefined) migrated.mcp = mcp;
  if (channels !== undefined) migrated.channels = channels;
  if (capabilities !== undefined) migrated.capabilities = capabilities;
  if (configSchema !== undefined) migrated.configSchema = configSchema;
  if (uiHints !== undefined) migrated.uiHints = uiHints;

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

function migrateOpenClawCapabilities(raw: Record<string, unknown>): JsonValue | undefined {
  const contracts = isRecord(raw.contracts) ? toJsonValue(raw.contracts) : undefined;
  if (!isRecord(contracts)) return undefined;
  return { contracts };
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
    throw new Error("目标路径越界");
  }
  return resolvedTarget;
}

function sanitizePathSegment(value: string): string {
  const sanitized = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").trim();
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error("无法从来源识别有效名称");
  }
  return sanitized;
}

function readJsonObject(filePath: string): Record<string, unknown> {
  const parsed = JSON.parse(stripBom(readFileSync(filePath, "utf8"))) as unknown;
  if (isRecord(parsed)) return parsed;
  throw new Error(`${filePath} 必须是 JSON 对象`);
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

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => toJsonValue(item))
      .filter((item): item is JsonValue => item !== undefined);
  }
  if (!isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = toJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
