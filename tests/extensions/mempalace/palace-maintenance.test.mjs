import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { rebuildPalaceTransaction, rebuildPalaceWithSources } from "../../../resources/extensions/mempalace/palace-maintenance.ts";

async function makeLivePalace() {
	const root = await mkdtemp(path.join(os.tmpdir(), "mempalace-maintenance-"));
	const palace = path.join(root, "palace");
	await mkdir(palace, { recursive: true });
	await writeFile(path.join(palace, "chroma.sqlite3"), "old", "utf8");
	return { root, palace };
}

test("builds beside live and stops workers before swapping the index", async () => {
	const { root, palace } = await makeLivePalace();
	try {
		const events = [];
		const result = await rebuildPalaceTransaction({
			palace,
			build: async (staging) => {
				events.push("build");
				await mkdir(staging, { recursive: true });
				await writeFile(path.join(staging, "chroma.sqlite3"), "new", "utf8");
				return "built";
			},
			validate: async (staging) => (await readdir(staging)).includes("chroma.sqlite3"),
			stopWorkers: async () => {
				events.push("stop");
				assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "old");
			},
		});

		assert.deepEqual(events, ["build", "stop"]);
		assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "new");
		assert.match(result, /Palace rebuilt atomically/);
		assert.equal((await readdir(root)).some((entry) => entry.includes(".old-") || entry.includes(".rebuild-")), false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("leaves live palace untouched when staged build fails", async () => {
	const { root, palace } = await makeLivePalace();
	try {
		await assert.rejects(
			rebuildPalaceTransaction({
				palace,
				build: async () => { throw new Error("mine failed"); },
				validate: () => true,
				stopWorkers: async () => { throw new Error("must not stop"); },
			}),
			/mine failed/,
		);
		assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "old");
		assert.equal((await readdir(root)).some((entry) => entry.includes(".rebuild-") || entry.includes(".old-")), false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("activates a caller-validated empty palace without a sqlite index", async () => {
	const { root, palace } = await makeLivePalace();
	try {
		await rebuildPalaceTransaction({
			palace,
			build: async (staging) => {
				await mkdir(staging, { recursive: true });
				await writeFile(path.join(staging, "mempalace.yaml"), "rooms: []", "utf8");
				return "empty";
			},
			validate: (staging) => !existsSync(path.join(staging, "chroma.sqlite3")) && existsSync(path.join(staging, "mempalace.yaml")),
			stopWorkers: async () => {},
		});
		assert.equal(await readFile(path.join(palace, "mempalace.yaml"), "utf8"), "rooms: []");
		assert.equal(existsSync(path.join(palace, "chroma.sqlite3")), false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("serializes concurrent rebuilds for one palace", async () => {
	const { root, palace } = await makeLivePalace();
	try {
		let active = 0;
		let maximum = 0;
		const run = (value) => rebuildPalaceTransaction({
			palace,
			build: async (staging) => {
				active++;
				maximum = Math.max(maximum, active);
				await mkdir(staging, { recursive: true });
				await writeFile(path.join(staging, "chroma.sqlite3"), value, "utf8");
				await new Promise((resolve) => setTimeout(resolve, 10));
				active--;
				return value;
			},
			validate: async (staging) => (await readdir(staging)).includes("chroma.sqlite3"),
			stopWorkers: async () => {},
		});

		await Promise.all([run("one"), run("two")]);
		assert.equal(maximum, 1);
		assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "two");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("source/index transaction keeps both old states when the staged build fails", async () => {
	const { root, palace } = await makeLivePalace();
	const sources = path.join(root, "inbox");
	try {
		await mkdir(sources, { recursive: true });
		await writeFile(path.join(sources, "old.jsonl"), "old", "utf8");
		await assert.rejects(
			rebuildPalaceWithSources({
				palace,
				activeSources: sources,
				build: async () => { throw new Error("staged source build failed"); },
				validate: () => true,
				stopWorkers: async () => { throw new Error("must not stop"); },
			}),
			/staged source build failed/,
		);
		assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "old");
		assert.equal(await readFile(path.join(sources, "old.jsonl"), "utf8"), "old");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("source/index transaction swaps active sources only after validation", async () => {
	const { root, palace } = await makeLivePalace();
	const sources = path.join(root, "inbox");
	try {
		await mkdir(sources, { recursive: true });
		await writeFile(path.join(sources, "old.jsonl"), "old", "utf8");
		await rebuildPalaceWithSources({
			palace,
			activeSources: sources,
			build: async (staging, stagedSources) => {
				await mkdir(staging, { recursive: true });
				await writeFile(path.join(staging, "chroma.sqlite3"), "new", "utf8");
				await mkdir(stagedSources, { recursive: true });
				await writeFile(path.join(stagedSources, "new.jsonl"), "new", "utf8");
				return "built";
			},
			validate: async (staging, stagedSources) => (await readdir(staging)).includes("chroma.sqlite3") && (await readdir(stagedSources)).includes("new.jsonl"),
			stopWorkers: async () => {},
		});
		assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "new");
		assert.deepEqual(await readdir(sources), ["new.jsonl"]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("source activation failure restores both live directories", async () => {
  const { root, palace } = await makeLivePalace();
  const sources = path.join(root, "inbox");
  try {
    await mkdir(sources);
    await writeFile(path.join(sources, "old.jsonl"), "old");
    await assert.rejects(rebuildPalaceWithSources({
      palace, activeSources: sources,
      build: async (staging, stagedSources) => {
        await mkdir(staging); await writeFile(path.join(staging, "chroma.sqlite3"), "new");
        await mkdir(stagedSources); return "built";
      },
      validate: async (_palace, stagedSources) => {
        // Simulate a staged source disappearing after validation.
        await rm(stagedSources, { recursive: true }); return true;
      },
      stopWorkers: async () => {},
    }));
    assert.equal(await readFile(path.join(palace, "chroma.sqlite3"), "utf8"), "old");
    assert.equal(await readFile(path.join(sources, "old.jsonl"), "utf8"), "old");
    assert.equal((await readdir(root)).some(item => item.includes(".old-")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("archive failure retains the old sources for recovery", async () => {
  const { root, palace } = await makeLivePalace();
  const sources = path.join(root, "inbox");
  try {
    await mkdir(sources); await writeFile(path.join(sources, "old.jsonl"), "old");
    const result = await rebuildPalaceWithSources({
      palace, activeSources: sources,
      build: async (staging, stagedSources) => {
        await mkdir(staging); await writeFile(path.join(staging, "chroma.sqlite3"), "new");
        await mkdir(stagedSources); return "built";
      },
      validate: () => true, stopWorkers: async () => {},
      finalizeSources: async () => { throw new Error("archive unavailable"); },
    });
    assert.match(result, /archive unavailable/);
    const retained = (await readdir(root)).find(item => item.startsWith("inbox.old-"));
    assert.ok(retained);
    assert.equal(await readFile(path.join(root, retained, "old.jsonl"), "utf8"), "old");
  } finally { await rm(root, { recursive: true, force: true }); }
});
