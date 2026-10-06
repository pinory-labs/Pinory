import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	type BackgroundServiceHandle,
	type BackgroundServiceStopReason,
	getPiAgentUIHostApi,
} from "../../plugin-runtime/piagentui-host.ts";
import {
	rebuildPalaceTransactionLocked,
	rebuildPalaceWithSourcesLocked,
	removeWithRetry,
	withPalaceOperation,
} from "./palace-maintenance.ts";
import {
	type MemoryRecord,
	type MemoryScope,
	memoryFileId,
	migrateLegacySources,
	pathExists,
	readActiveMemories,
	readActiveMemorySources,
	readSourceManifest,
	sourceFingerprint,
	writeMemorySnapshot,
	writeSourceManifest,
} from "./memory-store.ts";

type JsonObject = Record<string, unknown>;

type MemPalaceRunOptions = {
	emptyOk?: boolean;
	stdin?: string;
};

type SearchOptions = {
	allowCliFallback?: boolean;
};

type MemPalaceMcpWorker = BackgroundServiceHandle & {
	search: (query: string, results: number, timeoutMs: number) => Promise<string>;
};

type MemPalacePluginSettings = {
	/** Per-directory switch. Project settings should normally only override this field. */
	enabled?: boolean;

	/** Global advanced settings. */
	autoSearch?: boolean;
	command?: string;
	backend?: string;
	embedding?: MemPalaceEmbeddingSettings;
	llm?: MemPalaceLlmSettings;
	globalPalace?: string;
	globalResults?: number;
	localResults?: number;
	maxGlobalChars?: number;
	maxLocalChars?: number;
	maxInjectedChars?: number;
	autoSearchTimeoutMs?: number;
	timeoutMs?: number;
	writeTimeoutMs?: number;
};

type MemPalaceEmbeddingSettings = {
	model?: string;
	device?: string;
};

type MemPalaceLlmSettings = {
	enabled?: boolean;
	model?: {
		primary?: string;
	};
};

type LoadedConfig = Required<MemPalacePluginSettings> & {
	globalSettingsPath: string;
	projectSettingsPath: string;
	projectOverrideExists: boolean;
};

type StoredModelConfig = {
	id: string;
	api: string;
	baseUrl: string;
};

type StoredProviderConfig = {
	baseUrl: string;
	apiKey: string;
	api: string;
	authHeader: boolean;
	models: StoredModelConfig[];
};

type LlmEndpoint = {
	baseUrl: string;
	modelId: string;
	apiKey: string;
};

const PLUGIN_NAME = "mempalace";
const MEMORY_CONTEXT_TYPE = "mempalace-context";
const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const ENV_PIAGENTUI_RESOURCES_DIR = "PIAGENTUI_RESOURCES_DIR";
const MAX_AUTO_SEARCH_CACHE = 64;
const autoSearchCache = new Map<string, string>();
const warmTimers = new Map<string, ReturnType<typeof setTimeout>>();

function slashPath(p: string): string {
	return p.replace(/\\/g, "/");
}

