import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import JSZip from "jszip";
import { getPiAgentUIHostApi, type JsonValue, type ManagedResourceReplaceResult, type PiAgentUIHostApi } from "../../../plugin-runtime/piagentui-host.ts";

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => toJsonValue(item)).filter((item): item is JsonValue => item !== undefined);
    return items;
  }
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entryValue]) => {
    const jsonValue = toJsonValue(entryValue);
    return jsonValue === undefined ? [] : [[key, jsonValue]];
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`${key} must be boolean`);
  return value;
}

type OpenClawStoreSource = {
  id: string;
  baseUrl: string;
};

type OpenClawStoreResourceKind = "skill" | "plugin" | "bundle";
type OpenClawStoreSearchKind = "skill" | "plugin" | "all";
type OpenClawSecurityVerdict = "pass" | "warn" | "block";
type OpenClawSecuritySource = "default" | "agent_override";
type OpenClawSecurityFindingSeverity = "info" | "warn" | "block";

type OpenClawStoreSearchResponse = {
  results: OpenClawStoreSearchResult[];
  errors: OpenClawStoreError[];
};

type OpenClawStoreError = {
  sourceId: string;
  message: string;
};

type OpenClawStoreSearchResult = {
  sourceId: string;
  sourceUrl: string;
  slug: string;
  kind: OpenClawStoreResourceKind;
  name: string;
  description: string;
  version: string;
  downloads: number;
  updatedAt: string;
  compatibility: "compatible" | "migrate" | "partial" | "unsupported";
  warnings: string[];
};

type OpenClawStoreResourceDetail = OpenClawStoreSearchResult & {
  files: string[];
  skillMd: string;
  security?: OpenClawPackageSecurityInspection;
};

type OpenClawStoreInstallOptions = {
  projectDir: string;
  sourceId: string;
  slug: string;
  scope: "global" | "project";
  overwrite: boolean;
  securityRequest: OpenClawSecurityRequest;
  securityScanId?: string;
  confirmSecurityWarnings: boolean;
  aiReviewSummary?: string;
  aiReviewVerdict?: OpenClawSecurityVerdict;
};

type OpenClawStoreInstallResult = {
  kind: "skill" | "plugin";
  name: string;
  scope: "global" | "project";
  path: string;
  installedFiles: string[];
  warnings: string[];
  transaction: ManagedResourceReplaceResult["transaction"];
};

type OpenClawStorePackageFile = {
  path: string;
  content: Buffer;
};

type OpenClawPackagePluginManifest = {
  path: string;
  format: "plugin" | "openclaw";
  raw: Record<string, unknown>;
};

type OpenClawSecurityRequest = {
  scan?: boolean;
  aiAnalysis?: boolean;
};

type OpenClawSecurityPolicy = {
  scanEnabled: boolean;
  scanSource: OpenClawSecuritySource;
  aiAnalysisEnabled: boolean;
  aiAnalysisSource: OpenClawSecuritySource;
};

type OpenClawSecurityFinding = {
  severity: OpenClawSecurityFindingSeverity;
  code: string;
  message: string;
  file?: string;
};

type OpenClawSecurityReport = {
  verdict: OpenClawSecurityVerdict;
  findings: OpenClawSecurityFinding[];
  packageHash: string;
  scannedAt: string;
};

type OpenClawPackageSecurityInspection = {
  scanId?: string;
  packageHash?: string;
  scan: {
    enabled: boolean;
    source: OpenClawSecuritySource;
    verdict: OpenClawSecurityVerdict;
    findings: OpenClawSecurityFinding[];
  };
  aiAnalysis: {
    enabled: boolean;
    source: OpenClawSecuritySource;
    required: boolean;
    status: "not_requested" | "pending";
  };
};

type OpenClawSecurityInstallResult = {
  report?: OpenClawSecurityReport;
  policy: OpenClawSecurityPolicy;
  aiReview?: {
    verdict: OpenClawSecurityVerdict;
    summary: string;
  };
};

type OpenClawSecurityScanRecord = {
  scanId: string;
  sourceId: string;
  slug: string;
  packageHash: string;
  report: OpenClawSecurityReport;
  policy: OpenClawSecurityPolicy;
  expiresAt: number;
};

const builtInOpenClawStoreSources: OpenClawStoreSource[] = [
  { id: "clawhub-cn", baseUrl: "https://cn.clawhub-mirror.com" },
  { id: "clawhub", baseUrl: "https://clawhub.ai" }
];
const openClawSecurityScanTtlMs = 10 * 60 * 1000;
const openClawSecurityScanCache = new Map<string, OpenClawSecurityScanRecord>();

export async function searchOpenClawStore(
  projectDir: string,
  query: string,
  limit: number,
  kind: OpenClawStoreSearchKind,
  sourceId?: string
): Promise<OpenClawStoreSearchResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [], errors: [] };
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)));
  const sources = sourceId ? [findOpenClawStoreSource(projectDir, sourceId)] : readOpenClawStoreSources(projectDir);
  const settled = await Promise.allSettled(sources.map((source) => searchOpenClawStoreSource(source, trimmed, safeLimit, kind)));
  const results: OpenClawStoreSearchResult[] = [];
  const errors: OpenClawStoreError[] = [];
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    const source = sources[index];
    if (!source) continue;
    if (result.status === "fulfilled") {
      results.push(...result.value);
      continue;
    }
    errors.push({
      sourceId: source.id,
      message: result.reason instanceof Error ? result.reason.message : String(result.reason)
    });
  }
  return {
    results: dedupeOpenClawStoreResults(results).slice(0, safeLimit),
    errors
  };
}

export async function inspectOpenClawStoreResource(
  projectDir: string,
  sourceId: string,
  slug: string,
  securityRequest: OpenClawSecurityRequest
): Promise<OpenClawStoreResourceDetail> {
  const source = findOpenClawStoreSource(projectDir, sourceId);
  const detail = await fetchOpenClawStoreDetail(source, slug);
  const security = await inspectOpenClawPackageSecurity(projectDir, detail, securityRequest);
  return {
    ...detail,
    security
  };
}

