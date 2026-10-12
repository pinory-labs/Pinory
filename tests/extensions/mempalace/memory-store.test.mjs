import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	readActiveMemories,
	readActiveMemorySources,
	sourceFingerprint,
	writeMemorySource,
} from "../../../resources/extensions/mempalace/memory-store.ts";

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

test("malformed memory IDs fail without rewriting stored sources", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mempalace-store-"));
  try {
    const inbox = path.join(root, "inbox");
    await mkdir(inbox);
    const file = path.join(inbox, "broken.jsonl");
    const bytes = JSON.stringify({ type: "human", message: { role: "user", content: "existing memory" } }) + "\n";
    await writeFile(file, bytes);
    await assert.rejects(readActiveMemories(inbox, "local"), /Invalid memory record/);
    assert.equal(await readFile(file, "utf8"), bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("memory fingerprints stay stable across repeated reads", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mempalace-store-"));
  try {
    await writeMemorySource(root, { memoryId: "11111111-1111-4111-8111-111111111111", scope: "local", content: "memory", createdAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(await sourceFingerprint(root, "local"), await sourceFingerprint(root, "local"));
    assert.equal((await readActiveMemorySources(root, "global"))[0].scope, "global");
  } finally { await rm(root, { recursive: true, force: true }); }
});