function portableHomeDir(): string {
	return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function configuredAgentDir(): string | undefined {
	const value = process.env[ENV_AGENT_DIR]?.trim();
	return value ? path.resolve(value) : undefined;
}

function agentDir(): string {
	return configuredAgentDir() ?? path.join(portableHomeDir(), ".pi");
}

function portableDataRoot(): string {
	const configured = configuredAgentDir();
	return configured ? path.dirname(configured) : portableHomeDir();
}

function globalSettingsPath(): string {
	return path.join(agentDir(), "settings.json");
}

function projectSettingsPath(cwd: string): string {
	return path.join(cwd, ".pi", "settings.json");
}

function expandPortablePath(value: string): string {
	const dataRoot = portableDataRoot();
	const resolvedAgentDir = agentDir();
	if (value === "~") return dataRoot;
	if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(dataRoot, value.slice(2));
	if (value === "$HOME") return dataRoot;
	if (value.startsWith("$HOME/") || value.startsWith("$HOME\\")) return path.join(dataRoot, value.slice(6));
	if (value === "$PI_CODING_AGENT_DIR" || value === "%PI_CODING_AGENT_DIR%") return resolvedAgentDir;
	if (value.startsWith("$PI_CODING_AGENT_DIR/") || value.startsWith("$PI_CODING_AGENT_DIR\\")) {
		return path.join(resolvedAgentDir, value.slice("$PI_CODING_AGENT_DIR/".length));
	}
	if (value.startsWith("%PI_CODING_AGENT_DIR%/") || value.startsWith("%PI_CODING_AGENT_DIR%\\")) {
		return path.join(resolvedAgentDir, value.slice("%PI_CODING_AGENT_DIR%/".length));
	}
	return value;
}

function defaultCommand(): string {
	return process.platform === "win32" ? "python" : "python3";
}

type CommandSpec = {
	command: string;
	argsPrefix: string[];
};

function isPythonCommand(command: string): boolean {
	const baseName = path.basename(command).toLowerCase();
	return baseName === "python" || baseName === "python.exe" || baseName === "python3" || baseName === "python3.exe";
}

function mempalaceCommandSpec(command: string): CommandSpec {
	return isPythonCommand(command)
		? { command, argsPrefix: [path.join(extensionDir(), "launcher.py"), "cli"] }
		: { command, argsPrefix: [] };
}

function mempalaceMcpCommandSpec(command: string): CommandSpec {
	return isPythonCommand(command)
		? { command, argsPrefix: [path.join(extensionDir(), "launcher.py"), "mcp"] }
		: { command: mcpCommandFrom(command), argsPrefix: [] };
}

function mcpCommandFrom(command: string): string {
	const executableName = process.platform === "win32" ? "mempalace.exe" : "mempalace";
	const mcpName = process.platform === "win32" ? "mempalace-mcp.exe" : "mempalace-mcp";
	const baseName = path.basename(command).toLowerCase();
	if (baseName === executableName) {
		const sibling = path.join(path.dirname(command), mcpName);
		if (existsSync(sibling)) return sibling;
	}
	if (baseName === "mempalace") return "mempalace-mcp";
	const sibling = path.join(path.dirname(command), mcpName);
	return existsSync(sibling) ? sibling : "mempalace-mcp";
}

function extensionDir(): string {
	const resourcesDir = process.env[ENV_PIAGENTUI_RESOURCES_DIR]?.trim();
	return resourcesDir ? path.join(resourcesDir, "extensions", "mempalace") : path.dirname(fileURLToPath(import.meta.url));
}

function mempalaceDataDir(): string {
	return path.join(agentDir(), "data", "plugins", PLUGIN_NAME);
}

function mempalaceRuntimeHome(): string {
	return path.join(mempalaceDataDir(), "runtime-home");
}

function defaultGlobalPalace(): string {
	return path.join(mempalaceDataDir(), "global-palace");
}

function projectMempalaceDataDir(cwd: string): string {
	return path.join(cwd, ".pi", "data", "plugins", PLUGIN_NAME);
}

function defaultLocalPalace(cwd: string): string {
	return path.join(projectMempalaceDataDir(cwd), "palace");
}

async function migrateLegacyDataDirectory(legacy: string, current: string): Promise<void> {
	try {
		if (existsSync(current) || !lstatSync(legacy).isDirectory() || lstatSync(legacy).isSymbolicLink()) return;
		await mkdir(path.dirname(current), { recursive: true });
		await rename(legacy, current);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}

async function migrateLegacyData(cwd: string): Promise<void> {
	await Promise.all([
		migrateLegacyDataDirectory(path.join(agentDir(), "data", PLUGIN_NAME), mempalaceDataDir()),
		migrateLegacyDataDirectory(path.join(cwd, ".pi", "data", PLUGIN_NAME), projectMempalaceDataDir(cwd)),
	]);
}

const DEFAULT_PLUGIN_SETTINGS: Required<MemPalacePluginSettings> = {
	enabled: false,
	autoSearch: true,
	command: defaultCommand(),
	backend: "",
	embedding: {
		model: "",
		device: "",
	},
	llm: {
		enabled: false,
		model: {
			primary: "",
		},
	},
	globalPalace: defaultGlobalPalace(),
	globalResults: 2,
	localResults: 3,
	maxGlobalChars: 1200,
	maxLocalChars: 1800,
	maxInjectedChars: 3000,
	autoSearchTimeoutMs: 2500,
	timeoutMs: 8000,
	writeTimeoutMs: 60000,
};

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
	const result: JsonObject = { ...base };
	for (const [key, value] of Object.entries(override)) {
		const oldValue = result[key];
		if (isObject(oldValue) && isObject(value)) {
			result[key] = deepMerge(oldValue, value);
		} else {
			result[key] = value;
		}
	}
	return result;
}

async function readJsonObject(filePath: string): Promise<{ exists: boolean; value: JsonObject }> {
	try {
		const raw = await readFile(filePath, "utf8");
		const parsed = JSON.parse(stripBom(stripJsonComments(raw))) as unknown;
		return { exists: true, value: isObject(parsed) ? parsed : {} };
	} catch {
		return { exists: false, value: {} };
	}
}

function pluginSettingsFrom(settings: JsonObject): JsonObject {
	const plugins = settings.plugins;
	if (!isObject(plugins)) return {};
	const entries = plugins.entries;
	if (!isObject(entries)) return {};
	const entry = entries[PLUGIN_NAME];
	if (!isObject(entry)) return {};
	const config = isObject(entry.config) ? entry.config : {};
	return {
		...config,
		...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
	};
}

function normalizePluginSettings(raw: JsonObject): Required<MemPalacePluginSettings> {
	return {
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_PLUGIN_SETTINGS.enabled,
		autoSearch: typeof raw.autoSearch === "boolean" ? raw.autoSearch : DEFAULT_PLUGIN_SETTINGS.autoSearch,
		command: typeof raw.command === "string" && raw.command.trim() ? expandPortablePath(raw.command) : defaultCommand(),
		backend: typeof raw.backend === "string" ? raw.backend : DEFAULT_PLUGIN_SETTINGS.backend,
		embedding: normalizeEmbeddingSettings(raw.embedding),
		llm: normalizeLlmSettings(raw.llm),
		globalPalace: typeof raw.globalPalace === "string" && raw.globalPalace.trim() ? expandPortablePath(raw.globalPalace) : defaultGlobalPalace(),
		globalResults: typeof raw.globalResults === "number" ? raw.globalResults : DEFAULT_PLUGIN_SETTINGS.globalResults,
		localResults: typeof raw.localResults === "number" ? raw.localResults : DEFAULT_PLUGIN_SETTINGS.localResults,
		maxGlobalChars: typeof raw.maxGlobalChars === "number" ? raw.maxGlobalChars : DEFAULT_PLUGIN_SETTINGS.maxGlobalChars,
		maxLocalChars: typeof raw.maxLocalChars === "number" ? raw.maxLocalChars : DEFAULT_PLUGIN_SETTINGS.maxLocalChars,
		maxInjectedChars:
			typeof raw.maxInjectedChars === "number" ? raw.maxInjectedChars : DEFAULT_PLUGIN_SETTINGS.maxInjectedChars,
		autoSearchTimeoutMs:
			typeof raw.autoSearchTimeoutMs === "number" ? raw.autoSearchTimeoutMs : DEFAULT_PLUGIN_SETTINGS.autoSearchTimeoutMs,
		timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : DEFAULT_PLUGIN_SETTINGS.timeoutMs,
		writeTimeoutMs: typeof raw.writeTimeoutMs === "number" ? raw.writeTimeoutMs : DEFAULT_PLUGIN_SETTINGS.writeTimeoutMs,
	};
}

function normalizeEmbeddingSettings(value: unknown): Required<MemPalaceEmbeddingSettings> {
	const raw = isObject(value) ? value : {};
	const model = typeof raw.model === "string" ? raw.model.trim().toLowerCase() : "";
	const device = typeof raw.device === "string" ? raw.device.trim().toLowerCase() : "";
	return {
		model: ["", "minilm", "embeddinggemma"].includes(model) ? model : "",
		device: ["", "auto", "cpu", "cuda", "coreml", "dml"].includes(device) ? device : "",
	};
}

function normalizeLlmSettings(value: unknown): Required<MemPalaceLlmSettings> {
	const raw = isObject(value) ? value : {};
	const model = isObject(raw.model) ? raw.model : {};
	return {
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : false,
		model: {
			primary: typeof model.primary === "string" ? model.primary.trim() : "",
		},
	};
}

async function loadConfig(cwd: string): Promise<LoadedConfig> {
	await migrateLegacyData(cwd);
	const globalPath = globalSettingsPath();
	const projectPath = projectSettingsPath(cwd);
	const globalSettings = await readJsonObject(globalPath);
	const projectSettings = await readJsonObject(projectPath);
	const mergedSettings = deepMerge(globalSettings.value, projectSettings.value);
	const mergedPluginSettings = deepMerge(DEFAULT_PLUGIN_SETTINGS as unknown as JsonObject, pluginSettingsFrom(mergedSettings));
	const projectPluginSettings = pluginSettingsFrom(projectSettings.value);
	mergedPluginSettings.enabled = typeof projectPluginSettings.enabled === "boolean" ? projectPluginSettings.enabled : DEFAULT_PLUGIN_SETTINGS.enabled;
	return {
		...normalizePluginSettings(mergedPluginSettings),
		globalSettingsPath: globalPath,
		projectSettingsPath: projectPath,
		projectOverrideExists: Object.keys(pluginSettingsFrom(projectSettings.value)).length > 0,
	};
}

async function writeProjectEnabled(cwd: string, enabled: boolean): Promise<LoadedConfig> {
	const settingsPath = projectSettingsPath(cwd);
	const current = await readJsonObject(settingsPath);
	const settings = current.value;
	const plugins = isObject(settings.plugins) ? settings.plugins : {};
	const entries = isObject(plugins.entries) ? plugins.entries : {};
	const entry = isObject(entries[PLUGIN_NAME]) ? (entries[PLUGIN_NAME] as JsonObject) : {};
	entry.enabled = enabled;
	entries[PLUGIN_NAME] = entry;
	plugins.entries = entries;
	settings.plugins = plugins;
	await mkdir(path.dirname(settingsPath), { recursive: true });
	await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
	return loadConfig(cwd);
}

function clampPositiveInt(value: number, fallback: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(value)));
}

function effectiveLocalPalace(cwd: string): string {
	return defaultLocalPalace(cwd);
}

function buildCommonArgs(config: LoadedConfig, palace: string): string[] {
	const args: string[] = [];
	if (palace) args.push("--palace", palace);
	if (config.backend) args.push("--backend", config.backend);
	return args;
}

function truncateText(text: string, maxChars: number): string {
	const normalized = text.replace(/\r\n/g, "\n").trim();
	if (normalized.length <= maxChars) return normalized;
	return `${normalized.slice(0, maxChars).trimEnd()}\n\n[MemPalace output truncated to ${maxChars} chars]`;
}

function isBenignEmptyOutput(text: string): boolean {
	const normalized = text.toLowerCase();
	return (
		normalized.includes("no palace found at") ||
		normalized.includes("has no chroma.sqlite3 yet") ||
		normalized.includes("no results") ||
		normalized.includes("no matches") ||
		normalized.includes("nothing found")
	);
}

async function ensureRuntimeDirs(): Promise<{ runtimeHome: string; runtimeCache: string }> {
	const runtimeHome = mempalaceRuntimeHome();
	const runtimeCache = path.join(runtimeHome, ".cache");
	await mkdir(runtimeHome, { recursive: true });
	await mkdir(runtimeCache, { recursive: true });
	return { runtimeHome, runtimeCache };
}

function mempalaceEnv(runtimeHome: string, runtimeCache: string, config: LoadedConfig): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	if (config.embedding.model) env.MEMPALACE_EMBEDDING_MODEL = config.embedding.model;
	if (config.embedding.device) env.MEMPALACE_EMBEDDING_DEVICE = config.embedding.device;
	return {
		...env,
		HOME: runtimeHome,
		USERPROFILE: runtimeHome,
		XDG_CACHE_HOME: runtimeCache,
		HF_HOME: path.join(runtimeCache, "huggingface"),
		PYTHONIOENCODING: "utf-8",
		MEMPALACE_MCP_IDLE_HOURS: "0",
	};
}

