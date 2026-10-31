import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { uploadPreparedAttachment } from "../ui/app/attachment-upload.ts";
// @ts-expect-error Verification helpers also run without a TypeScript loader.
import { isolatedEnvironment } from "../../tests/verification/context.mjs";

const root = mkdtempSync(join(tmpdir(), "pinory-attachment-api-"));
Object.assign(process.env, isolatedEnvironment(root));
const directory = join(root, "project");
mkdirSync(directory);
const { handleAttachmentApi } = await import("./attachment-api.ts");
const { HttpError, sendJson } = await import("./http.ts");
const { clearSecurityRuntime } = await import("../core/security/runtime.ts");
after(() => { clearSecurityRuntime(); rmSync(root, { recursive: true, force: true }); });

async function serve(t: test.TestContext) {
  const server = createServer((request, response) => {
    void handleAttachmentApi({ request, response,
      url: new URL(request.url!, "http://localhost"),
      findProject: id => id === "p" ? { id, path: directory } : undefined
    }).catch(error => sendJson(response, error instanceof HttpError ? error.statusCode : 500, { error: String(error) }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("the composer uploads images and files through the attachment endpoint", async t => {
  const origin = await serve(t);
  for (const [name, mimeType, content] of [
    ["参考图 #1&2.png", "image/png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=", "base64")],
    ["notes.txt", "text/plain", Buffer.from("附件内容")],
    ["settings.json", "application/json", Buffer.from('{"answer":42}')],
    ["unfinished.json", "application/json", Buffer.from('{"unfinished":')],
    ["archive.bin", "application/octet-stream", Buffer.from([0, 255, 42, 13, 10])]
  ] as const) {
    const response = await uploadPreparedAttachment(`${origin}/api/attachments?operation=upload`, {
      name, mimeType, content: new Blob([content], { type: mimeType }), optimized: false
    }, "p");
    assert.equal(response.status, 200, await response.clone().text());
    const uploaded = await response.json();
    assert.equal(uploaded.name, name);
    assert.equal(uploaded.mimeType, mimeType);
    assert.equal(uploaded.relativePath, `Attachments/${name}`);
    assert.deepEqual(readFileSync(uploaded.path), content);
    const downloaded = await fetch(`${origin}/api/attachments?operation=download&projectId=p&path=${encodeURIComponent(uploaded.relativePath)}`);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), content);
  }
});

test("temporary image uploads retain their operation and type", async t => {
  const origin = await serve(t);
  const response = await uploadPreparedAttachment(`${origin}/api/attachments?operation=upload-temp`, {
    name: "optimized.webp", mimeType: "image/webp", content: new Blob(["optimized image"]), optimized: true
  }, "p");
  assert.equal(response.status, 200, await response.clone().text());
  const uploaded = await response.json();
  assert.equal(uploaded.relativePath, ".pi/tmp/optimized.webp");
  assert.equal(uploaded.mimeType, "image/webp");
  assert.equal(readFileSync(uploaded.path, "utf8"), "optimized image");
});

test("legacy JSON attachment requests remain supported", async t => {
  const origin = await serve(t);
  const response = await fetch(`${origin}/api/attachments?operation=upload`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "p", name: "legacy.txt", mimeType: "text/plain", contentBase64: Buffer.from("legacy content").toString("base64") })
  });
  assert.equal(response.status, 200, await response.clone().text());
  const uploaded = await response.json();
  assert.equal(uploaded.mimeType, "text/plain");
  assert.equal(readFileSync(uploaded.path, "utf8"), "legacy content");
});

