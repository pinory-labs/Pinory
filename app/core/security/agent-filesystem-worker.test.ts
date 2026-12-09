import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
    assert.equal(Buffer.from(await workerClient.request({ operation: "readFile", path: source }), "base64").toString("utf8"),
      "first line\nneedle here\nlast line\n");
    assert.deepEqual(await workerClient.request({ operation: "readdir", path: join(root, "docs") }), [{ name: "note.txt", isDirectory: false }]);
    assert.deepEqual(await workerClient.request({ operation: "glob", path: root, pattern: "**/*.txt", ignore: ["**/node_modules/**"], limit: 10 }), [source]);
    const grep = await workerClient.request({ operation: "grep", path: root, pattern: "needle", context: 1 });
    assert.equal(grep.count, 1);
    assert.match(grep.text, /note\.txt:2: needle here/);
    await assert.rejects(workerClient.request({ operation: "writeFile", path: source, content: Buffer.from("blocked").toString("base64") }), /Write access was not authorized/);
    await assert.rejects(workerClient.request({ operation: "undoWrite", path: source }), /Write access was not authorized/);
    await assert.rejects(workerClient.request({ operation: "readFile", path: outsideFile }), /outside the authorized filesystem roots/);
  } finally {
    await workerClient.close();
  }

  const writableWorker = startWorker(root, true);
  try {
    await writableWorker.request({ operation: "writeFile", path: join(root, "new", "result.txt"), content: Buffer.from("written").toString("base64") });
    assert.equal(await readFile(join(root, "new", "result.txt"), "utf8"), "written");
    const original = await readFile(source);
    const content = Buffer.from("edited");
    const { before } = await writableWorker.request({ operation: "writeFile", path: source, content: content.toString("base64"), checkpoint:true });
    assert.equal(before, original.toString("base64"));
    const expected = createHash("sha256").update(content).digest("hex");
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