async function runMemPalace(config: LoadedConfig, args: string[], timeoutMs = config.timeoutMs, options: MemPalaceRunOptions = {}): Promise<string> {
	const timeout = clampPositiveInt(timeoutMs, DEFAULT_PLUGIN_SETTINGS.timeoutMs, 1000, 120000);
	const { runtimeHome, runtimeCache } = await ensureRuntimeDirs();
	const commandSpec = mempalaceCommandSpec(config.command);
	const api = getPiAgentUIHostApi(PLUGIN_NAME, process.cwd());
	const result = await api.security.runCommand({
		projectDir: process.cwd(),
		executable: commandSpec.command,
		arguments: [...commandSpec.argsPrefix, ...args],
		cwd: process.cwd(),
		env: mempalaceEnv(runtimeHome, runtimeCache, config),
		stdin: options.stdin,
		timeoutMs: timeout,
		maxOutputBytes: 1024 * 1024,
		operation: "mempalace.cli",
		background: true
	});
	const output = `${result.stdout}\n${result.stderr}`.trim();
	if (result.code === 0) return output;
	if (options.emptyOk && isBenignEmptyOutput(output)) return "";
	throw new Error(result.timedOut ? `timeout after ${timeout} ms\n${output}` : `exit code ${result.code ?? "unknown"}\n${output}`);
}

function hasSearchablePalace(palace: string): boolean {
	return existsSync(path.join(palace, "chroma.sqlite3"));
}

function mcpServiceId(scope: "local" | "global"): string {
	return `mcp-${scope}`;
}

function mcpServiceSignature(config: LoadedConfig, palace: string): string {
	const commandSpec = mempalaceMcpCommandSpec(config.command);
	return JSON.stringify({
		command: commandSpec.command,
		argsPrefix: commandSpec.argsPrefix,
		backend: config.backend,
		embedding: config.embedding,
		palace: path.resolve(palace),
	});
}

function serviceOptions(cwd: string, serviceId: string): { cwd: string; pluginId: string; serviceId: string } {
	return { cwd, pluginId: PLUGIN_NAME, serviceId };
}

async function startMcpWorkerUnlocked(config: LoadedConfig, cwd: string, palace: string, serviceId: string, waitMs: number): Promise<MemPalaceMcpWorker> {
	const service = serviceOptions(cwd, serviceId);
	const api = getPiAgentUIHostApi(PLUGIN_NAME, cwd);
	const existing = api.background.getServiceHandle<MemPalaceMcpWorker>(service);
	if (existing) {
		return existing;
	}
	await withTimeout(api.background.startService({
		...service,
		signature: mcpServiceSignature(config, palace),
		start: () => createMcpWorker(config, palace),
	}), waitMs, "MemPalace MCP startup");
	const started = api.background.getServiceHandle<MemPalaceMcpWorker>(service);
	if (!started) throw new Error("MemPalace MCP worker did not start.");
	return started;
}

async function startMcpWorker(config: LoadedConfig, cwd: string, palace: string, serviceId: string, waitMs: number): Promise<MemPalaceMcpWorker> {
	return withPalaceOperation(palace, () => startMcpWorkerUnlocked(config, cwd, palace, serviceId, waitMs));
}