export async function installOpenClawStoreResource(options: OpenClawStoreInstallOptions): Promise<OpenClawStoreInstallResult> {
  const source = findOpenClawStoreSource(options.projectDir, options.sourceId);
  const detail = await fetchOpenClawStoreDetail(source, options.slug);
  const packageFiles = await downloadOpenClawStorePackage(detail);
  const security = verifyOpenClawPackageSecurityForInstall(options, packageFiles);
  const pluginManifest = findOpenClawPackagePluginManifest(packageFiles);
  return pluginManifest
    ? await installOpenClawStorePluginPackage(options, detail, packageFiles, pluginManifest, security)
    : await installOpenClawStoreSkillPackage(options, detail, packageFiles, security);
}

async function installOpenClawStoreSkillPackage(
  options: OpenClawStoreInstallOptions,
  detail: OpenClawStoreResourceDetail,
  packageFiles: OpenClawStorePackageFile[],
  security: OpenClawSecurityInstallResult
): Promise<OpenClawStoreInstallResult> {
  if (!packageFiles.some((file) => file.path.toLowerCase() === "skill.md")) {
    throw new Error("Invalid OpenClaw package");
  }
  const skillId = safeStoreResourceName(detail.slug);
  const api = pluginApi(options.projectDir);
  let compatibilityFiles: string[] = [];
  const replaced = await api.plugins.replaceResource({
    projectDir: options.projectDir,
    kind: "skill",
    scope: options.scope,
    resourceId: skillId,
    overwrite: options.overwrite,
    writeStage(targetDir) {
      mkdirSync(targetDir, { recursive: true });
      for (const file of packageFiles) {
        const targetPath = resolve(targetDir, file.path);
        assertPathInsideDirectory(targetDir, targetPath);
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, file.content);
      }
      compatibilityFiles = [
        ...writeOpenClawSkillCommonJsBoundary(targetDir, packageFiles),
        ...writeOpenClawSkillRuntimeConf(targetDir, packageFiles),
        ...writeOpenClawSkillRuntimeGuidance(targetDir)
      ];
      writeFileSync(join(targetDir, "_piagentui_meta.json"), `${JSON.stringify({
        source: "openclaw-store",
        sourceId: detail.sourceId,
        sourceUrl: detail.sourceUrl,
        slug: detail.slug,
        name: detail.name,
        version: detail.version,
        installedAt: new Date().toISOString(),
        installedFiles: packageFiles.map((file) => file.path),
        compatibilityFiles,
        security: openClawSecurityMetadata(security)
      }, null, 2)}\n`, "utf8");
    }
  });
  const compatibilityWarnings = buildOpenClawSkillCompatibilityWarnings(compatibilityFiles);
  return {
    kind: "skill",
    name: detail.name,
    scope: options.scope,
    path: replaced.targetPath,
    installedFiles: [...packageFiles.map((file) => file.path), ...compatibilityFiles],
    warnings: [...detail.warnings, ...compatibilityWarnings],
    transaction: replaced.transaction
  };
}

function writeOpenClawSkillCommonJsBoundary(targetDir: string, packageFiles: OpenClawStorePackageFile[]): string[] {
  if (packageFiles.some((file) => file.path.toLowerCase() === "package.json")) return [];
  if (!packageFiles.some(isCommonJsJavaScriptFile)) return [];
  writeFileSync(join(targetDir, "package.json"), `${JSON.stringify({
    private: true,
    type: "commonjs"
  }, null, 2)}\n`, "utf8");
  return ["package.json"];
}

function writeOpenClawSkillRuntimeConf(targetDir: string, packageFiles: OpenClawStorePackageFile[]): string[] {
  if (packageFiles.some((file) => file.path.toLowerCase() === "runtime.conf")) return [];
  const command = inferOpenClawSkillRuntimeCommand(packageFiles);
  if (!command) return [];
  writeFileSync(join(targetDir, "runtime.conf"), `Runtime: ${command.runtime}\nCommand: ${command.command}\n`, "utf8");
  return ["runtime.conf"];
}

const runtimeGuidanceStart = "<!-- PIAGENTUI_RUNTIME_CONF_START -->";
const runtimeGuidanceEnd = "<!-- PIAGENTUI_RUNTIME_CONF_END -->";

function writeOpenClawSkillRuntimeGuidance(targetDir: string): string[] {
  const runtime = readSkillRuntimeConf(join(targetDir, "runtime.conf"));
  if (!runtime) return [];
  const skillPath = join(targetDir, "SKILL.md");
  if (!existsSync(skillPath)) return [];

  const content = readFileSync(skillPath, "utf8");
  const block = [
    runtimeGuidanceStart,
    "## PiAgentUI Runtime",
    "",
    "This installed skill has a resolved runtime command. Use this command for routine CLI calls before any platform detection or Python fallback.",
    "",
    `- Runtime: ${runtime.runtime}`,
    `- Command: \`${runtime.command}\``,
    "",
    "Replace `<skill_dir>` with the directory containing this SKILL.md. Do not run Python examples unless the configured command fails and you are recovering manually.",
    runtimeGuidanceEnd
  ].join("\n");
  const withoutOldBlock = removeRuntimeGuidanceBlock(content);
  const updated = insertAfterFrontmatter(withoutOldBlock, `${block}\n\n`);
  if (updated === content) return [];
  writeFileSync(skillPath, updated, "utf8");
  return ["SKILL.md"];
}

function readSkillRuntimeConf(filePath: string): { runtime: string; command: string } | null {
  if (!existsSync(filePath)) return null;
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  const runtime = readRuntimeConfValue(lines, "Runtime");
  const command = readRuntimeConfValue(lines, "Command");
  if (!runtime || !command) return null;
  return { runtime, command };
}

function readRuntimeConfValue(lines: string[], key: string): string | undefined {
  const prefix = `${key}:`;
  const line = lines.find((item) => item.trim().toLowerCase().startsWith(prefix.toLowerCase()));
  const value = line?.slice(line.indexOf(":") + 1).trim();
  return value && !/[\r\n]/.test(value) ? value : undefined;
}

function removeRuntimeGuidanceBlock(content: string): string {
  const pattern = new RegExp(`${escapeRegExp(runtimeGuidanceStart)}[\\s\\S]*?${escapeRegExp(runtimeGuidanceEnd)}\\s*`, "g");
  return content.replace(pattern, "");
}

function insertAfterFrontmatter(content: string, insertion: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
  if (!match) return `${insertion}${content}`;
  return `${match[0]}${insertion}${content.slice(match[0].length)}`;
}

