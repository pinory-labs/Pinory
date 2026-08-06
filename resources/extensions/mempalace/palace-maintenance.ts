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
	const { palace, build, validate, stopWorkers, cleanupLegacyBackups, onActivated } = options;
	return withPalaceOperation(palace, async () => {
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
	});
}