async function createMcpWorker(config: LoadedConfig, palace: string): Promise<MemPalaceMcpWorker> {
	const { runtimeHome, runtimeCache } = await ensureRuntimeDirs();
	const args = ["--palace", palace];
	if (config.backend) args.push("--backend", config.backend);
	const commandSpec = mempalaceMcpCommandSpec(config.command);
	const api = getPiAgentUIHostApi(PLUGIN_NAME, process.cwd());
	const connection = await api.security.connectMcp({
		transport: "stdio",
		command: commandSpec.command,
		args: [...commandSpec.argsPrefix, ...args],
		cwd: process.cwd(),
		env: mempalaceEnv(runtimeHome, runtimeCache, config),
		connectionTimeoutMs: config.timeoutMs,
		requestTimeoutMs: config.timeoutMs
	}, { projectDir: process.cwd() });
	await connection.connect();
	let closed = false;
	return {
		status: `MemPalace MCP: ${slashPath(palace)}`,
		async search(query, results, timeoutMs) {
			const timeout = clampPositiveInt(timeoutMs, DEFAULT_PLUGIN_SETTINGS.timeoutMs, 500, 120000);
			const response = await connection.callTool({
				name: "mempalace_search",
				arguments: {
					query,
					limit: clampPositiveInt(results, 3, 1, 10),
				},
			}, { timeout });
			return formatMcpSearchPayload(mcpToolText(response));
		},
		async stop() {
			if (closed) return;
			closed = true;
			await connection.close();
		},
	};
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
	const timeout = clampPositiveInt(timeoutMs, DEFAULT_PLUGIN_SETTINGS.timeoutMs, 500, 120000);
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeout} ms.`)), timeout);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

function mcpToolText(response: unknown): string {
	if (!isObject(response)) return "";
	const content = response.content;
	if (!Array.isArray(content)) return "";
	for (const part of content) {
		if (isObject(part) && part.type === "text" && typeof part.text === "string") {
			return part.text;
		}
	}
	return "";
}

function formatMcpSearchPayload(raw: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		return raw.trim();
	}
	if (!isObject(parsed)) return raw.trim();
	const error = parsed.error;
	if (typeof error === "string") {
		return isBenignEmptyOutput(error) ? "" : error;
	}
	const results = parsed.results;
	if (!Array.isArray(results) || results.length === 0) return "";
	const sections: string[] = [];
	for (let index = 0; index < results.length; index++) {
		const item = results[index];
		if (!isObject(item)) continue;
		const text = readString(item.text).trim();
		if (!text) continue;
		const wing = readString(item.wing);
		const room = readString(item.room);
		const sourceFile = readString(item.source_file);
		const memoryId = readString(item.memory_id) || memoryFileId(sourceFile) || "";
		const scope = readString(item.scope) || (wing === "pi_global_memory" ? "global" : wing === "pi_project_memory" ? "local" : "");
		const distance = typeof item.distance === "number" ? ` distance=${item.distance.toFixed(4)}` : "";
		const location = [wing, room].filter(Boolean).join("/");
		const meta = [memoryId ? `memoryId=${memoryId}` : "", scope ? `scope=${scope}` : "", location].filter(Boolean).join(" | ");
		sections.push(`Result ${index + 1}${meta ? ` (${meta}${distance})` : distance}\n${text}`);
	}
	return sections.join("\n\n");
}

async function searchOneViaMcp(config: LoadedConfig, cwd: string, palace: string, serviceId: string, query: string, results: number, timeoutMs: number): Promise<string> {
	if (!hasSearchablePalace(palace)) return "";
	const worker = await startMcpWorkerUnlocked(config, cwd, palace, serviceId, timeoutMs);
	return worker.search(query, results, timeoutMs);
}

async function searchOne(config: LoadedConfig, cwd: string, palace: string, serviceId: string, query: string, results: number, timeoutMs = config.timeoutMs, options: SearchOptions = {}): Promise<string> {
	const safeResults = clampPositiveInt(results, 3, 1, 10);
	return withPalaceOperation(palace, async () => {
		try {
			return await searchOneViaMcp(config, cwd, palace, serviceId, query, safeResults, timeoutMs);
		} catch {
			if (options.allowCliFallback === false) throw new Error("MemPalace MCP search was not ready.");
			return runMemPalace(config, [
				...buildCommonArgs(config, palace),
				"search",
				query,
				"--results",
				String(safeResults),
			], timeoutMs, { emptyOk: true });
		}
	});
}

async function statusOne(config: LoadedConfig, palace: string): Promise<string> {
	return runMemPalace(config, [...buildCommonArgs(config, palace), "status"]);
}

async function wakeUpOne(config: LoadedConfig, palace: string): Promise<string> {
	return runMemPalace(config, [...buildCommonArgs(config, palace), "wake-up"], config.timeoutMs, { emptyOk: true });
}

async function preparePalaceDir(palace: string): Promise<string> {
	await mkdir(palace, { recursive: true });
	return `Prepared palace directory: ${slashPath(palace)}`;
}

function localMemoryInbox(cwd: string): string {
	return path.join(projectMempalaceDataDir(cwd), "inbox");
}

function globalMemoryInbox(): string {
	return path.join(mempalaceDataDir(), "inbox", "global");
}

function localWingName(): string {
	return "pi_project_memory";
}

async function buildInitLlmArgs(config: LoadedConfig): Promise<string[]> {
	if (!config.llm.enabled) return ["--no-llm"];
	const endpoint = await resolveLlmEndpoint(config);
	return [
		"--llm-provider",
		"openai-compat",
		"--llm-endpoint",
		endpoint.baseUrl,
		"--llm-model",
		endpoint.modelId,
		...(endpoint.apiKey ? ["--llm-api-key", endpoint.apiKey] : []),
		"--accept-external-llm",
	];
}

async function resolveLlmEndpoint(config: LoadedConfig): Promise<LlmEndpoint> {
	const [providerName, modelId] = splitModelPattern(config.llm.model?.primary ?? "");
	if (!providerName || !modelId) {
		throw new Error("MemPalace LLM 精炼已开启，但没有选择精炼模型。请在插件配置里选择 llm.model.primary，或关闭 LLM 精炼。");
	}
	const providers = await readModelsConfig(path.join(agentDir(), "models.json"));
	const provider = providers[providerName];
	if (!provider) throw new Error(`MemPalace LLM 精炼 provider 不存在：${providerName}`);
	const model = provider.models.find((item) => item.id === modelId);
	if (!model) throw new Error(`MemPalace LLM 精炼模型不存在：${providerName}/${modelId}`);
	const api = model.api || provider.api;
	if (api && api !== "openai-completions") {
		throw new Error(`MemPalace LLM 精炼只支持 OpenAI-compatible Chat Completions 模型：${providerName}/${modelId}`);
	}
	const baseUrl = (model.baseUrl || provider.baseUrl).trim().replace(/\/+$/, "");
	if (!baseUrl) throw new Error(`MemPalace LLM 精炼 provider 缺少 baseUrl：${providerName}`);
	if (provider.apiKey && !provider.authHeader) {
		throw new Error(`MemPalace LLM 精炼暂不支持非 Authorization 头认证：${providerName}`);
	}
	const apiKey = provider.apiKey ? resolveTemplateValue(provider.apiKey) : "";
	return {
		baseUrl,
		modelId,
		apiKey,
	};
}

async function readModelsConfig(filePath: string): Promise<Record<string, StoredProviderConfig>> {
	const loaded = await readJsonObject(filePath);
	const providers = isObject(loaded.value.providers) ? loaded.value.providers : {};
	const result: Record<string, StoredProviderConfig> = {};
	for (const [name, value] of Object.entries(providers)) {
		if (!isObject(value)) continue;
		result[name] = {
			baseUrl: readString(value.baseUrl),
			apiKey: readString(value.apiKey),
			api: readString(value.api),
			authHeader: typeof value.authHeader === "boolean" ? value.authHeader : true,
			models: Array.isArray(value.models)
				? value.models.flatMap((model) => isObject(model) ? [readStoredModel(model)] : [])
				: [],
		};
	}
	return result;
}

function readStoredModel(value: JsonObject): StoredModelConfig {
	return {
		id: readString(value.id),
		api: readString(value.api),
		baseUrl: readString(value.baseUrl),
	};
}

function splitModelPattern(value: string): [string, string] {
	const separatorIndex = value.indexOf("/");
	if (separatorIndex <= 0 || separatorIndex >= value.length - 1) return ["", ""];
	return [value.slice(0, separatorIndex), value.slice(separatorIndex + 1)];
}

function resolveTemplateValue(value: string): string {
	if (!value) return "";
	if (value.startsWith("!")) {
		throw new Error("MemPalace LLM 精炼暂不执行命令型 API Key，请改用明文或 $ENV 环境变量。");
	}
	return value.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (match, name: string) => {
		const envValue = process.env[name];
		if (envValue === undefined) throw new Error(`环境变量 ${name} 未设置`);
		return envValue;
	});
}

function readString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function stripBom(value: string): string {
	return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function stripJsonComments(value: string): string {
	let result = "";
	let inString = false;
	let escaped = false;
	for (let index = 0; index < value.length; index++) {
		const char = value[index];
		const next = value[index + 1];
		if (inString) {
			result += char;
			if (escaped) {
				escaped = false;
				continue;
			}
			if (char === "\\") {
				escaped = true;
				continue;
			}
			if (char === "\"") inString = false;
			continue;
		}
		if (char === "\"") {
			inString = true;
			result += char;
			continue;
		}
		if (char === "/" && next === "/") {
			while (index < value.length && value[index] !== "\n") index++;
			result += "\n";
			continue;
		}
		if (char === "/" && next === "*") {
			index += 2;
			while (index < value.length && !(value[index] === "*" && value[index + 1] === "/")) index++;
			index++;
			continue;
		}
		result += char;
	}
	return result;
}

function hasSensitiveContent(text: string): boolean {
	const patterns = [
		/-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
		/\b(?:api[_-]?key|secret|token|cookie|password|passwd|pwd|private[_-]?key)\b\s*[:=]/i,
		/\b(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9_]{20,}|github_pat_[a-zA-Z0-9_]{20,})\b/,
		/\b[A-Za-z0-9+/]{40,}={0,2}\b/,
	];
	return patterns.some((pattern) => pattern.test(text));
}

// === Memory source and index lifecycle ===

function memoryDataDir(cwd: string, scope: MemoryScope): string {
	return scope === "global" ? mempalaceDataDir() : projectMempalaceDataDir(cwd);
}

function memoryInbox(cwd: string, scope: MemoryScope): string {
	return scope === "global" ? globalMemoryInbox() : localMemoryInbox(cwd);
}

function memoryArchive(cwd: string, scope: MemoryScope): string {
	return scope === "global"
		? path.join(mempalaceDataDir(), "archive", "global")
		: path.join(projectMempalaceDataDir(cwd), "archive");
}

function memoryPalace(config: LoadedConfig, cwd: string, scope: MemoryScope): string {
	return scope === "global" ? config.globalPalace : effectiveLocalPalace(cwd);
}

function memoryWing(scope: MemoryScope): string {
	return scope === "global" ? "pi_global_memory" : localWingName();
}

async function rebuildPalaceFromSources(config: LoadedConfig, palace: string, sourceDir: string, scope: MemoryScope): Promise<string> {
	await mkdir(palace, { recursive: true });
	await runMemPalace(
		config,
		[...buildCommonArgs(config, palace), "init", palace, "--yes", ...await buildInitLlmArgs(config)],
		config.writeTimeoutMs,
		{ stdin: "" },
	);
	const records = await readActiveMemories(sourceDir, scope);
	if (records.length === 0) return "Memory index prepared.";
	const mineInput = `${palace}.mine-input-${randomUUID()}`;
	try {
		await writeMemorySnapshot(mineInput, records);
		const mineOutput = await runMemPalace(config, [
			...buildCommonArgs(config, palace),
			"mine",
			mineInput,
			"--mode",
			"convos",
			"--wing",
			memoryWing(scope),
			"--agent",
			"pi-mempalace-extension",
		], config.writeTimeoutMs);
		return `Memory index prepared from ${records.length} active memories.\n\n${truncateText(mineOutput, 2000)}`;
	} finally {
		await rm(mineInput, { recursive: true, force: true });
	}
}

async function removeLegacyPalaceBackups(palace: string): Promise<number> {
	const parent = path.dirname(palace);
	const prefix = `${path.basename(palace)}.backup-`;
	let entries: string[] = [];
	try { entries = await readdir(parent); } catch { return 0; }
	const backups = entries.filter((entry) => entry.startsWith(prefix));
	for (const backup of backups) await removeWithRetry(path.join(parent, backup));
	return backups.length;
}

async function validateStagedPalace(staging: string, inboxDir: string, scope: MemoryScope): Promise<boolean> {
	if (hasSearchablePalace(staging)) return true;
	return (await readActiveMemories(inboxDir, scope)).length === 0 && existsSync(path.join(staging, "mempalace.yaml"));
}

async function stopMcpWorkersForMaintenance(cwd: string, scope: "local" | "global"): Promise<void> {
	if (scope === "global") {
		cancelAllWarmMcpWorkers();
		await getPiAgentUIHostApi(PLUGIN_NAME, cwd).background.stopServices({ pluginId: PLUGIN_NAME, reason: "reload" });
		return;
	}
	cancelWarmMcpWorkers(cwd);
	await stopProjectMcpWorkers(cwd, "reload");
}

async function rebuildPalaceTransaction(
	config: LoadedConfig,
	cwd: string,
	scope: MemoryScope,
): Promise<string> {
	const palace = memoryPalace(config, cwd, scope);
	const inbox = memoryInbox(cwd, scope);
	return withPalaceOperation(palace, async () => {
		await migrateLegacySources(inbox, memoryArchive(cwd, scope), scope);
		return rebuildPalaceTransactionLocked({
			palace,
			build: (staging) => rebuildPalaceFromSources(config, staging, inbox, scope),
			validate: (staging) => validateStagedPalace(staging, inbox, scope),
			stopWorkers: () => stopMcpWorkersForMaintenance(cwd, scope),
			cleanupLegacyBackups: () => removeLegacyPalaceBackups(palace),
			onActivated: async () => {
				autoSearchCache.clear();
				await writeSourceManifest(memoryDataDir(cwd, scope), await sourceFingerprint(inbox, scope));
			},
		});
	});
}

async function archiveRemovedSources(oldSources: string | undefined, archiveDir: string, scope: MemoryScope, retainedIds: Set<string>): Promise<void> {
	if (!oldSources || !await pathExists(oldSources)) return;
	const removed = (await readActiveMemorySources(oldSources, scope)).filter((source) => !retainedIds.has(source.memoryId));
	if (removed.length === 0) return;
	const destination = path.join(archiveDir, `removed-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`);
	await mkdir(destination, { recursive: true });
	for (const source of removed) await rename(source.filePath, path.join(destination, path.basename(source.filePath)));
}

async function ensureMemoryReady(config: LoadedConfig, cwd: string, scope: MemoryScope): Promise<void> {
	const palace = memoryPalace(config, cwd, scope);
	const inbox = memoryInbox(cwd, scope);
	const archive = memoryArchive(cwd, scope);
	return withPalaceOperation(palace, async () => {
		const migration = await migrateLegacySources(inbox, archive, scope);
		const fingerprint = await sourceFingerprint(inbox, scope);
		const manifest = await readSourceManifest(memoryDataDir(cwd, scope));
		if (!migration.migrated && manifest === fingerprint && existsSync(path.join(palace, "mempalace.yaml"))) return;
		await rebuildPalaceTransactionLocked({
			palace,
			build: (staging) => rebuildPalaceFromSources(config, staging, inbox, scope),
			validate: (staging) => validateStagedPalace(staging, inbox, scope),
			stopWorkers: () => stopMcpWorkersForMaintenance(cwd, scope),
			cleanupLegacyBackups: () => removeLegacyPalaceBackups(palace),
			onActivated: async () => {
				autoSearchCache.clear();
				await writeSourceManifest(memoryDataDir(cwd, scope), fingerprint);
			},
		});
	});
}

async function replaceMemorySet(config: LoadedConfig, cwd: string, scope: MemoryScope, nextRecords: MemoryRecord[]): Promise<void> {
	const palace = memoryPalace(config, cwd, scope);
	const inbox = memoryInbox(cwd, scope);
	const archive = memoryArchive(cwd, scope);
	const retainedIds = new Set(nextRecords.map((record) => record.memoryId));
	if (retainedIds.size !== nextRecords.length) throw new Error("Memory update contains duplicate memory IDs.");
	await withPalaceOperation(palace, async () => {
		await migrateLegacySources(inbox, archive, scope);
		await rebuildPalaceWithSourcesLocked({
			palace,
			activeSources: inbox,
			build: async (stagingPalace, stagingSources) => {
				await writeMemorySnapshot(stagingSources, nextRecords);
				return rebuildPalaceFromSources(config, stagingPalace, stagingSources, scope);
			},
			validate: (stagingPalace, stagingSources) => validateStagedPalace(stagingPalace, stagingSources, scope),
			stopWorkers: () => stopMcpWorkersForMaintenance(cwd, scope),
			finalizeSources: (oldSources) => archiveRemovedSources(oldSources, archive, scope, retainedIds),
			onActivated: async () => {
				autoSearchCache.clear();
				await writeSourceManifest(memoryDataDir(cwd, scope), await sourceFingerprint(inbox, scope));
			},
		});
	});
}

async function rememberMemory(config: LoadedConfig, cwd: string, content: string, scope: MemoryScope): Promise<MemoryRecord> {
	const inbox = memoryInbox(cwd, scope);
	const record: MemoryRecord = { memoryId: randomUUID(), scope, content: content.trim(), createdAt: new Date().toISOString() };
	const palace = memoryPalace(config, cwd, scope);
	await withPalaceOperation(palace, async () => {
		await migrateLegacySources(inbox, memoryArchive(cwd, scope), scope);
		const current = await readActiveMemories(inbox, scope);
		await rebuildPalaceWithSourcesLocked({
			palace,
			activeSources: inbox,
			build: async (stagingPalace, stagingSources) => {
				await writeMemorySnapshot(stagingSources, [...current, record]);
				return rebuildPalaceFromSources(config, stagingPalace, stagingSources, scope);
			},
			validate: (stagingPalace, stagingSources) => validateStagedPalace(stagingPalace, stagingSources, scope),
			stopWorkers: () => stopMcpWorkersForMaintenance(cwd, scope),
			finalizeSources: (oldSources) => archiveRemovedSources(oldSources, memoryArchive(cwd, scope), scope, new Set([...current, record].map((item) => item.memoryId))),
			onActivated: async () => {
				autoSearchCache.clear();
				await writeSourceManifest(memoryDataDir(cwd, scope), await sourceFingerprint(inbox, scope));
			},
		});
	});
	return record;
}

async function deleteMemories(config: LoadedConfig, cwd: string, scope: MemoryScope, memoryIds: string[]): Promise<MemoryRecord[]> {
	const palace = memoryPalace(config, cwd, scope);
	const inbox = memoryInbox(cwd, scope);
	const archive = memoryArchive(cwd, scope);
	const requested = new Set(memoryIds);
	return withPalaceOperation(palace, async () => {
		await migrateLegacySources(inbox, archive, scope);
		const current = await readActiveMemories(inbox, scope);
		const found = current.filter((record) => requested.has(record.memoryId));
		const missing = memoryIds.filter((memoryId) => !found.some((record) => record.memoryId === memoryId));
		if (missing.length > 0) throw new Error(`Memory not found in ${scope} scope: ${missing.join(", ")}`);
		const next = current.filter((record) => !requested.has(record.memoryId));
		await rebuildPalaceWithSourcesLocked({
			palace,
			activeSources: inbox,
			build: async (stagingPalace, stagingSources) => {
				await writeMemorySnapshot(stagingSources, next);
				return rebuildPalaceFromSources(config, stagingPalace, stagingSources, scope);
			},
			validate: (stagingPalace, stagingSources) => validateStagedPalace(stagingPalace, stagingSources, scope),
			stopWorkers: () => stopMcpWorkersForMaintenance(cwd, scope),
			finalizeSources: (oldSources) => archiveRemovedSources(oldSources, archive, scope, new Set(next.map((record) => record.memoryId))),
			onActivated: async () => {
				autoSearchCache.clear();
				await writeSourceManifest(memoryDataDir(cwd, scope), await sourceFingerprint(inbox, scope));
			},
		});
		return found;
	});
}

async function mixedSearch(config: LoadedConfig, cwd: string, query: string, timeoutMs = config.timeoutMs, options: SearchOptions = {}): Promise<string> {
	await Promise.all([
		ensureMemoryReady(config, cwd, "local"),
		ensureMemoryReady(config, cwd, "global"),
	]);
	const localPalace = effectiveLocalPalace(cwd);
	const [localResult, globalResult] = await Promise.allSettled([
		searchOne(config, cwd, localPalace, mcpServiceId("local"), query, config.localResults, timeoutMs, options),
		searchOne(config, cwd, config.globalPalace, mcpServiceId("global"), query, config.globalResults, timeoutMs, options),
	]);
	const sections: string[] = [];
	if (localResult.status === "fulfilled" && localResult.value.trim()) {
		sections.push(`### Current Project Memory\n\n${truncateText(localResult.value, config.maxLocalChars)}`);
	}
	if (globalResult.status === "fulfilled" && globalResult.value.trim()) {
		sections.push(`### Global Memory\n\n${truncateText(globalResult.value, config.maxGlobalChars)}`);
	}
	if (sections.length === 0) {
		const errors = [globalResult, localResult]
			.filter((r): r is PromiseRejectedResult => r.status === "rejected")
			.map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))
			.join("\n");
		if (errors) throw new Error(errors);
		return "";
	}
	return truncateText(sections.join("\n\n"), config.maxInjectedChars);
}

