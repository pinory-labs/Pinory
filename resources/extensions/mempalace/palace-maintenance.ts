import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";

const operationTails = new Map<string, Promise<void>>();

export type PalaceTransactionOptions = {
	palace: string;
	build: (staging: string) => Promise<string>;
	validate: (staging: string) => boolean | Promise<boolean>;
	stopWorkers: () => Promise<void>;
	cleanupLegacyBackups?: () => Promise<number>;
	onActivated?: () => void | Promise<void>;
};

export type PalaceSourceTransactionOptions = {
	palace: string;
	activeSources: string;
	build: (stagingPalace: string, stagingSources: string) => Promise<string>;
	validate: (stagingPalace: string, stagingSources: string) => boolean | Promise<boolean>;
	stopWorkers: () => Promise<void>;
	finalizeSources?: (oldSources: string | undefined) => Promise<string | void>;
	onActivated?: () => void | Promise<void>;
};

function operationKey(palace: string): string {
	const resolved = path.resolve(palace);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export async function withPalaceOperation<T>(palace: string, operation: () => Promise<T>): Promise<T> {
	const key = operationKey(palace);
	const previous = operationTails.get(key) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => { release = resolve; });
	const queued = previous.then(() => current);
	operationTails.set(key, queued);
	await previous;
	try {
		return await operation();
	} finally {
		release();
		if (operationTails.get(key) === queued) operationTails.delete(key);
	}
}

function waitForRetry(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function renameWithRetry(from: string, to: string): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await rename(from, to);
			return;
		} catch (error) {
			lastError = error;
			if (attempt < 7) await waitForRetry(100 * (attempt + 1));
		}
	}
	throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function removeWithRetry(target: string): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await rm(target, { recursive: true, force: true });
			return;
		} catch (error) {
			lastError = error;
			if (attempt < 7) await waitForRetry(100 * (attempt + 1));
		}
	}
	throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function rebuildPalaceTransaction(options: PalaceTransactionOptions): Promise<string> {
	return withPalaceOperation(options.palace, () => rebuildPalaceTransactionLocked(options));
}

export async function rebuildPalaceTransactionLocked(options: PalaceTransactionOptions): Promise<string> {
	const { palace, build, validate, stopWorkers, cleanupLegacyBackups, onActivated } = options;
	return (async () => {
		const token = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${randomUUID()}`;
		const staging = `${palace}.rebuild-${token}`;
		const old = `${palace}.old-${token}`;
		let liveMoved = false;
		let activated = false;
		let buildResult = "";

		try {
			await removeWithRetry(staging);
			await mkdir(path.dirname(palace), { recursive: true });
			buildResult = await build(staging);
			if (!await validate(staging)) throw new Error("Staged MemPalace rebuild did not produce a valid index.");

			await stopWorkers();
			if (existsSync(palace)) {
				await renameWithRetry(palace, old);
				liveMoved = true;
			}
			await renameWithRetry(staging, palace);
			activated = true;
		} catch (error) {
			if (!activated && liveMoved && !existsSync(palace) && existsSync(old)) {
				try {
					await renameWithRetry(old, palace);
				} catch (restoreError) {
					const original = error instanceof Error ? error.message : String(error);
					const restored = restoreError instanceof Error ? restoreError.message : String(restoreError);
					throw new Error(`${original}; live palace rollback failed: ${restored}`);
				}
			}
			try { await removeWithRetry(staging); } catch { /* preserve the original failure */ }
			throw error;
		}

		const cleanupWarnings: string[] = [];
		try { await removeWithRetry(old); } catch (error) { cleanupWarnings.push(`old index cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
		if (cleanupLegacyBackups) {
			try {
				const removedBackups = await cleanupLegacyBackups();
				if (removedBackups > 0) cleanupWarnings.push(`removed ${removedBackups} legacy palace backup(s)`);
			} catch (error) {
				cleanupWarnings.push(`legacy backup cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		await onActivated?.();
		const warning = cleanupWarnings.length > 0 ? `\n\nCleanup: ${cleanupWarnings.join("; ")}` : "";
		return `Palace rebuilt atomically at ${palace}.\n\n${buildResult}${warning}`;
	})();
}

/**
 * Commit an index and its source snapshot as one logical operation. The source
 * directory is never handed to native MemPalace directly; callers build a
 * clean staging snapshot and native input directory before this function runs.
 */
export async function rebuildPalaceWithSources(options: PalaceSourceTransactionOptions): Promise<string> {
	return withPalaceOperation(options.palace, () => rebuildPalaceWithSourcesLocked(options));
}

export async function rebuildPalaceWithSourcesLocked(options: PalaceSourceTransactionOptions): Promise<string> {
	const { palace, activeSources, build, validate, stopWorkers, finalizeSources, onActivated } = options;
	return (async () => {
		const token = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${randomUUID()}`;
		const staging = `${palace}.rebuild-${token}`;
		const stagingSources = `${activeSources}.staging-${token}`;
		const oldPalace = `${palace}.old-${token}`;
		const oldSources = `${activeSources}.old-${token}`;
		let palaceMoved = false;
		let sourcesMoved = false;
		let sourcesActivated = false;
		let buildResult = "";

		try {
			await removeWithRetry(staging);
			await removeWithRetry(stagingSources);
			await mkdir(path.dirname(palace), { recursive: true });
			await mkdir(path.dirname(activeSources), { recursive: true });
			buildResult = await build(staging, stagingSources);
			if (!await validate(staging, stagingSources)) throw new Error("Staged MemPalace source/index transaction did not validate.");

			await stopWorkers();
			if (existsSync(palace)) {
				await renameWithRetry(palace, oldPalace);
				palaceMoved = true;
			}
			await renameWithRetry(staging, palace);
			if (existsSync(activeSources)) {
				await renameWithRetry(activeSources, oldSources);
				sourcesMoved = true;
			}
			await renameWithRetry(stagingSources, activeSources);
			sourcesActivated = true;
		} catch (error) {
			try {
				if (sourcesActivated && existsSync(activeSources)) await renameWithRetry(activeSources, stagingSources);
				if (sourcesMoved && !existsSync(activeSources) && existsSync(oldSources)) await renameWithRetry(oldSources, activeSources);
				if (palaceMoved && !existsSync(palace) && existsSync(oldPalace)) await renameWithRetry(oldPalace, palace);
			} catch (restoreError) {
				const original = error instanceof Error ? error.message : String(error);
				const restored = restoreError instanceof Error ? restoreError.message : String(restoreError);
				throw new Error(`${original}; source/index rollback failed: ${restored}`);
			}
			try { await removeWithRetry(staging); } catch { /* preserve original failure */ }
			try { await removeWithRetry(stagingSources); } catch { /* preserve original failure */ }
			throw error;
		}

		const warnings: string[] = [];
		if (finalizeSources) {
			try {
				const result = await finalizeSources(sourcesMoved ? oldSources : undefined);
				if (result) warnings.push(result);
			} catch (error) {
				warnings.push(`source archive cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		try { if (sourcesMoved) await removeWithRetry(oldSources); } catch (error) { warnings.push(`old source cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
		try { if (palaceMoved) await removeWithRetry(oldPalace); } catch (error) { warnings.push(`old index cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
		await onActivated?.();
		const warning = warnings.length > 0 ? `\n\nCleanup: ${warnings.join("; ")}` : "";
		return `Memory sources and Palace updated atomically.\n\n${buildResult}${warning}`;
	})();
}
