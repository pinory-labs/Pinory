import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export type MemoryScope = "local" | "global";

export type MemoryRecord = {
	memoryId: string;
	scope: MemoryScope;
	content: string;
	createdAt: string;
};

export type MemorySource = MemoryRecord & {
	filePath: string;
};

const MEMORY_PREFIX = "Please remember this ";

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStableMemoryId(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function extractContent(value: Record<string, unknown>): string {
	const message = isObject(value.message) ? value.message : undefined;
	const raw = typeof message?.content === "string" ? message.content.trim() : "";
	if (!raw) return "";
	const lineBreak = raw.indexOf("\n");
	return raw.startsWith(MEMORY_PREFIX) && lineBreak !== -1 ? raw.slice(lineBreak + 1).trim() : raw;
}

async function readJsonLines(filePath: string, scope: MemoryScope): Promise<MemorySource[]> {
	const raw = await readFile(filePath, "utf8");
	const lines = raw.split(/\r?\n/).filter(Boolean);
	const parsed: MemorySource[] = [];
	for (const line of lines) {
		let value: unknown;
		try { value = JSON.parse(line) as unknown; } catch (error) {
			throw new Error(`Invalid memory source JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (!isObject(value)) continue;
		const message = isObject(value.message) ? value.message : undefined;
		if (value.type !== "human" || message?.role !== "user") continue;
		const content = extractContent(value);
		if (!content) continue;
		if (!isStableMemoryId(value.memoryId) || path.basename(filePath) !== `${value.memoryId}.jsonl` || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt))) {
			throw new Error(`Invalid memory record in ${filePath}`);
		}
		const memoryId = value.memoryId;
		// The directory is the scope boundary. Ignore a stale/malicious field in
		// an imported record instead of allowing it to cross local/global scope.
		const recordScope = scope;
		parsed.push({
			memoryId,
			scope: recordScope,
			content,
			createdAt: value.createdAt,
			filePath,
		});
	}
	return parsed;
}

async function activeFiles(inboxDir: string): Promise<string[]> {
	let entries: string[] = [];
	try { entries = await readdir(inboxDir); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	return entries
		.filter((entry) => entry.endsWith(".jsonl") && !entry.startsWith("."))
		.sort()
		.map((entry) => path.join(inboxDir, entry));
}

export async function readActiveMemorySources(inboxDir: string, scope: MemoryScope): Promise<MemorySource[]> {
	const sources: MemorySource[] = [];
	const seenIds = new Set<string>();
	for (const filePath of await activeFiles(inboxDir)) {
		for (const source of await readJsonLines(filePath, scope)) {
			if (seenIds.has(source.memoryId)) throw new Error(`Duplicate active memoryId: ${source.memoryId}`);
			seenIds.add(source.memoryId);
			sources.push(source);
		}
	}
	return sources;
}

export async function readActiveMemories(inboxDir: string, scope: MemoryScope): Promise<MemoryRecord[]> {
	return (await readActiveMemorySources(inboxDir, scope)).map(({ filePath: _filePath, ...record }) => record);
}

export async function writeMemorySource(inboxDir: string, record: MemoryRecord): Promise<string> {
	if (!isStableMemoryId(record.memoryId) || !record.content.trim() || !Number.isFinite(Date.parse(record.createdAt))) throw new Error("Invalid memory record");
	await mkdir(inboxDir, { recursive: true });
	const filePath = path.join(inboxDir, `${record.memoryId}.jsonl`);
	const lines = [
		{
			type: "human",
			memoryId: record.memoryId,
			scope: record.scope,
			createdAt: record.createdAt,
			message: { role: "user", content: `${MEMORY_PREFIX}${record.scope} long-term memory:\n${record.content}` },
		},
		{
			type: "assistant",
			memoryId: record.memoryId,
			scope: record.scope,
			createdAt: record.createdAt,
			message: { role: "assistant", content: `Recorded ${record.scope} long-term memory.` },
		},
	];
	await writeFile(filePath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
	return filePath;
}

export async function writeMemorySnapshot(directory: string, records: MemoryRecord[]): Promise<void> {
	await mkdir(directory, { recursive: true });
	for (const record of records) await writeMemorySource(directory, record);
}

export function sourceManifestPath(dataDir: string): string {
	return path.join(dataDir, "active-memory-manifest.json");
}

export async function sourceFingerprint(inboxDir: string, scope: MemoryScope): Promise<string> {
	const records = await readActiveMemories(inboxDir, scope);
	const canonical = records
		.sort((a, b) => a.memoryId.localeCompare(b.memoryId))
		.map((record) => JSON.stringify(record))
		.join("\n");
	return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export async function readSourceManifest(dataDir: string): Promise<string | undefined> {
	try {
		const value = JSON.parse(await readFile(sourceManifestPath(dataDir), "utf8")) as unknown;
		return isObject(value) && typeof value.fingerprint === "string" ? value.fingerprint : undefined;
	} catch {
		return undefined;
	}
}

export async function writeSourceManifest(dataDir: string, fingerprint: string): Promise<void> {
	await mkdir(dataDir, { recursive: true });
	const target = sourceManifestPath(dataDir);
	const temporary = `${target}.tmp-${randomUUID()}`;
	await writeFile(temporary, `${JSON.stringify({ version: 2, fingerprint })}\n`, "utf8");
	await rename(temporary, target);
}

export async function pathExists(target: string): Promise<boolean> {
	try { await stat(target); return true; } catch { return false; }
}

export function memoryFileId(filePath: string): string | undefined {
	const id = path.basename(filePath, ".jsonl");
	return isStableMemoryId(id) ? id : undefined;
}