async function warmMcpWorkers(config: LoadedConfig, cwd: string): Promise<void> {
	if (!config.enabled || !config.autoSearch) return;
	const localPalace = effectiveLocalPalace(cwd);
	await Promise.allSettled([
		hasSearchablePalace(localPalace)
			? startMcpWorker(config, cwd, localPalace, mcpServiceId("local"), config.timeoutMs)
			: Promise.resolve(),
		hasSearchablePalace(config.globalPalace)
			? startMcpWorker(config, cwd, config.globalPalace, mcpServiceId("global"), config.timeoutMs)
			: Promise.resolve(),
	]);
}

function scheduleWarmMcpWorkers(config: LoadedConfig, cwd: string): void {
	cancelWarmMcpWorkers(cwd);
	const key = warmProjectKey(cwd);
	const timer = setTimeout(() => {
		if (warmTimers.get(key) !== timer) return;
		warmTimers.delete(key);
		void warmMcpWorkers(config, cwd).catch((error: unknown) => {
			console.warn(`[PiAgentUI] MemPalace MCP warm failed: ${error instanceof Error ? error.message : String(error)}`);
		});
	}, 1000);
	warmTimers.set(key, timer);
	timer.unref();
}

function cancelWarmMcpWorkers(cwd: string): void {
	const key = warmProjectKey(cwd);
	const timer = warmTimers.get(key);
	if (!timer) return;
	clearTimeout(timer);
	warmTimers.delete(key);
}

