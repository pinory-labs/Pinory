import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleFileApi } from "../../../resources/apps/pinory-files/runtime/file-api.ts";

test("Files uploads leave shared chat attachments intact and the unused temporary upload route is absent", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-upload-ownership-"));
  const shared = join(projectDir, ".pi", "tmp"); mkdirSync(shared, { recursive: true });
  const attachment = join(shared, "chat-owned.txt"); writeFileSync(attachment, "Chat attachment");
  const old = new Date(Date.now() - 20 * 86400000); utimesSync(attachment, old, old);
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, "http://127.0.0.1"),
      project: { id: "fixture", path: projectDir }, access: async () => {}, onProjectFilesChanged: async () => {} })
      .then(handled => { if (!handled) response.writeHead(404).end(); })
      .catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const body = JSON.stringify({ name: "uploaded.txt", directory: "", contentBase64: Buffer.from("App upload").toString("base64") });
  try {
    assert.equal((await fetch(base + "/?operation=upload-temp", { method: "POST", body })).status, 404);
    const result = await fetch(base + "/?operation=upload", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(result.status, 200, await result.text());
    assert.equal(readFileSync(join(projectDir, "uploaded.txt"), "utf8"), "App upload");
    assert.equal(readFileSync(attachment, "utf8"), "Chat attachment");
    const download = await fetch(base + "/?operation=download&path=uploaded.txt");
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "App upload");
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    rmSync(projectDir, { recursive: true, force: true });
  }
});
