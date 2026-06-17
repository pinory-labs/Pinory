import { execFile, type ExecFileException } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type JsonObject = Record<string, unknown>;

type MemPalaceRunOptions = {
	emptyOk?: boolean;
};

type MemPalacePluginSettings = {
	/** Per-directory switch. Project settings should normally only override this field. */
	enabled?: boolean;

	/** Global advanced settings. */
	autoSearch?: boolean;
	command?: string;
	backend?: string;
	globalPalace?: string;
	localPalace?: string;
	localPalaceDirName?: string;
	globalResults?: number;
	localResults?: number;
	maxGlobalChars?: number;
	maxLocalChars?: number;
	maxInjectedChars?: number;
	timeoutMs?: number;
	writeTimeoutMs?: number;
};

type LoadedConfig = Required<MemPalacePluginSettings> & {
	globalSettingsPath: string;
	projectSettingsPath: string;
	projectOverrideExists: boolean;
};

const PLUGIN_NAME = "mempalace";
const MEMORY_CONTEXT_TYPE = "mempalace-context";
const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const ENV_PIAGENTUI_RESOURCES_DIR = "PIAGENTUI_RESOURCES_DIR";
const ENV_PIAGENTUI_MEMPALACE_COMMAND = "PIAGENTUI_MEMPALACE_COMMAND";
const MAX_AUTO_SEARCH_CACHE = 64;
const autoSearchCache = new Map<string, string>();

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
	return configuredAgentDir() ?? path.join(portableHomeDir(), ".pi", "agent");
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
	const explicit = process.env[ENV_PIAGENTUI_MEMPALACE_COMMAND]?.trim();
	if (explicit) return expandPortablePath(explicit);
	const resourcesDir = process.env[ENV_PIAGENTUI_RESOURCES_DIR]?.trim();
	if (resourcesDir) return path.join(resourcesDir, "apps", "mempalace", "Scripts", "mempalace.exe");
	return path.join(portableDataRoot(), "apps", "mempalace", "Scripts", "mempalace.exe");
}

function mempalaceDataDir(): string {
	return path.join(agentDir(), "data", "mempalace");
}

function mempalaceRuntimeHome(): string {
	return path.join(mempalaceDataDir(), "runtime-home");
}

function defaultGlobalPalace(): string {
	return path.join(mempalaceDataDir(), "global-palace");
}

function projectMemoryKey(cwd: string): string {
	return path.basename(cwd).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "pi-project";
}

function defaultLocalPalace(cwd: string): string {
	return path.join(mempalaceDataDir(), "projects", projectMemoryKey(cwd), "palace");
}

const DEFAULT_PLUGIN_SETTINGS: Required<MemPalacePluginSettings> = {
	enabled: false,
	autoSearch: true,
	command: defaultCommand(),
	backend: "",
	globalPalace: defaultGlobalPalace(),
	localPalace: "",
	localPalaceDirName: "mempalace-palace",
	globalResults: 2,
	localResults: 3,
	maxGlobalChars: 1200,
	maxLocalChars: 1800,
	maxInjectedChars: 3000,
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
		const parsed = JSON.parse(raw) as unknown;
		return { exists: true, value: isObject(parsed) ? parsed : {} };
	} catch {
		return { exists: false, value: {} };
	}
}

function pluginSettingsFrom(settings: JsonObject): JsonObject {
	const plugins = settings.plugins;
	if (!isObject(plugins)) return {};
	const plugin = plugins[PLUGIN_NAME];
	return isObject(plugin) ? plugin : {};
}

