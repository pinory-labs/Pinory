import { readFile, writeFile, rename, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Serialize writes to one project's private file, not all projects.
const writes = new Map();

export async function handleHttp({ context }) {
  const { request, response } = context;
  if (request.method !== "POST") {
    response.writeHead(405, { allow: "POST" }).end();
    return;
  }
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 1024 * 1024) { response.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const directory = context.pinory.data.project;
    const file = join(directory, "items.json");
    await mkdir(directory, { recursive: true });
    let items;
    if (input.action === "read") {
      await writes.get(file);
      try { items = JSON.parse(await readFile(file, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; items = []; }
    } else if (input.action === "save") {
      items = input.items;
      if (!Array.isArray(items) || items.length > 10000 || items.some(item =>
        !item || typeof item.id !== "string" || item.id.length > 100 ||
        typeof item.title !== "string" || item.title.length > 200 || typeof item.done !== "boolean"
      )) throw Error("Invalid list");
      const task = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
        const stage = file + "." + randomUUID();
        try { await writeFile(stage, JSON.stringify(items)); await rename(stage, file); }
        finally { await rm(stage, { force: true }); }
      });
      writes.set(file, task);
      try { await task; }
      finally { if (writes.get(file) === task) writes.delete(file); }
    } else throw Error("Unknown action");
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ items }));
  } catch {
    response.writeHead(400, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "清单操作失败，请检查输入后重试。" }));
  }
}
