import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	migrateLegacySources,
	readActiveMemories,
	readActiveMemorySources,
	sourceFingerprint,
	writeMemorySource,
} from "./memory-store.ts";

test("active memory listing ignores nested archived sources and keeps stable IDs", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "mempalace-store-"));
	try {
		const inbox = path.join(root, "inbox");
		await writeMemorySource(inbox, {
			memoryId: "11111111-1111-4111-8111-111111111111",
			scope: "local",
			content: "keep this",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		await mkdir(path.join(inbox, ".archived"), { recursive: true });
		await writeFile(path.join(inbox, ".archived", "old.jsonl"), JSON.stringify({
			type: "human",
			memoryId: "22222222-2222-4222-8222-222222222222",
			scope: "local",
			message: { role: "user", content: "Please remember this local long-term memory:\nold" },
		}) + "\n", "utf8");

		const records = await readActiveMemories(inbox, "local");
		assert.deepEqual(records, [{
			memoryId: "11111111-1111-4111-8111-111111111111",
			scope: "local",
			content: "keep this",
			createdAt: "2026-01-01T00:00:00.000Z",
		}]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("legacy active files and nested archives migrate outside the active source", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "mempalace-store-"));
	try {
		const inbox = path.join(root, "inbox");
		const archive = path.join(root, "archive");
		await mkdir(path.join(inbox, ".archived"), { recursive: true });
		await writeFile(path.join(inbox, "legacy.jsonl"), [
			JSON.stringify({ type: "human", message: { role: "user", content: "Please remember this local long-term memory:\nfirst" } }),
			JSON.stringify({ type: "assistant", message: { role: "assistant", content: "recorded" } }),
		].join("\n") + "\n", "utf8");
		await writeFile(path.join(inbox, ".archived", "old.jsonl"), "old\n", "utf8");

		const result = await migrateLegacySources(inbox, archive, "local");
		assert.equal(result.migrated, true);
		const records = await readActiveMemorySources(inbox, "local");
		assert.equal(records.length, 1);
		assert.match(records[0].memoryId, /^[0-9a-f-]{36}$/);
		assert.equal(records[0].legacy, false);
		assert.equal((await readFile(records[0].filePath, "utf8")).includes(records[0].memoryId), true);
		assert.equal((await sourceFingerprint(inbox, "local")).length, 64);
		assert.equal((await readActiveMemorySources(path.join(archive), "local")).some((record) => record.content === "old"), false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