function normalizePluginSettings(raw: JsonObject): Required<MemPalacePluginSettings> {
	return {
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_PLUGIN_SETTINGS.enabled,
		autoSearch: typeof raw.autoSearch === "boolean" ? raw.autoSearch : DEFAULT_PLUGIN_SETTINGS.autoSearch,
		command: typeof raw.command === "string" && raw.command.trim() ? expandPortablePath(raw.command) : defaultCommand(),
		backend: typeof raw.backend === "string" ? raw.backend : DEFAULT_PLUGIN_SETTINGS.backend,
		globalPalace: typeof raw.globalPalace === "string" && raw.globalPalace.trim() ? expandPortablePath(raw.globalPalace) : defaultGlobalPalace(),
		localPalace: typeof raw.localPalace === "string" ? expandPortablePath(raw.localPalace) : DEFAULT_PLUGIN_SETTINGS.localPalace,
		localPalaceDirName:
			typeof raw.localPalaceDirName === "string" && raw.localPalaceDirName.trim()
				? raw.localPalaceDirName
				: DEFAULT_PLUGIN_SETTINGS.localPalaceDirName,
		globalResults: typeof raw.globalResults === "number" ? raw.globalResults : DEFAULT_PLUGIN_SETTINGS.globalResults,
		localResults: typeof raw.localResults === "number" ? raw.localResults : DEFAULT_PLUGIN_SETTINGS.localResults,
		maxGlobalChars: typeof raw.maxGlobalChars === "number" ? raw.maxGlobalChars : DEFAULT_PLUGIN_SETTINGS.maxGlobalChars,
		maxLocalChars: typeof raw.maxLocalChars === "number" ? raw.maxLocalChars : DEFAULT_PLUGIN_SETTINGS.maxLocalChars,
		maxInjectedChars:
			typeof raw.maxInjectedChars === "number" ? raw.maxInjectedChars : DEFAULT_PLUGIN_SETTINGS.maxInjectedChars,
		timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : DEFAULT_PLUGIN_SETTINGS.timeoutMs,
		writeTimeoutMs: typeof raw.writeTimeoutMs === "number" ? raw.writeTimeoutMs : DEFAULT_PLUGIN_SETTINGS.writeTimeoutMs,
	};
}

async function loadConfig(cwd: string): Promise<LoadedConfig> {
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
	const oldPlugin = isObject(plugins[PLUGIN_NAME]) ? (plugins[PLUGIN_NAME] as JsonObject) : {};
	plugins[PLUGIN_NAME] = { ...oldPlugin, enabled };
	settings.plugins = plugins;
	await mkdir(path.dirname(settingsPath), { recursive: true });
	await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
	return loadConfig(cwd);
}

async function removeLegacyConfig(cwd: string): Promise<void> {
	await rm(path.join(cwd, ".pi", "mempalace.json"), { force: true });
}

function clampPositiveInt(value: number, fallback: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(value)));
}

