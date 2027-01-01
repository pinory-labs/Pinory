import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const worker = resolve("resources/extension-runtime/agent-filesystem-worker.mjs");

test("isolated filesystem worker enforces roots and supports the Pi file operations", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-filesystem-worker-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-filesystem-outside-"));
  const source = join(root, "docs", "note.txt");
  const outsideFile = join(outside, "private.txt");
  await mkdir(join(root, "docs"));
  await writeFile(source, "first line\nneedle here\nlast line\n");
  await writeFile(outsideFile, "outside");
  const workerClient = startWorker(root, false);
  try {
    const text = await workerClient.request({ operation: "readText", path: source, offset: 2, limit: 1 });
    assert.match(text.result.content[0].text, /^needle here\n/);
    assert.ok(!text.result.content[0].text.includes("first line"));
    assert.deepEqual(await workerClient.request({ operation: "readdir", path: join(root, "docs") }), [{ name: "note.txt", isDirectory: false }]);
    assert.deepEqual(await workerClient.request({ operation: "glob", path: root, pattern: "**/*.txt", ignore: ["**/node_modules/**"], limit: 10 }), [source]);
    const grep = await workerClient.request({ operation: "grep", path: root, pattern: "needle", context: 1 });
    assert.equal(grep.count, 1);
    assert.match(grep.text, /note\.txt:2: needle here/);
    await assert.rejects(workerClient.request({ operation: "writeFile", path: source, content: "blocked" }), /Write access was not authorized/);
    await assert.rejects(workerClient.request({ operation: "editText", path: source, edits: [] }), /Write access was not authorized/);
    await assert.rejects(workerClient.request({ operation: "undoWrite", path: source }), /Write access was not authorized/);
    await assert.rejects(workerClient.request({ operation: "readText", path: outsideFile }), /outside the authorized filesystem roots/);
    const large = join(root, "large.txt"), handle = await open(large, "w");
    try {
      await handle.write("visible first line\n");
      await handle.truncate(40 * 1024 * 1024);
    } finally { await handle.close(); }
    const first = await workerClient.request({ operation: "readText", path: large, limit: 1 });
    assert.match(first.result.content[0].text, /^visible first line\n/);
    assert.ok(JSON.stringify(first).length < 1024, "Worker returns the requested text, not the 40 MiB original");
  } finally {
    await workerClient.close();
  }

  const writableWorker = startWorker(root, true);
  try {
    await writableWorker.request({ operation: "writeFile", path: join(root, "new", "result.txt"), content: "written" });
    assert.equal(await readFile(join(root, "new", "result.txt"), "utf8"), "written");
    const original = await readFile(source);
    const { before, after, result } = await writableWorker.request({ operation: "editText", path: source,
      edits: [{ oldText: "needle here", newText: "edited here" }], checkpoint: true });
    assert.equal(before, original.toString("base64"));
    assert.match(result.content[0].text, /Successfully replaced/);
    assert.equal(after, "first line\nedited here\nlast line\n");
    assert.equal(await readFile(source, "utf8"), after);
    const expected = createHash("sha256").update(after).digest("hex");
    await assert.rejects(writableWorker.request({ operation: "undoWrite", path: outsideFile, before, expected }), /outside the authorized/);
    await writableWorker.request({ operation: "undoWrite", path: source, before, expected });
    assert.deepEqual(await readFile(source), original);
  } finally {
    await writableWorker.close();
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

function startWorker(root: string, writable: boolean) {
  const policy = Buffer.from(JSON.stringify({ roots: [root], projectRoot:root, writable })).toString("base64url");
  const child = spawn(process.execPath, [worker, policy], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  let nextId = 0;
  lines.on("line", line => {
    const result = JSON.parse(line);
    const item = pending.get(result.id);
    if (!item) return;
    pending.delete(result.id);
    if (result.ok) item.resolve(result.value);
    else item.reject(Object.assign(new Error(result.error?.message ?? "Worker error"), { code: result.error?.code }));
  });
  child.stderr.on("data", chunk => process.stderr.write(chunk));
  child.once("close", () => {
    for (const item of pending.values()) item.reject(new Error("Worker exited"));
    pending.clear();
  });
  return {
    request<T = any>(request: Record<string, unknown>): Promise<T> {
      const id = ++nextId;
      return new Promise<T>((resolveRequest, rejectRequest) => {
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
        child.stdin.write(JSON.stringify({ ...request, id }) + "\n");
      });
    },
    async close() {
      lines.close();
      child.stdin.end();
      if (child.exitCode === null) await new Promise<void>(resolveClose => child.once("close", () => resolveClose()));
    }
  };
}