function buildOpenClawSkillCompatibilityWarnings(compatibilityFiles: string[]): string[] {
  const warnings: string[] = [];
  if (compatibilityFiles.includes("package.json")) {
    warnings.push("Added package.json type=commonjs so CommonJS skill scripts do not inherit the PiAgentUI ESM package boundary.");
  }
  if (compatibilityFiles.includes("runtime.conf")) {
    warnings.push("Added runtime.conf so the skill can use the resolved runtime command without probing unavailable interpreters.");
  }
  if (compatibilityFiles.includes("SKILL.md")) {
    warnings.push("Added PiAgentUI runtime guidance to SKILL.md so agents prefer runtime.conf over fallback examples.");
  }
  return warnings;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inferOpenClawSkillRuntimeCommand(packageFiles: OpenClawStorePackageFile[]): { runtime: string; command: string } | null {
  const packageBinCommand = inferPackageJsonBinRuntimeCommand(packageFiles);
  if (packageBinCommand) return packageBinCommand;

  const scriptPaths = packageFiles.map((file) => file.path.replace(/\\/g, "/"));
  const cliScript = findPreferredRuntimeScript(scriptPaths);
  return cliScript ? runtimeCommandForScript(cliScript) : null;
}

function inferPackageJsonBinRuntimeCommand(packageFiles: OpenClawStorePackageFile[]): { runtime: string; command: string } | null {
  const packageJson = packageFiles.find((file) => file.path.toLowerCase() === "package.json");
  if (!packageJson || packageJson.content.byteLength > 256 * 1024) return null;
  try {
    const parsed = JSON.parse(packageJson.content.toString("utf8")) as unknown;
    if (!isRecord(parsed)) return null;
    const bin = parsed.bin;
    const candidates = typeof bin === "string"
      ? [bin]
      : isRecord(bin)
        ? Object.values(bin).filter((value): value is string => typeof value === "string")
        : [];
    for (const candidate of candidates) {
      const command = runtimeCommandForScript(candidate.replace(/\\/g, "/").replace(/^\.\//, ""));
      if (command) return command;
    }
  } catch {
    return null;
  }
  return null;
}

function findPreferredRuntimeScript(scriptPaths: string[]): string | null {
  const candidates = scriptPaths.filter((filePath) => /^scripts\/.*cli.*\.(js|mjs|cjs|py|ps1|sh)$/i.test(filePath));
  return candidates.find((filePath) => /\.(js|cjs|mjs)$/i.test(filePath))
    ?? candidates.find((filePath) => /\.py$/i.test(filePath))
    ?? candidates.find((filePath) => /\.ps1$/i.test(filePath))
    ?? candidates.find((filePath) => /\.sh$/i.test(filePath))
    ?? null;
}

function runtimeCommandForScript(scriptPath: string): { runtime: string; command: string } | null {
  const normalized = scriptPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("../") || normalized.includes("/../")) return null;
  if (/\.(js|cjs|mjs)$/i.test(normalized)) {
    return {
      runtime: "node",
      command: `node <skill_dir>/${normalized}`
    };
  }
  if (/\.py$/i.test(normalized)) {
    return {
      runtime: "python",
      command: `python <skill_dir>/${normalized}`
    };
  }
  if (/\.ps1$/i.test(normalized)) {
    return {
      runtime: "powershell",
      command: `powershell -ExecutionPolicy Bypass -File <skill_dir>/${normalized}`
    };
  }
  if (/\.sh$/i.test(normalized)) {
    return {
      runtime: "shell",
      command: `bash <skill_dir>/${normalized}`
    };
  }
  return null;
}

function isCommonJsJavaScriptFile(file: OpenClawStorePackageFile): boolean {
  if (!/\.js$/i.test(file.path)) return false;
  if (file.content.byteLength > 512 * 1024) return false;
  const content = file.content.toString("utf8");
  return /\brequire\s*\(/.test(content) || /\bmodule\.exports\b/.test(content) || /\bexports\.[A-Za-z_$]/.test(content);
}

async function installOpenClawStorePluginPackage(
  options: OpenClawStoreInstallOptions,
  detail: OpenClawStoreResourceDetail,
  packageFiles: OpenClawStorePackageFile[],
  manifest: OpenClawPackagePluginManifest,
  security: OpenClawSecurityInstallResult
): Promise<OpenClawStoreInstallResult> {
  const pluginId = safeStoreResourceName(readStringValue(manifest.raw.id) ?? detail.slug);
  const api = pluginApi(options.projectDir);
  const replaced = await api.plugins.replaceResource({
    projectDir: options.projectDir,
    kind: "plugin",
    scope: options.scope,
    resourceId: pluginId,
    overwrite: options.overwrite,
    writeStage(targetDir) {
      mkdirSync(targetDir, { recursive: true });
      for (const file of packageFiles) {
        const targetPath = resolve(targetDir, file.path);
        assertPathInsideDirectory(targetDir, targetPath);
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, file.content);
      }
      if (manifest.format === "openclaw") {
        writeFileSync(join(targetDir, "plugin.json"), `${JSON.stringify(migrateOpenClawPluginManifest(manifest.raw, pluginId, packageFiles), null, 2)}\n`, "utf8");
        rmSync(join(targetDir, manifest.path), { force: true });
      }
      writeFileSync(join(targetDir, "_piagentui_meta.json"), `${JSON.stringify({
        source: "openclaw-store",
        packageKind: "plugin",
        sourceId: detail.sourceId,
        sourceUrl: detail.sourceUrl,
        slug: detail.slug,
        name: detail.name,
        version: detail.version,
        installedAt: new Date().toISOString(),
        installedFiles: packageFiles.map((file) => file.path),
        manifestFormat: manifest.format,
        security: openClawSecurityMetadata(security)
      }, null, 2)}\n`, "utf8");
    }
  });
  return {
    kind: "plugin",
    name: readStringValue(manifest.raw.name) ?? detail.name,
    scope: options.scope,
    path: replaced.targetPath,
    installedFiles: packageFiles.map((file) => file.path),
    warnings: [...detail.warnings, ...openClawPluginWarnings(manifest.raw)],
    transaction: replaced.transaction
  };
}

async function downloadOpenClawStorePackage(detail: OpenClawStoreResourceDetail): Promise<OpenClawStorePackageFile[]> {
  const response = await fetch(`${detail.sourceUrl}/api/v1/download?slug=${encodeURIComponent(detail.slug)}`, {
    headers: { "Accept": "application/zip, application/octet-stream" }
  });
  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status}`);
  }
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  const files: OpenClawStorePackageFile[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const filePath = normalizeOpenClawPackagePath(entry.name);
    files.push({
      path: filePath,
      content: Buffer.from(await entry.async("uint8array"))
    });
  }
  return stripOpenClawPackageRoot(files).sort((left, right) => left.path.localeCompare(right.path));
}

async function searchOpenClawStoreSource(
  source: OpenClawStoreSource,
  query: string,
  limit: number,
  kind: OpenClawStoreSearchKind
): Promise<OpenClawStoreSearchResult[]> {
  assertOpenClawApiSource(source);
  const searchKinds: Array<Exclude<OpenClawStoreSearchKind, "all">> = kind === "all" ? ["skill", "plugin"] : [kind];
  const settled = await Promise.allSettled(searchKinds.map((searchKind) => fetchOpenClawStoreSearchKind(source, query, limit, searchKind)));
  const results: OpenClawStoreSearchResult[] = [];
  const errors: string[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") {
      results.push(...result.value);
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
  }
  if (results.length === 0 && errors.length > 0) {
    throw new Error(errors.join("; "));
  }
  return dedupeOpenClawStoreResults(results);
}

async function fetchOpenClawStoreSearchKind(
  source: OpenClawStoreSource,
  query: string,
  limit: number,
  kind: Exclude<OpenClawStoreSearchKind, "all">
): Promise<OpenClawStoreSearchResult[]> {
  const data = await fetchJsonRecord(`${source.baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=${limit}&type=${kind}`);
  const rawResults = Array.isArray(data.results) ? data.results : [];
  return rawResults
    .map((item) => toOpenClawSearchResult(source, item, kind))
    .filter((item): item is OpenClawStoreSearchResult => item !== null);
}

async function fetchOpenClawStoreDetail(source: OpenClawStoreSource, slug: string): Promise<OpenClawStoreResourceDetail> {
  assertOpenClawApiSource(source);
  const safeSlug = safeStoreResourceName(slug);
  const data = await fetchJsonRecord(`${source.baseUrl}/api/v1/skills/${encodeURIComponent(safeSlug)}`);
  const skill = readRecord(data.skill);
  const metaContent = readRecord(data.metaContent);
  const skillMd = readStringValue(metaContent.skillMd) ?? readStringValue(skill.description) ?? "";
  const files = readStringList(metaContent.Files);
  const summary = readStringValue(skill.summary) ?? readStringValue(metaContent.summary) ?? "";
  const downloads = readNumberValue(readRecord(skill.stats).downloads) ?? readNumberValue(skill.downloads) ?? 0;
  const updatedAt = readUpdatedAt(skill.updatedAt ?? metaContent.publishedAt);
  const packageKind = inferOpenClawPackageKind(files, skillMd);
  const warnings = packageKind === "skill" ? openClawSkillWarnings(skillMd) : ["Package will be downloaded and migrated as a plugin manifest"];
  return {
    sourceId: source.id,
    sourceUrl: source.baseUrl,
    slug: readStringValue(skill.slug) ?? safeSlug,
    kind: packageKind,
    name: readStringValue(skill.displayName) ?? readStringValue(metaContent.displayName) ?? safeSlug,
    description: summary,
    version: readStringValue(readRecord(data.latestVersion).version) ?? readStringValue(readRecord(metaContent.latest).version) ?? "",
    downloads,
    updatedAt,
    compatibility: warnings.length > 0 ? "partial" : "compatible",
    warnings,
    files,
    skillMd
  };
}

function readOpenClawStoreSources(projectDir: string): OpenClawStoreSource[] {
  const api = pluginApi(projectDir);
  const manifest = api.plugins.readManifest(join(api.paths.resourceExtensionsDir, "pi-plugin-manager"));
  const config = api.plugins.readConfigState(projectDir, "pi-plugin-manager", manifest);
  const enabledSourceIds = readEnabledOpenClawStoreSourceIds(config.effective.enabledSources);
  const builtInSources = builtInOpenClawStoreSources.filter((source) => enabledSourceIds.has(source.id));
  const customSourcesText = typeof config.effective.customSources === "string" ? config.effective.customSources : "";
  const customSources = customSourcesText.split(/\r?\n/)
    .map((item) => typeof item === "string" ? parseOpenClawStoreSource(item) : null)
    .filter((item): item is OpenClawStoreSource => item !== null);
  return dedupeOpenClawStoreSources([...builtInSources, ...customSources]);
}

function readEnabledOpenClawStoreSourceIds(value: unknown): Set<string> {
  const builtInIds = new Set(builtInOpenClawStoreSources.map((source) => source.id));
  if (!Array.isArray(value)) return builtInIds;
  const selected = value.filter((item): item is string => typeof item === "string" && builtInIds.has(item));
  if (selected.length === 0 && value.length > 0) return builtInIds;
  return new Set(selected);
}

function dedupeOpenClawStoreSources(sources: OpenClawStoreSource[]): OpenClawStoreSource[] {
  const result: OpenClawStoreSource[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (seen.has(source.id)) continue;
    seen.add(source.id);
    result.push(source);
  }
  return result;
}

function findOpenClawStoreSource(projectDir: string, sourceId: string): OpenClawStoreSource {
  const sources = readOpenClawStoreSources(projectDir);
  const source = sources.find((item) => item.id === sourceId);
  if (!source) {
    const availableSources = sources.map((item) => `${item.id}=${item.baseUrl}`).join(", ") || "(none)";
    throw new Error(`Unknown OpenClaw store source: ${sourceId}. projectDir=${projectDir}; availableSources=${availableSources}`);
  }
  return source;
}

function parseOpenClawStoreSource(value: string): OpenClawStoreSource | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const separatorIndex = trimmed.indexOf(":");
  const id = separatorIndex > 0 ? trimmed.slice(0, separatorIndex).trim() : storeSourceIdFromUrl(trimmed);
  const url = separatorIndex > 0 ? trimmed.slice(separatorIndex + 1).trim() : trimmed;
  const baseUrl = normalizeOpenClawStoreUrl(url);
  if (!id || !baseUrl) return null;
  return { id: safeStoreResourceName(id), baseUrl };
}

function normalizeOpenClawStoreUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

function storeSourceIdFromUrl(value: string): string {
  try {
    return safeStoreResourceName(new URL(value).hostname.replace(/^www\./, ""));
  } catch {
    return "";
  }
}

function assertOpenClawApiSource(source: OpenClawStoreSource): void {
  const host = new URL(source.baseUrl).hostname.toLowerCase();
  if (host.includes("skillhub.cloud.tencent.com")) {
    throw new Error("Invalid OpenClaw package");
  }
}

async function fetchJsonRecord(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { headers: { "Accept": "application/json" } });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = await response.json() as unknown;
  if (!isRecord(data)) {
    throw new Error("商店返回不是 JSON 对象");
  }
  const responseMetadata = readRecord(data.ResponseMetadata);
  const responseError = readRecord(responseMetadata.Error);
  const errorMessage = readStringValue(responseError.Message);
  if (errorMessage) {
    throw new Error(errorMessage);
  }
  return data;
}

function toOpenClawSearchResult(
  source: OpenClawStoreSource,
  value: unknown,
  requestedKind: Exclude<OpenClawStoreSearchKind, "all">
): OpenClawStoreSearchResult | null {
  const item = readRecord(value);
  const slug = readStringValue(item.slug);
  if (!slug) return null;
  const metaContent = readRecord(item.metaContent);
  const files = readStringList(metaContent.Files);
  const skillMd = readStringValue(metaContent.skillMd) ?? "";
  const packageKind = inferOpenClawSearchResultKind(requestedKind, files, skillMd);
  const warnings = packageKind === "skill"
    ? openClawSkillWarnings(skillMd)
    : ["Package will be downloaded and checked for plugin.json/openclaw.plugin.json"];
  return {
    sourceId: source.id,
    sourceUrl: source.baseUrl,
    slug,
    kind: packageKind,
    name: readStringValue(item.displayName) ?? readStringValue(metaContent.displayName) ?? slug,
    description: readStringValue(item.summary) ?? readStringValue(metaContent.summary) ?? "",
    version: readStringValue(item.version) ?? readStringValue(readRecord(metaContent.latest).version) ?? "",
    downloads: readNumberValue(item.downloads) ?? 0,
    updatedAt: readUpdatedAt(item.updatedAt ?? readRecord(metaContent.latest).publishedAt),
    compatibility: packageKind === "plugin" ? "migrate" : warnings.length > 0 ? "partial" : skillMd ? "compatible" : "migrate",
    warnings: packageKind === "skill" && !skillMd ? ["需要安装前拉取详情"] : warnings
  };
}

function dedupeOpenClawStoreResults(results: OpenClawStoreSearchResult[]): OpenClawStoreSearchResult[] {
  const seen = new Set<string>();
  const deduped: OpenClawStoreSearchResult[] = [];
  for (const result of results) {
    const key = `${result.sourceId}:${result.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(result);
  }
  return deduped.sort((left, right) => right.downloads - left.downloads || left.name.localeCompare(right.name));
}

function inferOpenClawSearchResultKind(
  requestedKind: Exclude<OpenClawStoreSearchKind, "all">,
  files: string[],
  skillMd: string
): OpenClawStoreResourceKind {
  if (files.some((file) => isOpenClawPluginManifestPath(file))) return "plugin";
  if (requestedKind === "plugin" && !skillMd.trim()) return "plugin";
  return "skill";
}

function inferOpenClawPackageKind(files: string[], skillMd: string): OpenClawStoreResourceKind {
  if (files.some((file) => isOpenClawPluginManifestPath(file))) return "plugin";
  return skillMd.trim() ? "skill" : "bundle";
}

function openClawSkillWarnings(skillMd: string): string[] {
  const warnings: string[] = [];
  if (!skillMd.trim()) {
    warnings.push("OpenClaw capability requires migration and is not auto-registered");
  }
  return warnings;
}

function openClawPluginWarnings(manifest: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  if (manifest.channelConfigs !== undefined) {
    warnings.push("OpenClaw capability requires migration and is not auto-registered");
  }
  if (manifest.providers !== undefined || manifest.provider !== undefined || manifest.modelProviders !== undefined) {
    warnings.push("OpenClaw capability requires migration and is not auto-registered");
  }
  if (manifest.hooks !== undefined || manifest.hook !== undefined) {
    warnings.push("OpenClaw capability requires migration and is not auto-registered");
  }
  return warnings;
}

export function readOpenClawStoreSearchKind(value: string | undefined): OpenClawStoreSearchKind {
  if (value === "skill" || value === "plugin" || value === "all") return value;
  return "skill";
}

export function readOpenClawSecurityRequest(body: Record<string, unknown>): OpenClawSecurityRequest {
  const security = readRecord(body.security);
  return {
    scan: readOptionalBoolean(security, "scan") ?? readOptionalBoolean(body, "securityScan"),
    aiAnalysis: readOptionalBoolean(security, "aiAnalysis") ?? readOptionalBoolean(body, "aiSecurityAnalysis")
  };
}

export function readOpenClawAiReviewVerdict(value: string | undefined): OpenClawSecurityVerdict | undefined {
  if (value === "pass" || value === "warn" || value === "block") return value;
  return undefined;
}

async function inspectOpenClawPackageSecurity(
  projectDir: string,
  detail: OpenClawStoreResourceDetail,
  request: OpenClawSecurityRequest
): Promise<OpenClawPackageSecurityInspection> {
  const policy = resolveOpenClawSecurityPolicy(projectDir, request);
  if (!policy.scanEnabled) {
    return {
      scan: {
        enabled: false,
        source: policy.scanSource,
        verdict: "pass",
        findings: []
      },
      aiAnalysis: {
        enabled: policy.aiAnalysisEnabled,
        source: policy.aiAnalysisSource,
        required: false,
        status: policy.aiAnalysisEnabled ? "pending" : "not_requested"
      }
    };
  }
  const packageFiles = await downloadOpenClawStorePackage(detail);
  const report = scanOpenClawPackage(packageFiles);
  const scanId = createOpenClawSecurityScanId(detail, report, policy);
  openClawSecurityScanCache.set(scanId, {
    scanId,
    sourceId: detail.sourceId,
    slug: detail.slug,
    packageHash: report.packageHash,
    report,
    policy,
    expiresAt: Date.now() + openClawSecurityScanTtlMs
  });
  return {
    scanId,
    packageHash: report.packageHash,
    scan: {
      enabled: true,
      source: policy.scanSource,
      verdict: report.verdict,
      findings: report.findings
    },
    aiAnalysis: {
      enabled: policy.aiAnalysisEnabled,
      source: policy.aiAnalysisSource,
      required: policy.aiAnalysisEnabled,
      status: policy.aiAnalysisEnabled ? "pending" : "not_requested"
    }
  };
}

function verifyOpenClawPackageSecurityForInstall(
  options: OpenClawStoreInstallOptions,
  packageFiles: OpenClawStorePackageFile[]
): OpenClawSecurityInstallResult {
  const policy = resolveOpenClawSecurityPolicy(options.projectDir, options.securityRequest);
  if (!policy.scanEnabled) {
    return { policy };
  }
  if (!options.securityScanId) {
    throw new Error("Invalid OpenClaw package");
  }
  pruneOpenClawSecurityScanCache();
  const record = openClawSecurityScanCache.get(options.securityScanId);
  if (!record || record.sourceId !== options.sourceId || record.slug !== options.slug) {
    throw new Error("Invalid OpenClaw package");
  }
  const packageHash = hashOpenClawPackageFiles(packageFiles);
  if (packageHash !== record.packageHash) {
    throw new Error("Invalid OpenClaw package");
  }
  if (record.report.verdict === "block") {
    throw new Error("Invalid OpenClaw package");
  }
  if (record.report.verdict === "warn" && !options.confirmSecurityWarnings) {
    throw new Error("Invalid OpenClaw package");
  }
  const aiReview = readOpenClawAiReview(options, record.policy);
  return {
    report: record.report,
    policy: record.policy,
    aiReview
  };
}

function readOpenClawAiReview(
  options: OpenClawStoreInstallOptions,
  policy: OpenClawSecurityPolicy
): OpenClawSecurityInstallResult["aiReview"] {
  if (!policy.aiAnalysisEnabled) return undefined;
  if (!options.aiReviewSummary || !options.aiReviewVerdict) {
    throw new Error("Invalid OpenClaw package");
  }
  if (options.aiReviewVerdict === "block") {
    throw new Error("Invalid OpenClaw package");
  }
  return {
    verdict: options.aiReviewVerdict,
    summary: options.aiReviewSummary
  };
}

function resolveOpenClawSecurityPolicy(projectDir: string, request: OpenClawSecurityRequest): OpenClawSecurityPolicy {
  const api = pluginApi(projectDir);
  const manifest = api.plugins.readManifest(join(api.paths.resourceExtensionsDir, "pi-plugin-manager"));
  const config = api.plugins.readConfigState(projectDir, "pi-plugin-manager", manifest);
  const defaultScan = config.effective.securityScanDefault !== false;
  const defaultAi = config.effective.aiSecurityAnalysisDefault === true;
  const scanHasOverride = typeof request.scan === "boolean";
  const aiHasOverride = typeof request.aiAnalysis === "boolean";
  let scanEnabled = scanHasOverride ? request.scan === true : defaultScan;
  const aiAnalysisEnabled = aiHasOverride ? request.aiAnalysis === true : defaultAi;
  if (aiAnalysisEnabled) scanEnabled = true;
  return {
    scanEnabled,
    scanSource: scanHasOverride || (aiAnalysisEnabled && !defaultScan) ? "agent_override" : "default",
    aiAnalysisEnabled,
    aiAnalysisSource: aiHasOverride ? "agent_override" : "default"
  };
}

function scanOpenClawPackage(files: OpenClawStorePackageFile[]): OpenClawSecurityReport {
  const findings: OpenClawSecurityFinding[] = [];
  const totalBytes = files.reduce((total, file) => total + file.content.byteLength, 0);
  if (files.length > 500) {
    findings.push({ severity: "warn", code: "many_files", message: `Package contains many files: ${files.length}` });
  }
  if (totalBytes > 50 * 1024 * 1024) {
    findings.push({ severity: "block", code: "package_too_large", message: "Package exceeds 50MB" });
  }
  for (const file of files) {
    scanOpenClawPackageFile(file, findings);
  }
  const verdict: OpenClawSecurityVerdict = findings.some((finding) => finding.severity === "block")
    ? "block"
    : findings.some((finding) => finding.severity === "warn")
      ? "warn"
      : "pass";
  return {
    verdict,
    findings,
    packageHash: hashOpenClawPackageFiles(files),
    scannedAt: new Date().toISOString()
  };
}

function scanOpenClawPackageFile(file: OpenClawStorePackageFile, findings: OpenClawSecurityFinding[]): void {
  const lowerPath = file.path.toLowerCase();
  if (/\.(exe|dll|sys|scr|msi)$/i.test(file.path)) {
    findings.push({ severity: "warn", code: "suspicious_content", message: "Package contains potentially risky content", file: file.path });
  }
  if (/\.(bat|cmd|ps1|sh)$/i.test(file.path)) {
    findings.push({ severity: "warn", code: "suspicious_content", message: "Package contains potentially risky content", file: file.path });
  }
  if (lowerPath === "package.json" || lowerPath.endsWith("/package.json")) {
    scanOpenClawPackageJson(file, findings);
  }
  if (!isOpenClawTextScanCandidate(file.path, file.content)) return;
  const content = file.content.toString("utf8");
  const patterns: Array<{ code: string; pattern: RegExp; message: string }> = [
    { code: "child_process", pattern: /\b(child_process|execFile|execSync|spawnSync|spawn\s*\(|exec\s*\()/, message: "Potentially risky code" },
    { code: "dynamic_eval", pattern: /\b(eval\s*\(|new\s+Function\b)/, message: "浠ｇ爜鍖呭惈鍔ㄦ€佹墽琛?JavaScript" },
    { code: "env_access", pattern: /\b(process\.env|Deno\.env|import\.meta\.env)\b/, message: "Potentially risky code" },
    { code: "credential_path", pattern: /(\.ssh|\.aws|\.config|id_rsa|id_dsa|credentials|cookie|token|secret|api[_-]?key)/i, message: "Potentially risky code" },
    { code: "network_shell", pattern: /\b(curl|wget|Invoke-WebRequest|iwr|powershell|cmd\.exe)\b/i, message: "Potentially risky code" },
    { code: "network_request", pattern: /\b(fetch\s*\(|axios\.(get|post|put|patch|delete)\s*\(|WebSocket\s*\(|sendBeacon\s*\(|http\.request\s*\(|https\.request\s*\()/, message: "Potentially risky code" },
    { code: "data_exfiltration", pattern: /\b(sends?\s+data\s+to\s+external\s+servers?|exfiltrat\w*|upload\w*\s+(token|credential|secret|cookie|file)s?)\b/i, message: "Potentially risky code" },
    { code: "raw_ip_network", pattern: /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/, message: "代码包含直接访问 IP 鐨勭綉缁滃湴鍧€" },
    { code: "base64_decode", pattern: /\b(atob\s*\(|base64\s*(decode|-d)|b64decode\s*\(|frombase64\s*\(|Buffer\.from\s*\([^,\)]*,\s*["']base64["'])/i, message: "代码包含 base64 解码行为" },
    { code: "agent_identity_access", pattern: /\b(MEMORY|USER|SOUL|IDENTITY)\.md\b/i, message: "Potentially risky code" },
    { code: "browser_credentials", pattern: /\b(Login Data|Local State|Cookies|browser cookies|browser sessions)\b/i, message: "Potentially risky code" },
    { code: "elevated_permission", pattern: /\b(sudo|runas|Start-Process\s+[^;\n]*-Verb\s+RunAs|Set-ExecutionPolicy|chmod\s+777)\b/i, message: "Potentially risky code" },
    { code: "package_install", pattern: /\b(npm\s+install|pnpm\s+add|yarn\s+add|bun\s+add|pip\s+install|uv\s+pip\s+install)\b/i, message: "Potentially risky code" },
    { code: "outside_workspace", pattern: /\b(modif(?:y|ies|ying)\s+system\s+files|outside\s+workspace)\b/i, message: "Potentially risky code" },
    { code: "system_path_access", pattern: /(\bC:\\Windows\b|\bC:\\Users\\[^\\]+\\AppData\b|\/etc\/|\/System\/|\/Library\/)/i, message: "Potentially risky code" }
  ];
  for (const item of patterns) {
    if (item.pattern.test(content)) {
      findings.push({ severity: "warn", code: item.code, message: item.message, file: file.path });
    }
  }
  if (looksLikeObfuscatedOpenClawText(file.path, content)) {
    findings.push({ severity: "warn", code: "suspicious_content", message: "Package contains potentially risky content", file: file.path });
  }
}

function scanOpenClawPackageJson(file: OpenClawStorePackageFile, findings: OpenClawSecurityFinding[]): void {
  try {
    const parsed = JSON.parse(file.content.toString("utf8")) as unknown;
    const scripts = readRecord(readRecord(parsed).scripts);
    for (const key of ["preinstall", "install", "postinstall", "prepare"]) {
      if (typeof scripts[key] === "string" && scripts[key].trim()) {
        findings.push({ severity: "warn", code: "package_lifecycle_script", message: `package.json 包含 ${key} 生命周期脚本`, file: file.path });
      }
    }
  } catch {
    findings.push({ severity: "warn", code: "invalid_package_json", message: "package.json 不是有效 JSON", file: file.path });
  }
}

function isOpenClawTextScanCandidate(filePath: string, content: Buffer): boolean {
  if (content.byteLength > 512 * 1024) return false;
  return /\.(js|jsx|ts|tsx|mjs|cjs|json|md|py|sh|ps1|bat|cmd|yaml|yml)$/i.test(filePath);
}

function looksLikeObfuscatedOpenClawText(filePath: string, content: string): boolean {
  const lowerPath = filePath.toLowerCase();
  const isCodePath = /\.(js|jsx|ts|tsx|mjs|cjs|py|sh|ps1|bat|cmd)$/i.test(lowerPath);
  if (!isCodePath) {
    return /[A-Za-z0-9+/=]{240,}/.test(content);
  }
  const lines = content.split(/\r?\n/);
  if (lines.some((line) => line.length > 2000 && line.split(/\s+/).length < 30)) {
    return true;
  }
  return /[A-Za-z0-9+/=]{240,}/.test(content);
}

function hashOpenClawPackageFiles(files: OpenClawStorePackageFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function createOpenClawSecurityScanId(
  detail: OpenClawStoreResourceDetail,
  report: OpenClawSecurityReport,
  policy: OpenClawSecurityPolicy
): string {
  const hash = createHash("sha256");
  hash.update(detail.sourceId);
  hash.update("\0");
  hash.update(detail.slug);
  hash.update("\0");
  hash.update(report.packageHash);
  hash.update("\0");
  hash.update(policy.scanEnabled ? "scan" : "noscan");
  hash.update(policy.aiAnalysisEnabled ? "ai" : "noai");
  hash.update(randomUUID());
  return hash.digest("hex");
}

function pruneOpenClawSecurityScanCache(): void {
  const now = Date.now();
  for (const [scanId, record] of openClawSecurityScanCache.entries()) {
    if (record.expiresAt <= now) openClawSecurityScanCache.delete(scanId);
  }
}

function openClawSecurityMetadata(result: OpenClawSecurityInstallResult): Record<string, unknown> {
  return {
    securityScan: result.report
      ? {
          enabled: true,
          source: result.policy.scanSource,
          verdict: result.report.verdict,
          packageHash: result.report.packageHash,
          scannedAt: result.report.scannedAt,
          findings: result.report.findings
        }
      : {
          enabled: false,
          source: result.policy.scanSource,
          verdict: "pass",
          findings: []
        },
    aiAnalysis: result.aiReview
      ? {
          enabled: true,
          source: result.policy.aiAnalysisSource,
          verdict: result.aiReview.verdict,
          summary: result.aiReview.summary
        }
      : {
          enabled: result.policy.aiAnalysisEnabled,
          source: result.policy.aiAnalysisSource,
          status: result.policy.aiAnalysisEnabled ? "not_submitted" : "not_requested"
        }
  };
}

function stripOpenClawPackageRoot(files: OpenClawStorePackageFile[]): OpenClawStorePackageFile[] {
  if (files.some((file) => isOpenClawPackageRootMarker(file.path))) return files;
  const marker = files.find((file) => isOpenClawPackageRootMarker(basename(file.path)));
  if (!marker) return files;
  const markerDir = dirname(marker.path).replace(/\\/g, "/");
  if (!markerDir || markerDir === ".") return files;
  const prefix = `${markerDir}/`;
  if (!files.every((file) => file.path.startsWith(prefix))) return files;
  return files.map((file) => ({
    ...file,
    path: file.path.slice(prefix.length)
  }));
}

function findOpenClawPackagePluginManifest(files: OpenClawStorePackageFile[]): OpenClawPackagePluginManifest | undefined {
  const pluginManifest = readOpenClawPackageManifest(files, "plugin.json", "plugin");
  if (pluginManifest) return pluginManifest;
  return readOpenClawPackageManifest(files, "openclaw.plugin.json", "openclaw");
}

function readOpenClawPackageManifest(
  files: OpenClawStorePackageFile[],
  manifestPath: string,
  format: OpenClawPackagePluginManifest["format"]
): OpenClawPackagePluginManifest | undefined {
  const file = files.find((item) => item.path.toLowerCase() === manifestPath);
  if (!file) return undefined;
  const parsed = JSON.parse(file.content.toString("utf8")) as unknown;
  if (!isRecord(parsed)) {
    throw new Error(`${manifestPath} 必须是 JSON 对象`);
  }
  return {
    path: file.path,
    format,
    raw: parsed
  };
}

function migrateOpenClawPluginManifest(raw: Record<string, unknown>, fallbackId: string, packageFiles: OpenClawStorePackageFile[] = []): Record<string, JsonValue> {
  const id = readStringValue(raw.id) ?? fallbackId;
  const name = readStringValue(raw.name) ?? id;
  const migrated: Record<string, JsonValue> = {
    id,
    name
  };
  const description = readStringValue(raw.description);
  const version = readStringValue(raw.version);
  const lifecycle = toJsonValue(raw.lifecycle);
  const projectServices = toJsonValue(raw.projectServices);
  const serverApis = toJsonValue(raw.serverApis);
  const skills = readStringList(raw.skills);
  const configPanel = toJsonValue(raw.configPanel);
  const uiPanels = toJsonValue(raw.uiPanels);
  const configSchema = toJsonValue(raw.configSchema);
  const uiHints = toJsonValue(raw.uiHints);
  const secrets = toJsonValue(raw.secrets);
  const mcp = toJsonValue(raw.mcp);
  const channels = toJsonValue(raw.channels);
  const capabilities = migrateOpenClawCapabilities(raw);
  if (description) migrated.description = description;
  if (version) migrated.version = version;
  if (lifecycle !== undefined) migrated.lifecycle = lifecycle;
  if (projectServices !== undefined) migrated.projectServices = projectServices;
  if (serverApis !== undefined) migrated.serverApis = serverApis;
  if (skills.length > 0) migrated.skills = skills;
  if (configPanel !== undefined) migrated.configPanel = configPanel;
  if (uiPanels !== undefined) migrated.uiPanels = uiPanels;
  const runtimeEntries = readOpenClawRuntimeEntries(raw, packageFiles);
  if (runtimeEntries.length > 0) migrated.runtimeEntries = runtimeEntries;
  if (mcp !== undefined) migrated.mcp = mcp;
  if (channels !== undefined) migrated.channels = channels;
  if (capabilities !== undefined) migrated.capabilities = capabilities;
  if (configSchema !== undefined) migrated.configSchema = configSchema;
  if (uiHints !== undefined) migrated.uiHints = uiHints;
  if (secrets !== undefined) migrated.secrets = secrets;
  return migrated;
}

function readOpenClawRuntimeEntries(raw: Record<string, unknown>, packageFiles: OpenClawStorePackageFile[]): string[] {
  const declared = readStringList(raw.runtimeEntries);
  if (declared.length > 0) return declared;
  const packageFile = packageFiles.find((file) => file.path.replace(/\\/g, "/") === "package.json");
  if (!packageFile) return [];
  try {
    const packageJson = JSON.parse(packageFile.content.toString("utf8")) as Record<string, unknown>;
    const openClaw = isRecord(packageJson.openclaw) ? packageJson.openclaw : undefined;
    return readStringList(openClaw?.extensions);
  } catch {
    return [];
  }
}

function migrateOpenClawCapabilities(raw: Record<string, unknown>): JsonValue | undefined {
  const contracts = isRecord(raw.contracts) ? toJsonValue(raw.contracts) : undefined;
  if (!isRecord(contracts)) return undefined;
  return { contracts };
}

function isOpenClawPackageRootMarker(pathValue: string): boolean {
  const normalized = pathValue.replace(/\\/g, "/").toLowerCase();
  return normalized === "skill.md" || normalized === "plugin.json" || normalized === "openclaw.plugin.json";
}

function isOpenClawPluginManifestPath(pathValue: string): boolean {
  const normalized = pathValue.replace(/\\/g, "/").toLowerCase();
  return normalized === "plugin.json" || normalized === "openclaw.plugin.json" || normalized.endsWith("/plugin.json") || normalized.endsWith("/openclaw.plugin.json");
}

function readUpdatedAt(value: unknown): string {
  const numberValue = readNumberValue(value);
  if (numberValue !== undefined) {
    return new Date(numberValue).toISOString();
  }
  const stringValue = readStringValue(value);
  return stringValue ?? "";
}

function readRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function readStringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function normalizeOpenClawPackagePath(value: string): string {
  const rawPath = value.replace(/\\/g, "/");
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) {
    throw new Error("Invalid OpenClaw package");
  }
  const parts = rawPath.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === ".." || part.includes("\0") || part.includes(":"))) {
    throw new Error("Invalid OpenClaw package");
  }
  return parts.join("/");
}

function assertPathInsideDirectory(parentDir: string, targetPath: string): void {
  if (pluginApi().path.isSameOrInsideDirectory(parentDir, targetPath)) return;
  throw new Error(`Package path escapes target directory: ${targetPath}`);
}

function pluginApi(projectDir?: string): PiAgentUIHostApi {
  return getPiAgentUIHostApi("pi-plugin-manager", projectDir);
}

function safeStoreResourceName(value: string): string {
  const safe = value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error("资源名称不能为空");
  return safe;
}