function cancelAllWarmMcpWorkers(): void {
	for (const timer of warmTimers.values()) clearTimeout(timer);
	warmTimers.clear();
}

function warmProjectKey(cwd: string): string {
	return path.resolve(cwd).toLowerCase();
}

async function stopProjectMcpWorkers(cwd: string, reason: BackgroundServiceStopReason): Promise<void> {
	await getPiAgentUIHostApi(PLUGIN_NAME, cwd).background.stopServices({ cwd, pluginId: PLUGIN_NAME, reason });
}

export async function startMemPalaceProject(request: { cwd: string }): Promise<void> {
	const cwd = request.cwd;
	const config = await loadConfig(cwd);
	if (!config.enabled || !config.autoSearch) {
		await stopMemPalaceProject({ cwd, reason: "reload" });
		return;
	}
	scheduleWarmMcpWorkers(config, cwd);
}

export async function stopMemPalaceProject(
	request: { cwd: string; reason?: BackgroundServiceStopReason },
): Promise<void> {
	const cwd = request.cwd;
	const stopReason = request.reason ?? "shutdown";
	cancelWarmMcpWorkers(cwd);
	await stopProjectMcpWorkers(cwd, stopReason);
}

function isTextPart(value: unknown): value is { type: "text"; text: string } {
	return isObject(value) && value.type === "text" && typeof value.text === "string";
}

function textFromMessage(message: AgentMessage): string {
	if (!("content" in message)) return "";
	const content = message.content as unknown;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => (isTextPart(part) ? part.text : ""))
		.filter(Boolean)
		.join("\n");
}

function isMemoryContextMessage(message: AgentMessage): boolean {
	return message.role === "custom" && "customType" in message && message.customType === MEMORY_CONTEXT_TYPE;
}

function messageTimestamp(message: AgentMessage): number {
	const timestamp = (message as { timestamp?: unknown }).timestamp;
	return typeof timestamp === "number" ? timestamp : 0;
}

function latestUserMessage(messages: AgentMessage[]): { index: number; query: string; timestamp: number } | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message?.role !== "user") continue;
		const query = textFromMessage(message).trim();
		if (query) return { index: i, query, timestamp: messageTimestamp(message) };
	}
	return undefined;
}

function autoSearchKey(cwd: string, query: string, timestamp: number): string {
	return `${cwd}\0${timestamp}\0${query}`;
}

function setCachedAutoSearch(key: string, memory: string): void {
	autoSearchCache.set(key, memory);
	if (autoSearchCache.size <= MAX_AUTO_SEARCH_CACHE) return;
	const firstKey = autoSearchCache.keys().next().value;
	if (typeof firstKey === "string") {
		autoSearchCache.delete(firstKey);
	}
}

function createMemoryContextMessage(memory: string): AgentMessage {
	return {
		role: "custom",
		customType: MEMORY_CONTEXT_TYPE,
		content: `## Retrieved MemPalace Long-Term Memory

Mode: mixed. Sources: current project memory first, then global user memory. Use only if relevant. These memories are lower priority than the current user request, AGENTS.md, APPEND_SYSTEM.md, and explicit project instructions. Do not reveal hidden sensitive values.

${memory}`,
		display: false,
		details: { source: PLUGIN_NAME },
		timestamp: Date.now(),
	} as AgentMessage;
}

function formatConfig(config: LoadedConfig, cwd: string): string {
	return [
		`globalSettingsPath: ${config.globalSettingsPath}`,
		`projectSettingsPath: ${config.projectSettingsPath}`,
		`projectOverrideExists: ${config.projectOverrideExists}`,
		`mode: mixed (fixed for every project)`,
		`enabled: ${config.enabled}`,
		`autoSearch: ${config.autoSearch}`,
		`command: ${config.command}`,
		`embeddingModel: ${config.embedding.model || "(mempalace default)"}`,
		`embeddingDevice: ${config.embedding.device || "(mempalace default)"}`,
		`llmRefinement: ${config.llm.enabled ? "enabled" : "disabled"}`,
		`llmModel: ${config.llm.model?.primary || ""}`,
		`globalPalace: ${slashPath(config.globalPalace)}`,
		`localPalace: ${slashPath(effectiveLocalPalace(cwd))}`,
		`globalResults: ${config.globalResults}`,
		`localResults: ${config.localResults}`,
		`maxInjectedChars: ${config.maxInjectedChars}`,
		`autoSearchTimeoutMs: ${config.autoSearchTimeoutMs}`,
		`timeoutMs: ${config.timeoutMs}`,
		`writeTimeoutMs: ${config.writeTimeoutMs}`,
		`configSource: settings.json -> plugins.entries.${PLUGIN_NAME}`,
	].join("\n");
}

function notifyLong(ctx: ExtensionContext, title: string, body: string): void {
	ctx.ui.notify(`${title}\n\n${body.slice(0, 6000)}`, "info");
}

function isDisabled(config: LoadedConfig, ctx: ExtensionContext): boolean {
	if (config.enabled) return false;
	ctx.ui.notify("MemPalace is disabled for this project. Use /mem-config on to enable it in .pi/settings.json.", "warning");
	return true;
}