test("inline video supports Safari byte requests and HEAD without downloading the whole file", async t => {
  const origin = await serve(t);
  const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  writeFileSync(join(directory, "video.mp4"), bytes);
  const url = origin + "/api/attachments?operation=download&projectId=p&path=video.mp4&inline=1";
  for (const [range, start, end] of [["bytes=0-1", 0, 1], ["bytes=500-", 500, 999], ["bytes=-25", 975, 999], ["bytes=990-2000", 990, 999]] as const) {
    const response = await fetch(url, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "bytes " + start + "-" + end + "/1000");
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(response.headers.get("content-type"), "video/mp4");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "1000");
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  for (const range of ["bytes=1000-", "bytes=50-40", "bytes=-0"]) {
    const response = await fetch(url, { headers: { Range: range } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get("content-range"), "bytes */1000");
    await response.arrayBuffer();
  }
});

test("file action metadata resolves project files and rejects missing/outside paths", async t => {
  const origin = await serve(t);
  mkdirSync(join(directory, "reports"), { recursive: true });
  writeFileSync(join(directory, "reports/中文 #1.md"), "# File action test");
  const info = await fetch(origin + "/api/attachments?operation=inspect&projectId=p&path=" + encodeURIComponent("reports/中文 #1.md"));
  assert.equal(info.status, 200);
  const value = await info.json();
  assert.equal(value.path, "reports/中文 #1.md"); assert.equal(value.name, "中文 #1.md");
  assert.ok(value.targets.some((target: { key: string }) => target.key === "pinory-files:files"));
  assert.equal(value.associationType, ".md");
  for (const path of ["../secret", "not-here.md", "F:/somewhere/file.md", "/etc/passwd"]) {
    const response = await fetch(origin + "/api/attachments?operation=inspect&projectId=p&path=" + encodeURIComponent(path));
    assert.ok(response.status >= 400, path);
  }
});

test("workspace files can be handed to an App and released without a source App", async t => {
  const origin = await serve(t);
  writeFileSync(join(directory, "handoff.txt"), "workspace original");
  const info = await (await fetch(origin + "/api/attachments?operation=inspect&projectId=p&path=handoff.txt")).json();
  const targetKey = info.targets[0].key;
  const created = await fetch(origin + "/api/attachments?operation=handoff", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: "p", path: "handoff.txt", targetKey }) });
  assert.equal(created.status, 200);
  const handoff = await created.json();
  const { discoverApps } = await import("../core/apps/registry.ts");
  const { consumeFileHandoff } = await import("../core/apps/file-handoffs.ts");
  const target = discoverApps(directory).find(app => app.key === targetKey)!;
  const content = consumeFileHandoff(handoff.id, target, directory);
  assert.equal(Buffer.from(content.contentBase64, "base64").toString(), "workspace original");
  const released = await fetch(origin + "/api/attachments?operation=release-handoff", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: "p", handoffId: handoff.id }) });
  assert.equal(released.status, 200);
  assert.throws(() => consumeFileHandoff(handoff.id, target, directory), /unavailable|expired/);
  assert.equal(readFileSync(join(directory, "handoff.txt"), "utf8"), "workspace original");
});

test("installed package source can be inspected/downloaded but private files stay blocked", async t => {
  const origin = await serve(t), pkg = join(directory, ".pi/apps/code-fixture");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "app.json"), JSON.stringify({ id: "code-fixture" }));
  writeFileSync(join(pkg, "runtime.mjs"), "export const fixture = 42;");
  writeFileSync(join(pkg, "auth.json"), '{"secret":"must-not-be-exposed"}');
  for (const operation of ["inspect", "download"]) {
    const query = `${origin}/api/attachments?operation=${operation}&projectId=p&path=`;
    const response = await fetch(query + encodeURIComponent(".pi/apps/code-fixture/runtime.mjs"));
    assert.equal(response.status, 200, await response.clone().text());
    if (operation === "download") assert.equal(await response.text(), "export const fixture = 42;");
    for (const path of [".pi/apps/code-fixture/auth.json", ".pi/settings.json"]) {
      const denied = await fetch(query + encodeURIComponent(path));
      assert.notEqual(denied.status, 200);
      assert.doesNotMatch(await denied.text(), /must-not-be-exposed/);
    }
  }
});