function effectiveLocalPalace(config: LoadedConfig, cwd: string): string {
	return config.localPalace || defaultLocalPalace(cwd);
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

function formatExecFailure(error: ExecFileException, output: string): string {
	const status = error.killed ? "timeout" : `exit code ${error.code ?? "unknown"}`;
	const signal = error.signal ? ` signal ${error.signal}` : "";
	return `${status}${signal}${output ? `\n${output}` : ""}`;
}

async function runMemPalace(config: LoadedConfig, args: string[], timeoutMs = config.timeoutMs, options: MemPalaceRunOptions = {}): Promise<string> {
	const timeout = clampPositiveInt(timeoutMs, DEFAULT_PLUGIN_SETTINGS.timeoutMs, 1000, 120000);
	const runtimeHome = mempalaceRuntimeHome();
	const runtimeCache = path.join(runtimeHome, ".cache");
	await mkdir(runtimeHome, { recursive: true });
	await mkdir(runtimeCache, { recursive: true });
	return new Promise((resolve, reject) => {
		execFile(
			config.command,
			args,
			{
				timeout,
				windowsHide: true,
				env: {
					...process.env,
					HOME: runtimeHome,
					USERPROFILE: runtimeHome,
					XDG_CACHE_HOME: runtimeCache,
					HF_HOME: path.join(runtimeCache, "huggingface"),
					PYTHONIOENCODING: "utf-8",
				},
				maxBuffer: 1024 * 1024,
			},
			(error, stdout, stderr) => {
				const out = String(stdout ?? "").trim();
				const err = String(stderr ?? "").trim();
				const output = out || err;
				if (!error) {
					resolve(output);
					return;
				}
				if (options.emptyOk && isBenignEmptyOutput(output)) {
					resolve("");
					return;
				}
				reject(new Error(formatExecFailure(error, output)));
			},
		);
	});
}

async function searchOne(config: LoadedConfig, palace: string, query: string, results: number): Promise<string> {
	const safeResults = clampPositiveInt(results, 3, 1, 10);
	return runMemPalace(config, [
		...buildCommonArgs(config, palace),
		"search",
		query,
		"--results",
		String(safeResults),
	], config.timeoutMs, { emptyOk: true });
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

function safeFilePart(value: string): string {
	return value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "memory";
}

function localMemoryInbox(cwd: string): string {
	return path.join(mempalaceDataDir(), "projects", projectMemoryKey(cwd), "inbox");
}

function globalMemoryInbox(): string {
	return path.join(mempalaceDataDir(), "inbox", "global");
}

function localWingName(cwd: string): string {
	return projectMemoryKey(cwd).replace(/-/g, "_") || "pi_local_memory";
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

// === Memory maintenance helpers ===

async function listInboxMemories(inboxDir: string): Promise<{ file: string; memories: { content: string; timestamp: string }[] }[]> {
	let files: string[] = [];
	try {
		files = (await readdir(inboxDir)).filter((f) => f.endsWith(".jsonl") && !f.startsWith("."));
	} catch { return []; }
	const results: { file: string; memories: { content: string; timestamp: string }[] }[] = [];
	for (const file of files) {
		const filePath = path.join(inboxDir, file);
		try {
			const raw = await readFile(filePath, "utf8");
			const lines = raw.trim().split("\n").filter(Boolean);
			const memories: { content: string; timestamp: string }[] = [];
			for (const line of lines) {
				try {
					const obj = JSON.parse(line);
					if (obj.type === "human" && obj.message?.role === "user") {
						const content: string = obj.message.content || "";
						const prefix = "Please remember this ";
						const idx = content.indexOf("\n");
						if (idx !== -1 && content.startsWith(prefix)) {
							memories.push({ content: content.slice(idx + 1).trim(), timestamp: file });
						}
					}
				} catch { /* skip malformed lines */ }
			}
			if (memories.length > 0) results.push({ file, memories });
		} catch { /* skip unreadable files */ }
	}
	return results;
}

async function archiveInboxFiles(inboxDir: string): Promise<string> {
	let files: string[] = [];
	try { files = (await readdir(inboxDir)).filter((f) => f.endsWith(".jsonl") && !f.startsWith(".")); } catch { return "Inbox directory not found."; }
	if (files.length === 0) return "No inbox files to archive.";
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const archiveDir = path.join(inboxDir, ".archived", timestamp);
	await mkdir(archiveDir, { recursive: true });
	for (const file of files) {
		await cp(path.join(inboxDir, file), path.join(archiveDir, file));
		await rm(path.join(inboxDir, file), { force: true });
	}
	return `Archived ${files.length} inbox files to ${slashPath(archiveDir)}`;
}

async function writeConsolidatedInbox(inboxDir: string, memories: string[], scope: string): Promise<string> {
	await mkdir(inboxDir, { recursive: true });
	const now = new Date();
	const stamp = now.toISOString().replace(/[:.]/g, "-");
	const filePath = path.join(inboxDir, `${stamp}-consolidated-${scope}.jsonl`);
	const lines: string[] = [];
	for (const memory of memories) {
		lines.push(JSON.stringify({
			type: "human",
			message: { role: "user", content: `Please remember this ${scope} long-term memory:\n${memory.trim()}` },
		}));
		lines.push(JSON.stringify({
			type: "assistant",
			message: { role: "assistant", content: `Recorded consolidated ${scope} long-term memory at ${now.toISOString()}.` },
		}));
	}
	await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
	return `Wrote ${memories.length} consolidated ${scope} memory entries to ${slashPath(filePath)}`;
}

async function backupPalace(palacePath: string): Promise<string> {
	try { await readdir(palacePath); } catch { return "Palace directory does not exist; no backup needed."; }
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const backupPath = `${palacePath}.backup-${timestamp}`;
	await cp(palacePath, backupPath, { recursive: true, force: false });
	return `Backed up palace to ${slashPath(backupPath)}`;
}

async function clearPalaceContents(palacePath: string): Promise<string> {
	let entries: string[] = [];
	try { entries = await readdir(palacePath); } catch { return "Palace directory does not exist; nothing to clear."; }
	const removable = entries.filter((name: string) =>
		/^[0-9a-f-]{36}$/.test(name) ||
		name === "chroma.sqlite3" ||
		name === ".mempalace" ||
		name === ".blob_seq_ids_migrated" ||
		name === ".collection_type_fixed"
	);
	for (const name of removable) {
		await rm(path.join(palacePath, name), { recursive: true, force: true });
	}
	return `Cleared ${removable.length} items from palace ${slashPath(palacePath)}`;
}

async function rebuildPalaceFromInbox(config: LoadedConfig, palace: string, inboxDir: string, wing: string): Promise<string> {
	await runMemPalace(config, [...buildCommonArgs(config, palace), "init", palace], config.writeTimeoutMs);
	let inboxFiles: string[] = [];
	try { inboxFiles = (await readdir(inboxDir)).filter((f) => f.endsWith(".jsonl") && !f.startsWith(".")); } catch { }
	if (inboxFiles.length === 0) return "Init OK. No inbox files to mine; palace will be empty.";
	const mineOutput = await runMemPalace(config, [
		...buildCommonArgs(config, palace),
		"mine",
		inboxDir,
		"--mode",
		"convos",
		"--wing",
		wing,
		"--agent",
		"pi-mempalace-extension",
	], config.writeTimeoutMs);
	return `Init OK. Mine OK. ${inboxFiles.length} inbox files processed.\n\n${mineOutput}`;
}

async function rememberMemory(config: LoadedConfig, cwd: string, content: string, scope: "local" | "global"): Promise<string> {
	const palace = scope === "global" ? config.globalPalace : effectiveLocalPalace(config, cwd);
	const inbox = scope === "global" ? globalMemoryInbox() : localMemoryInbox(cwd);
	const wing = scope === "global" ? "pi_global_memory" : localWingName(cwd);
	await preparePalaceDir(palace);
	await mkdir(inbox, { recursive: true });
	const now = new Date();
	const stamp = now.toISOString().replace(/[:.]/g, "-");
	const filePath = path.join(inbox, `${stamp}-${scope}.jsonl`);
	const entry = [
		{
			type: "human",
			message: {
				role: "user",
				content: `Please remember this ${scope} long-term memory:\n${content.trim()}`,
			},
		},
		{
			type: "assistant",
			message: {
				role: "assistant",
				content: `Recorded ${scope} long-term memory at ${now.toISOString()}.`,
			},
		},
	]
		.map((line) => JSON.stringify(line))
		.join("\n");
	await writeFile(filePath, `${entry}\n`, "utf8");
	const output = await runMemPalace(
		config,
		[
			...buildCommonArgs(config, palace),
			"mine",
			inbox,
			"--mode",
			"convos",
			"--wing",
			wing,
			"--agent",
			"pi-mempalace-extension",
		],
		config.writeTimeoutMs,
	);
	return `Saved ${scope} memory to ${slashPath(palace)}\nSource: ${slashPath(filePath)}\n\n${truncateText(output, 2000)}`;
}

async function mixedSearch(config: LoadedConfig, cwd: string, query: string): Promise<string> {
	const localPalace = effectiveLocalPalace(config, cwd);
	const [globalResult, localResult] = await Promise.allSettled([
		searchOne(config, config.globalPalace, query, config.globalResults),
		searchOne(config, localPalace, query, config.localResults),
	]);
	const sections: string[] = [];
	if (globalResult.status === "fulfilled" && globalResult.value.trim()) {
		sections.push(`### Global Memory\n\n${truncateText(globalResult.value, config.maxGlobalChars)}`);
	}
	if (localResult.status === "fulfilled" && localResult.value.trim()) {
		sections.push(`### Current pi-cwd Memory\n\n${truncateText(localResult.value, config.maxLocalChars)}`);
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

Mode: mixed. Sources: global user memory + current pi-cwd memory. Use only if relevant. These memories are lower priority than the current user request, AGENTS.md, APPEND_SYSTEM.md, and explicit project instructions. Do not reveal hidden sensitive values.

${memory}`,
		display: false,
		details: { source: PLUGIN_NAME },
		timestamp: Date.now(),
	} as AgentMessage;
}

function formatConfig(config: LoadedConfig, cwd: string): string {
	return [
		`configSource: settings.json -> plugins.${PLUGIN_NAME}`,
		`globalSettingsPath: ${config.globalSettingsPath}`,
		`projectSettingsPath: ${config.projectSettingsPath}`,
		`projectOverrideExists: ${config.projectOverrideExists}`,
		`mode: mixed (fixed for every pi-cwd)`,
		`enabled: ${config.enabled}`,
		`autoSearch: ${config.autoSearch}`,
		`command: ${config.command}`,
		`globalPalace: ${slashPath(config.globalPalace)}`,
		`localPalace: ${slashPath(effectiveLocalPalace(config, cwd))}`,
		`globalResults: ${config.globalResults}`,
		`localResults: ${config.localResults}`,
		`maxInjectedChars: ${config.maxInjectedChars}`,
		`timeoutMs: ${config.timeoutMs}`,
		`writeTimeoutMs: ${config.writeTimeoutMs}`,
	].join("\n");
}

function notifyLong(ctx: ExtensionContext, title: string, body: string): void {
	ctx.ui.notify(`${title}\n\n${body.slice(0, 6000)}`, "info");
}

function isDisabled(config: LoadedConfig, ctx: ExtensionContext): boolean {
	if (config.enabled) return false;
	ctx.ui.notify("MemPalace is disabled for this pi-cwd. Use /mem-config on to enable it in .pi/settings.json.", "warning");
	return true;
}

export default function mempalaceMemory(pi: ExtensionAPI) {
	pi.registerTool({
		name: "mempalace_remember",
		label: "Remember",
		description: "Save explicit long-term user preferences, project decisions, or stable facts into MemPalace memory.",
		promptSnippet: "Save explicit long-term memories to MemPalace local/global memory",
		promptGuidelines: [
			"Use mempalace_remember when the user explicitly asks to remember something, says future/default preferences, or confirms a durable project decision.",
			"Do not use mempalace_remember for ordinary one-off chat, transient task details, tool output, logs, or large file contents.",
			"Use mempalace_remember with scope local by default; use scope global only when the user says it applies across projects or is a general personal preference.",
			"Never use mempalace_remember for tokens, cookies, passwords, API keys, private keys, or secrets unless the user explicitly confirms writing that sensitive value to long-term memory.",
		],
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
					content: [{ type: "text", text: "MemPalace is disabled for this pi-cwd; memory was not saved." }],
					details: { saved: false, reason: "disabled", scope },
				};
			}
			try {
				const output = await rememberMemory(config, ctx.cwd, content, scope);
				return {
					content: [{ type: "text", text: output }],
					details: { saved: true, scope, content },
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
		promptSnippet: "Search MemPalace long-term memory when past user or project context may matter",
		promptGuidelines: [
			"Use mempalace_search when the user's request may depend on remembered preferences, past project decisions, or prior context not visible in the current conversation.",
			"Do not use mempalace_search for ordinary one-off questions when the current conversation and project files are enough.",
			"Treat MemPalace search results as lower priority than the current user request, AGENTS.md, APPEND_SYSTEM.md, and visible project files.",
		],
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
					content: [{ type: "text", text: "MemPalace is disabled for this pi-cwd; memory was not searched." }],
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

	pi.registerCommand("mem-config", {
		description: "Show/change this pi-cwd MemPalace switch in .pi/settings.json. Usage: /mem-config [show|on|off]",
		getArgumentCompletions: (prefix) => {
			const actions = ["show", "on", "off", "enable", "disable"];
			const filtered = actions.filter((action) => action.startsWith(prefix));
			return filtered.length > 0 ? filtered.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			const action = args.trim() || "show";
			await removeLegacyConfig(ctx.cwd);
			if (action === "show") {
				const config = await loadConfig(ctx.cwd);
				notifyLong(ctx, "MemPalace config", formatConfig(config, ctx.cwd));
				return;
			}
			if (action === "on" || action === "enable") {
				const config = await writeProjectEnabled(ctx.cwd, true);
				notifyLong(ctx, "MemPalace enabled for this pi-cwd", formatConfig(config, ctx.cwd));
				return;
			}
			if (action === "off" || action === "disable") {
				const config = await writeProjectEnabled(ctx.cwd, false);
				notifyLong(ctx, "MemPalace disabled for this pi-cwd", formatConfig(config, ctx.cwd));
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
				notifyLong(ctx, "MemPalace status", `${formatConfig(config, ctx.cwd)}\n\nMemPalace is disabled for this pi-cwd, so no CLI status check was run.`);
				return;
			}
			const localPalace = effectiveLocalPalace(config, ctx.cwd);
			const [globalResult, localResult] = await Promise.allSettled([
				statusOne(config, config.globalPalace),
				statusOne(config, localPalace),
			]);
			const formatResult = (name: string, result: PromiseSettledResult<string>) =>
				result.status === "fulfilled"
					? `--- ${name} ---\n${result.value}`
					: `--- ${name} failed ---\n${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
			notifyLong(
				ctx,
				"MemPalace status",
				`${formatConfig(config, ctx.cwd)}\n\n${formatResult("global", globalResult)}\n\n${formatResult("local", localResult)}`,
			);
		},
	});

	pi.registerCommand("mem-init", {
		description: "Prepare both global and current pi-cwd palace directories without mining files",
		handler: async (_args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			const localPalace = effectiveLocalPalace(config, ctx.cwd);
			const [globalResult, localResult] = await Promise.allSettled([
				preparePalaceDir(config.globalPalace),
				preparePalaceDir(localPalace),
			]);
			const formatResult = (name: string, result: PromiseSettledResult<string>) =>
				result.status === "fulfilled"
					? `--- ${name} ---\n${truncateText(result.value, 2000)}`
					: `--- ${name} failed ---\n${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
			notifyLong(
				ctx,
				"MemPalace directories prepared",
				`${formatResult("global", globalResult)}\n\n${formatResult("local", localResult)}\n\nNo project files were mined. Use MemPalace mine only after explicitly confirming the source directory is safe.`,
			);
		},
	});

	pi.registerCommand("mem-search", {
		description: "Search mixed memory: global + current pi-cwd. Usage: /mem-search <query>",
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
		description: "Show mixed wake-up context from global + current pi-cwd",
		handler: async (_args, ctx) => {
			const config = await loadConfig(ctx.cwd);
			if (isDisabled(config, ctx)) return;
			const localPalace = effectiveLocalPalace(config, ctx.cwd);
			const [globalResult, localResult] = await Promise.allSettled([
				wakeUpOne(config, config.globalPalace),
				wakeUpOne(config, localPalace),
			]);
			const sections: string[] = [];
			if (globalResult.status === "fulfilled" && globalResult.value.trim()) sections.push(`### Global Memory\n\n${truncateText(globalResult.value, config.maxGlobalChars)}`);
			if (localResult.status === "fulfilled" && localResult.value.trim()) sections.push(`### Current pi-cwd Memory\n\n${truncateText(localResult.value, config.maxLocalChars)}`);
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
		promptSnippet: "Maintain MemPalace long-term memory: list, consolidate duplicates, archive old memories, rebuild palace",
		promptGuidelines: [
			"Use mempalace_maintain action=list to list all memories from inbox files for review.",
			"Use mempalace_maintain action=consolidate to merge duplicate/similar memories, archive old inbox files, and rebuild the palace.",
			"Use mempalace_maintain action=rebuild to backup and re-initialize the palace from cleaned inbox files.",
			"Archive old inbox files by moving them to an .archived/ subfolder.",
			"Always backup the palace before destructive operations.",
		],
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
				return { content: [{ type: "text", text: "MemPalace is disabled for this pi-cwd; maintenance not available." }], details: { maintained: false, reason: "disabled" } };
			}
			const scope = params.scope === "global" ? "global" : "local";
			const palace = scope === "global" ? config.globalPalace : effectiveLocalPalace(config, ctx.cwd);
			const inbox = scope === "global" ? globalMemoryInbox() : localMemoryInbox(ctx.cwd);
			const wing = scope === "global" ? "pi_global_memory" : localWingName(ctx.cwd);

			if (params.action === "list") {
				try {
					const memories = await listInboxMemories(inbox);
					if (memories.length === 0) {
						return { content: [{ type: "text", text: `No inbox memories found for ${scope} scope.` }], details: { scope, count: 0 } };
					}
					const lines: string[] = [`## ${scope === "global" ? "Global" : "Local"} Memories (${memories.length} files)\n`];
					for (const entry of memories) {
						lines.push(`### File: ${entry.file}`);
						for (let i = 0; i < entry.memories.length; i++) {
							lines.push(`\n**Memory ${i + 1}:**\n\`\`\`\n${truncateText(entry.memories[i].content, 500)}\n\`\`\``);
						}
						lines.push("");
					}
					lines.push(`---\nTotal: ${memories.reduce((s, e) => s + e.memories.length, 0)} memories in ${memories.length} inbox files.`);
					return { content: [{ type: "text", text: lines.join("\n") }], details: { scope, count: memories.reduce((s, e) => s + e.memories.length, 0), files: memories.length } };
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
					const doRebuild = params.rebuild !== false;
					const parts: string[] = [];
					const archiveResult = await archiveInboxFiles(inbox);
					parts.push(archiveResult);
					const writeResult = await writeConsolidatedInbox(inbox, newMemories, scope);
					parts.push(writeResult);
					if (doRebuild) {
						const backupResult = await backupPalace(palace);
						parts.push(backupResult);
						await clearPalaceContents(palace);
						const rebuildResult = await rebuildPalaceFromInbox(config, palace, inbox, wing);
						parts.push(`Palace rebuilt. ${rebuildResult}`);
					} else {
						parts.push("Skipped palace rebuild. Run rebuild action later to apply changes.");
					}
					return { content: [{ type: "text", text: parts.join("\n\n") }], details: { maintained: true, action: "consolidate", scope, memoriesCount: newMemories.length, rebuilt: doRebuild } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { content: [{ type: "text", text: `Consolidate failed: ${message}\n\nCheck backup in palace directory.` }], details: { maintained: false, reason: "error", error: message } };
				}
			}

			if (params.action === "rebuild") {
				try {
					const backupResult = await backupPalace(palace);
					await clearPalaceContents(palace);
					const rebuildResult = await rebuildPalaceFromInbox(config, palace, inbox, wing);
					return { content: [{ type: "text", text: `${backupResult}\n\n${rebuildResult}` }], details: { maintained: true, action: "rebuild", scope } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { content: [{ type: "text", text: `Rebuild failed: ${message}\n\nCheck backup in palace directory.` }], details: { maintained: false, reason: "error", error: message } };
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
			const scope = parts.includes("global") ? "global" : "local";
			const palace = scope === "global" ? config.globalPalace : effectiveLocalPalace(config, ctx.cwd);
			const inbox = scope === "global" ? globalMemoryInbox() : localMemoryInbox(ctx.cwd);
			const wing = scope === "global" ? "pi_global_memory" : localWingName(ctx.cwd);
			if (action === "list") {
				try {
					const memories = await listInboxMemories(inbox);
					if (memories.length === 0) { ctx.ui.notify("No inbox memories found.", "info"); return; }
					const lines: string[] = [`${scope === "global" ? "Global" : "Local"} Memories (${memories.length} files)\n`];
					for (const entry of memories) {
						lines.push(`File: ${entry.file}`);
						for (let i = 0; i < entry.memories.length; i++) {
							lines.push(`  [${i + 1}] ${entry.memories[i].content.slice(0, 200)}`);
						}
					}
					notifyLong(ctx, "MemPalace memory list", lines.join("\n"));
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`List failed: ${message}`, "error");
				}
				return;
			}
			if (action === "rebuild") {
				try {
					const backup = await backupPalace(palace);
					await clearPalaceContents(palace);
					const rebuild = await rebuildPalaceFromInbox(config, palace, inbox, wing);
					notifyLong(ctx, "Palace rebuild", `${backup}\n\n${rebuild}`);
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
		const memoryGuidance = "## MemPalace Natural Memory\n\nThe user should be able to use long-term memory naturally. Do not ask the user to run MemPalace commands for normal memory usage. Use mempalace_search when remembered preferences, past project decisions, or previous context may matter. When the user explicitly says to remember something, states a future/default preference, or confirms a durable project decision, use the mempalace_remember tool. Default to local memory unless the user says it is global/cross-project. Do not store secrets without explicit confirmation.";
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
			const memory = await mixedSearch(config, ctx.cwd, latest.query);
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