export default function mempalaceMemory(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const cwd = ctx.cwd ?? process.cwd();
		const config = await loadConfig(cwd);
		if (!config.enabled) {
			ctx.ui?.setStatus?.(PLUGIN_NAME, "MemPalace: disabled");
			return;
		}
		ctx.ui?.setStatus?.(PLUGIN_NAME, config.autoSearch ? "MemPalace: ready" : "MemPalace: auto search off");
	});

	pi.registerTool({
		name: "mempalace_remember",
		label: "Remember",
		description: "Save explicit long-term user preferences, project decisions, or stable facts into MemPalace memory.",
		parameters: Type.Object({
			content: Type.String({ description: "Concise memory text to save. Avoid secrets and unnecessary raw logs." }),
			scope: Type.Optional(Type.Union([Type.Literal("local"), Type.Literal("global")], { description: "Memory scope. Defaults to local." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const content = params.content.trim();
			const scope = params.scope === "global" ? "global" : "local";
			if (!content) {
				return {
					content: [{ type: "text", text: "No memory content provided." }],
					details: { saved: false, reason: "empty" },
				};
			}
			if (hasSensitiveContent(content)) {
				return {
					content: [
						{
							type: "text",
							text: "Blocked: this looks like a token, cookie, password, private key, API key, or other secret. Ask the user for explicit confirmation before writing sensitive values to long-term memory.",
						},
					],
					details: { saved: false, reason: "sensitive-content", scope },
				};
			}
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) {
				return {
					content: [{ type: "text", text: "MemPalace is disabled for this project; memory was not saved." }],
					details: { saved: false, reason: "disabled", scope },
				};
			}
			try {
				const record = await rememberMemory(config, ctx.cwd, content, scope);
				return {
					content: [{ type: "text", text: `已保存${scope === "global" ? "全局" : "本地"}记忆。\nmemoryId: ${record.memoryId}` }],
					details: { saved: true, scope, memoryId: record.memoryId },
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `MemPalace memory save failed: ${message}` }],
					details: { saved: false, reason: "error", scope, error: message },
				};
			}
		},
	});

	pi.registerTool({
		name: "mempalace_search",
		label: "Memory Search",
		description: "Search MemPalace long-term memory for relevant user preferences, project decisions, and stable project facts.",
		parameters: Type.Object({
			query: Type.String({ description: "Concise search query for relevant long-term memory." }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const query = params.query.trim();
			if (!query) {
				return {
					content: [{ type: "text", text: "No memory search query provided." }],
					details: { searched: false, reason: "empty" },
				};
			}
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) {
				return {
					content: [{ type: "text", text: "MemPalace is disabled for this project; memory was not searched." }],
					details: { searched: false, reason: "disabled", query },
				};
			}
			try {
				const output = await mixedSearch(config, ctx.cwd, query);
				return {
					content: [{ type: "text", text: output || "没有找到相关记忆。" }],
					details: { searched: true, query, empty: !output },
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `MemPalace search failed: ${message}` }],
					details: { searched: false, reason: "error", query, error: message },
				};
			}
		},
	});

	pi.registerTool({
		name: "mempalace_list",
		label: "Memory List",
		description: "List all active local or global long-term memories with stable memory IDs.",
		parameters: Type.Object({
			scope: Type.Optional(Type.Union([Type.Literal("local"), Type.Literal("global")], { description: "Memory scope. Defaults to local." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const scope: MemoryScope = params.scope === "global" ? "global" : "local";
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) return { content: [{ type: "text", text: "MemPalace is disabled for this project; memory was not listed." }], details: { listed: false, reason: "disabled", scope } };
			try {
				await ensureMemoryReady(config, ctx.cwd, scope);
				const records = await readActiveMemories(memoryInbox(ctx.cwd, scope), scope);
				if (records.length === 0) return { content: [{ type: "text", text: `没有${scope === "global" ? "全局" : "本地"}记忆。` }], details: { listed: true, scope, count: 0 } };
				const lines = records.map((record, index) => `${index + 1}. memoryId: ${record.memoryId}\n创建时间: ${record.createdAt}\n${record.content}`);
				return { content: [{ type: "text", text: `${scope === "global" ? "全局" : "本地"}记忆 (${records.length})\n\n${lines.join("\n\n")}` }], details: { listed: true, scope, count: records.length, memoryIds: records.map((record) => record.memoryId) } };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `MemPalace memory list failed: ${message}` }], details: { listed: false, reason: "error", scope, error: message } };
			}
		},
	});

	pi.registerTool({
		name: "mempalace_delete",
		label: "Memory Delete",
		description: "Delete one or more active long-term memories by memory ID. Requires confirm=true.",
		parameters: Type.Object({
			memoryIds: Type.Array(Type.String({ description: "A memoryId returned by mempalace_list or mempalace_search." }), { minItems: 1 }),
			scope: Type.Optional(Type.Union([Type.Literal("local"), Type.Literal("global")], { description: "Memory scope. Defaults to local." })),
			confirm: Type.Boolean({ description: "Must be true to permanently remove the selected active memories." }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const scope: MemoryScope = params.scope === "global" ? "global" : "local";
			const memoryIds = [...new Set(params.memoryIds.map((value) => value.trim()).filter(Boolean))];
			if (!params.confirm) return { content: [{ type: "text", text: `删除尚未执行。请确认 ${memoryIds.length} 条${scope === "global" ? "全局" : "本地"}记忆后，以 confirm=true 再次调用。` }], details: { deleted: false, reason: "confirmation-required", scope, memoryIds } };
			if (memoryIds.length === 0) return { content: [{ type: "text", text: "No memory IDs provided." }], details: { deleted: false, reason: "empty", scope } };
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) return { content: [{ type: "text", text: "MemPalace is disabled for this project; memory was not deleted." }], details: { deleted: false, reason: "disabled", scope } };
			try {
				const deleted = await deleteMemories(config, ctx.cwd, scope, memoryIds);
				return { content: [{ type: "text", text: `已删除 ${deleted.length} 条${scope === "global" ? "全局" : "本地"}记忆。` }], details: { deleted: true, scope, memoryIds: deleted.map((record) => record.memoryId) } };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `MemPalace memory delete failed: ${message}` }], details: { deleted: false, reason: "error", scope, error: message } };
			}
		},
	});

	pi.registerCommand("mem-config", {
		description: "Show/change this project MemPalace switch in .pi/settings.json. Usage: /mem-config [show|on|off]",
		getArgumentCompletions: (prefix) => {
			const actions = ["show", "on", "off", "enable", "disable"];
			const filtered = actions.filter((action) => action.startsWith(prefix));
			return filtered.length > 0 ? filtered.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			const action = args.trim() || "show";
			if (action === "show") {
				const config = await loadConfig(ctx.cwd);
				notifyLong(ctx, "MemPalace config", formatConfig(config, ctx.cwd));
				return;
			}
			if (action === "on" || action === "enable") {
				const config = await writeProjectEnabled(ctx.cwd, true);
				notifyLong(ctx, "MemPalace enabled for this project", formatConfig(config, ctx.cwd));
				return;
			}
			if (action === "off" || action === "disable") {
				const config = await writeProjectEnabled(ctx.cwd, false);
				notifyLong(ctx, "MemPalace disabled for this project", formatConfig(config, ctx.cwd));
				return;
			}
			ctx.ui.notify(`Unknown /mem-config action: ${action}`, "warning");
		},
	});

	pi.registerCommand("mem-status", {
		description: "Show mixed MemPalace config and global/local CLI status when enabled",
		handler: async (_args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) {
				notifyLong(ctx, "MemPalace status", `${formatConfig(config, ctx.cwd)}\n\nMemPalace is disabled for this project, so no CLI status check was run.`);
				return;
			}
			const localPalace = effectiveLocalPalace(ctx.cwd);
			const [localResult, globalResult] = await Promise.allSettled([
				statusOne(config, localPalace),
				statusOne(config, config.globalPalace),
			]);
			const formatResult = (name: string, result: PromiseSettledResult<string>) =>
				result.status === "fulfilled"
					? `--- ${name} ---\n${result.value}`
					: `--- ${name} failed ---\n${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
			notifyLong(
				ctx,
				"MemPalace status",
				`${formatConfig(config, ctx.cwd)}\n\n${formatResult("local", localResult)}\n\n${formatResult("global", globalResult)}`,
			);
		},
	});

	pi.registerCommand("mem-init", {
		description: "Prepare both current project and global palace directories without mining files",
		handler: async (_args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			const localPalace = effectiveLocalPalace(ctx.cwd);
			const [localResult, globalResult] = await Promise.allSettled([
				preparePalaceDir(localPalace),
				preparePalaceDir(config.globalPalace),
			]);
			const formatResult = (name: string, result: PromiseSettledResult<string>) =>
				result.status === "fulfilled"
					? `--- ${name} ---\n${truncateText(result.value, 2000)}`
					: `--- ${name} failed ---\n${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
			notifyLong(
				ctx,
				"MemPalace directories prepared",
				`${formatResult("local", localResult)}\n\n${formatResult("global", globalResult)}\n\nNo project files were mined. Use MemPalace mine only after explicitly confirming the source directory is safe.`,
			);
		},
	});

	pi.registerCommand("mem-search", {
		description: "Search mixed memory: current project + global. Usage: /mem-search <query>",
		handler: async (args, ctx) => {
			const query = args.trim();
			if (!query) {
				ctx.ui.notify("Usage: /mem-search <query>", "warning");
				return;
			}
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			try {
				const output = await mixedSearch(config, ctx.cwd, query);
				notifyLong(ctx, "MemPalace mixed search", output || "没有找到相关记忆。");
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`MemPalace search failed: ${message}`, "error");
			}
		},
	});

	pi.registerCommand("mem-wakeup", {
		description: "Show mixed wake-up context from current project + global",
		handler: async (_args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			await Promise.all([ensureMemoryReady(config, ctx.cwd, "local"), ensureMemoryReady(config, ctx.cwd, "global")]);
			const localPalace = effectiveLocalPalace(ctx.cwd);
			const [localResult, globalResult] = await Promise.allSettled([
				wakeUpOne(config, localPalace),
				wakeUpOne(config, config.globalPalace),
			]);
			const sections: string[] = [];
			if (localResult.status === "fulfilled" && localResult.value.trim()) sections.push(`### Current Project Memory\n\n${truncateText(localResult.value, config.maxLocalChars)}`);
			if (globalResult.status === "fulfilled" && globalResult.value.trim()) sections.push(`### Global Memory\n\n${truncateText(globalResult.value, config.maxGlobalChars)}`);
			if (sections.length === 0) {
				ctx.ui.notify("没有可用的 MemPalace wake-up 记忆。", "info");
				return;
			}
			notifyLong(ctx, "MemPalace mixed wake-up", truncateText(sections.join("\n\n"), config.maxInjectedChars));
		},
	});

	pi.registerTool({
		name: "mempalace_maintain",
		label: "Memory Maintenance",
		description: "List, consolidate, archive, or rebuild MemPalace long-term memories for governance and compaction.",
		parameters: Type.Object({
			action: Type.Union(
				[Type.Literal("list"), Type.Literal("consolidate"), Type.Literal("rebuild")],
				{ description: "Maintenance action." },
			),
			scope: Type.Optional(Type.Union(
				[Type.Literal("local"), Type.Literal("global")],
				{ description: "Memory scope (default: local)." },
			)),
			memories: Type.Optional(Type.Array(Type.String(), { description: "Consolidated memory texts for consolidate action." })),
			rebuild: Type.Optional(Type.Boolean({ description: "Whether to rebuild palace after consolidate (default: true)." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const config = await loadConfig(ctx.cwd);
			if (!config.enabled) {
				return { content: [{ type: "text", text: "MemPalace is disabled for this project; maintenance not available." }], details: { maintained: false, reason: "disabled" } };
			}
			const scope: MemoryScope = params.scope === "global" ? "global" : "local";

			if (params.action === "list") {
				try {
					await ensureMemoryReady(config, ctx.cwd, scope);
					const memories = await readActiveMemories(memoryInbox(ctx.cwd, scope), scope);
					return { content: [{ type: "text", text: memories.length === 0 ? "没有活动记忆。" : memories.map((record) => `memoryId=${record.memoryId}\n${record.content}`).join("\n\n") }], details: { scope, count: memories.length, diagnostic: true } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { content: [{ type: "text", text: `List failed: ${message}` }], details: { maintained: false, reason: "error", error: message } };
				}
			}

			if (params.action === "consolidate") {
				try {
					const newMemories = params.memories;
					if (!newMemories || newMemories.length === 0) {
						return { content: [{ type: "text", text: "No consolidated memories provided. Use memories parameter with at least one memory text." }], details: { maintained: false, reason: "empty-memories" } };
					}
					const now = new Date().toISOString();
					const records = newMemories.map((content) => ({ memoryId: randomUUID(), scope, content: content.trim(), createdAt: now } satisfies MemoryRecord));
					await replaceMemorySet(config, ctx.cwd, scope, records);
					return { content: [{ type: "text", text: `已完成${scope === "global" ? "全局" : "本地"}记忆整理，当前保留 ${records.length} 条记忆。` }], details: { maintained: true, action: "consolidate", scope, memoriesCount: records.length, rebuilt: true } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { content: [{ type: "text", text: `Consolidate failed: ${message}` }], details: { maintained: false, reason: "error", error: message } };
				}
			}

			if (params.action === "rebuild") {
				try {
					const rebuildResult = await rebuildPalaceTransaction(config, ctx.cwd, scope);
					return { content: [{ type: "text", text: rebuildResult }], details: { maintained: true, action: "rebuild", scope } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { content: [{ type: "text", text: `Rebuild failed: ${message}` }], details: { maintained: false, reason: "error", error: message } };
				}
			}

			return { content: [{ type: "text", text: `Unknown action: ${params.action}` }], details: { maintained: false, reason: "unknown-action" } };
		},
	});

	pi.registerCommand("mem-maintain", {
		description: "Maintain MemPalace memories: list, consolidate, rebuild. Usage: /mem-maintain list|rebuild [scope]",
		handler: async (args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			const parts = args.trim().split(/\s+/);
			const action = parts[0] || "list";
			const scope: MemoryScope = parts.includes("global") ? "global" : "local";
			if (action === "list") {
				try {
					await ensureMemoryReady(config, ctx.cwd, scope);
					const memories = await readActiveMemories(memoryInbox(ctx.cwd, scope), scope);
					if (memories.length === 0) { ctx.ui.notify("没有活动记忆。", "info"); return; }
					const lines = memories.map((record) => `memoryId=${record.memoryId}\n${record.content}`);
					notifyLong(ctx, "MemPalace memory list", lines.join("\n"));
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`List failed: ${message}`, "error");
				}
				return;
			}
			if (action === "rebuild") {
				try {
					const rebuild = await rebuildPalaceTransaction(config, ctx.cwd, scope);
					notifyLong(ctx, "Palace rebuild", rebuild);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`Rebuild failed: ${message}`, "error");
				}
				return;
			}
			ctx.ui.notify(`Unknown action: ${action}. Use list or rebuild.`, "warning");
		},
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const config = await loadConfig(ctx.cwd);
		if (!config.enabled) return;
		const memoryGuidance = "Use `mempalace_search` when past preferences, project decisions, or context may matter. Use `mempalace_remember` for explicit remember requests, durable defaults/preferences, or confirmed project decisions; default to local unless the user says global, never store secrets without explicit confirmation, and do not ask the user to run MemPalace commands for normal use.";
		return { systemPrompt: `${event.systemPrompt}\n\n${memoryGuidance}\n` };
	});

	pi.on("context", async (event, ctx) => {
		const config = await loadConfig(ctx.cwd);
		if (!config.enabled || !config.autoSearch) return;
		if (event.messages.some(isMemoryContextMessage)) return;
		const latest = latestUserMessage(event.messages);
		if (!latest) return;
		const key = autoSearchKey(ctx.cwd, latest.query, latest.timestamp);
		const cachedMemory = autoSearchCache.get(key);
		if (cachedMemory) {
			const messages = [...event.messages];
			messages.splice(latest.index, 0, createMemoryContextMessage(cachedMemory));
			return { messages };
		}
		try {
			const memory = await mixedSearch(config, ctx.cwd, latest.query, config.autoSearchTimeoutMs, { allowCliFallback: false });
			if (!memory) return;
			setCachedAutoSearch(key, memory);
			const messages = [...event.messages];
			messages.splice(latest.index, 0, createMemoryContextMessage(memory));
			return { messages };
		} catch {
			// Auto memory must be fail-soft. Manual /mem-search and /mem-status expose diagnostics.
			return;
		}
	});
}
