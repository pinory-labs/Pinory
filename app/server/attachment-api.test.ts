import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { uploadPreparedAttachment } from "../ui/app/attachment-upload.ts";
import { attachmentImageUrl, chatImageUrl, resolveMediaUrl } from "../ui/app/media-url.ts";
import { svgImagePreviewMaxBytes } from "../../resources/extension-runtime/browser-image-formats.ts";
import { encodePngRgba, readImageMetadataFromHeader } from "rastermill";
import { isolatedEnvironment } from "../../tests/verification/context.mjs";

const root = mkdtempSync(join(tmpdir(), "pinory-attachment-api-"));
Object.assign(process.env, isolatedEnvironment(root));
const { appHomeDir } = await import("../core/paths.ts");
assert.equal(appHomeDir, process.env.PINORY_HOME, "verification must not open the live project registry");
const { messageDisplayBlocks, messageImageSrc, normalizeEventMessage } = await import("../ui/app/workspace-message-format.ts");
const directory = join(root, "project");
mkdirSync(directory);
const { handleAttachmentApi } = await import("./attachment-api.ts");
const { HttpError, sendJson } = await import("./http.ts");
const { clearSecurityRuntime } = await import("../core/security/runtime.ts");
const { extractMessage } = await import("../core/session-message-projection.ts");
const { writeProjectRuntimeSettings } = await import("../core/project-settings.ts");
const { readProjectSecuritySettings } = await import("../core/project-store.ts");
const { addProject } = await import("../core/project-store.ts");
const { workspaceAccess } = await import("../core/workspace-access.ts");
const { createSharedFileReference } = await import("../../resources/extension-runtime/file-references.mjs");
const { closeControlPlane } = await import("../core/control-plane/index.ts");
after(() => { clearSecurityRuntime(); closeControlPlane(); rmSync(root, { recursive: true, force: true }); });

async function serve(t: test.TestContext) {
  const server = createServer((request, response) => {
    void handleAttachmentApi({ request, response,
      url: new URL(request.url!, "http://localhost"),
      findProject: id => id === "p" ? { id, path: directory, ...readProjectSecuritySettings(directory) } : undefined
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
      name, mimeType, content: new Blob([content], { type: mimeType })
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

test("workspace browser attachments stream a file larger than the App copy limit", async t => {
  const origin = await serve(t);
  const content = new Uint8Array(24 * 1024 * 1024).fill(73);
  content.set([19, 21, 27], content.length - 3);
  const result = await uploadPreparedAttachment(`${origin}/api/attachments?operation=upload`, {
    name: "large-attachment.bin", mimeType: "application/octet-stream", content: new Blob([content]),
  }, "p");
  assert.equal(result.status, 200, await result.clone().text());
  const { relativePath } = await result.json();
  const download = await fetch(origin + "/api/attachments?" + new URLSearchParams({
    operation: "download", projectId: "p", path: relativePath,
  }));
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-length"), String(content.length));
  const digest = createHash("sha256");
  for await (const chunk of download.body! as unknown as AsyncIterable<Uint8Array>) digest.update(chunk);
  assert.equal(digest.digest("hex"), createHash("sha256").update(content).digest("hex"));
});

test("chat preview shrinks a large upload without writing a second image", async t => {
  const origin = await serve(t);
  const pixels = Buffer.alloc(1800 * 1800 * 4, 255);
  const original = encodePngRgba(pixels, 1800, 1800, 0);
  const response = await uploadPreparedAttachment(`${origin}/api/attachments?operation=upload`, {
    name: "large-original.png", mimeType: "image/png", content: new Blob([new Uint8Array(original)])
  }, "p");
  assert.equal(response.status, 200);
  const { relativePath } = await response.json();
  const snapshot = readdirSync(directory, { recursive: true });
  const url = origin + resolveMediaUrl(relativePath, "p", directory);
  const previewUrl = origin + chatImageUrl(resolveMediaUrl(relativePath, "p", directory));
  const thumbnail = await fetch(previewUrl);
  assert.equal(thumbnail.status, 200, await thumbnail.clone().text());
  const bytes = Buffer.from(await thumbnail.arrayBuffer());
  assert.ok(bytes.length < original.length / 4);
  assert.equal(readImageMetadataFromHeader(bytes)?.width, 960);
  assert.equal((await fetch(previewUrl, { headers: { "If-None-Match": thumbnail.headers.get("etag")! } })).status, 304);
  const downloaded = await fetch(url);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), original);
  assert.deepEqual(readdirSync(directory, { recursive: true }), snapshot);
});

test("a path-only user attachment loads the original PNG in both project modes", async t => {
  const origin = await serve(t);
  const data = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=", "base64");
  const upload = await uploadPreparedAttachment(`${origin}/api/attachments?operation=upload`, {
    name: "path only.png", mimeType: "image/png", content: new Blob([data], { type: "image/png" })
  }, "p");
  assert.equal(upload.status, 200);
  const { relativePath } = await upload.json();
  const message = extractMessage({ role: "user", content: [
    { type: "text", text: `<file name="${relativePath}">参考图路径</file>` },
    { type: "text", text: "[图片见原文件]", pinoryImage: {
      digest: createHash("sha256").update(data).digest("hex"), mimeType: "image/png", encodedBytes: data.toString("base64").length, source: { path: relativePath }
    } }
  ] });
  assert.ok(message);
  const images = messageDisplayBlocks(normalizeEventMessage(message, "file-reference")!).filter(block => block.type === "image");
  assert.equal(images.length, 1);
  t.after(() => writeProjectRuntimeSettings(directory, { executionMode: "project-isolated" }));
  for (const executionMode of ["host-unrestricted", "project-isolated"] as const) {
    writeProjectRuntimeSettings(directory, { executionMode });
    const response = await fetch(origin + messageImageSrc(images[0]!, "p", directory));
    assert.equal(response.status, 200, executionMode);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
  }
});

test("internal image paths are unavailable through all attachment views in both project modes", async t => {
  const origin = await serve(t);
  const paths = [`.pi/media-cache/${"a".repeat(24)}.png`, ".pi/private/internal.png", ".pi/private/internal.svg"];
  for (const path of paths) {
    mkdirSync(join(directory, path, ".."), { recursive: true });
    writeFileSync(join(directory, path), "private");
  }
  t.after(() => writeProjectRuntimeSettings(directory, { executionMode: "project-isolated" }));
  for (const executionMode of ["project-isolated", "host-unrestricted"] as const) {
    writeProjectRuntimeSettings(directory, { executionMode });
    for (const path of paths) {
      const url = resolveMediaUrl(path, "p", directory);
      for (const [target, method] of [[url, "GET"], [url,"HEAD"], [chatImageUrl(url), "GET"],
        [`/api/attachments?operation=inspect&projectId=p&path=${encodeURIComponent(path)}`, "GET"]]) {
        const response = await fetch(origin + target, { method });
        assert.equal(response.status, 403, `${method} ${target} in ${executionMode}`);
      }
    }
  }
  const missing = await fetch(origin + resolveMediaUrl("missing.png", "p", directory));
  assert.equal(missing.status, 404);
  assert.ok(!(await missing.text()).includes(directory));
});

test("old SVG messages retain vector previews, private revalidation and exact downloads", async t => {
  const origin = await serve(t);
  const path = "history figure.SVG";
  const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"><rect width="24" height="16"/></svg>';
  writeFileSync(join(directory, path), source);
  const found = new Set<string>();
  for (const message of [
    { role: "assistant", content: `![Figure](<${path}>)` },
    { role: "user", content: `<file name="${path}">Figure</file>` }
  ]) {
    const history = extractMessage(message);
    assert.ok(history);
    const images = messageDisplayBlocks(history).filter(block => block.type === "image");
    assert.equal(images.length, 1);
    found.add(messageImageSrc(images[0]!, "p", directory));
  }
  assert.deepEqual([...found], [attachmentImageUrl("p", path)]);
  const inline = origin + [...found][0]!;
  const preview = chatImageUrl(inline.slice(origin.length));
  for (const url of [inline, origin + preview]) {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/svg+xml");
    assert.match(response.headers.get("content-security-policy") ?? "", /^sandbox; default-src 'none'/);
    assert.equal(await response.text(), source);
    if (url.endsWith("variant=chat")) {
      const etag = response.headers.get("etag");
      assert.ok(etag);
      assert.equal((await fetch(url, { headers: { "If-None-Match": etag } })).status, 304);
    }
  }
  const original = await fetch(inline.replace("&inline=1", ""));
  assert.match(original.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.equal(await original.text(), source);
  const largePath = "large.svg";
  writeFileSync(join(directory, largePath), Buffer.alloc(svgImagePreviewMaxBytes + 1));
  assert.equal((await fetch(origin + chatImageUrl(attachmentImageUrl("p", largePath)))).status, 413);
});

test("chat clicks inspect and open an authorized native screenshot or an isolated project file", async t => {
  const origin = await serve(t);
  const original = encodePngRgba(Buffer.alloc(16, 255), 2, 2);
  const name = "chat picture.png";
  writeFileSync(join(directory, name), original);
  const outside = join(root, "other work", name);
  mkdirSync(join(root, "other work")); writeFileSync(outside, original);
  const inspect = (path: string, scope: "native" | "project") => fetch(origin + "/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId: "p", path, scope }));
  t.after(() => writeProjectRuntimeSettings(directory, { executionMode: "project-isolated" }));
  const click = (href: string) => fetch(origin + "/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId: "p", href }));
  for (const executionMode of ["host-unrestricted", "project-isolated", "host-unrestricted"] as const) {
    writeProjectRuntimeSettings(directory, { executionMode });
    const ref = executionMode === "host-unrestricted" ? outside : "/workspace/" + name;
    const resolved = await click(ref + "#L7");
    assert.equal(resolved.status, 200, await resolved.clone().text());
    assert.equal(resolved.headers.get("cache-control"), "no-store");
    const file = await resolved.json();
    assert.equal(file.scope, executionMode === "host-unrestricted" ? "native" : "project");
    assert.equal(file.fragment, "L7");
    assert.equal(file.line, 7);
    assert.equal(file.name, name);
    assert.equal(file.mimeType, "image/png");
    const url = attachmentImageUrl("p", file.path, file.scope);
    const response = await fetch(origin + url);
    assert.equal(response.status, 200); assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(original));
    assert.equal((await inspect("missing/screenshot.png", "project")).status, 404);
    if (executionMode === "project-isolated") {
      assert.equal(file.path, name);
      assert.equal((await inspect(outside, "native")).status, 403);
      assert.equal((await inspect(outside, "project")).status, 403);
      assert.equal((await fetch(origin + attachmentImageUrl("p", outside, "native"))).status, 403);
      for (const href of [outside + "#L7", "/tmp/chat%20picture.png", "/workspace/../tmp/chat%20picture.png", "D:/output/movie.mp4"]) {
        const denied = await click(href);
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).code, "outside-project");
      }
    }
  }
});

test("chat inspection preserves site entries and decodes only Markdown references", async t => {
  const origin = await serve(t);
  const inspect = (params: Record<string, string>) => fetch(origin + "/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId: "p", ...params }));
  const name = "literal%20#1.html";
  mkdirSync(join(directory, "dist", "en"), { recursive: true });
  const path = "dist/en/" + name;
  writeFileSync(join(directory, path), "preview");
  writeFileSync(join(directory, "dist/en/index.html"), "home");
  const entry = await (await inspect({ href: "pinory-site:dist?entry=en/index.html#intro" })).json();
  assert.equal(entry.path, "dist/en/index.html");
  assert.equal(entry.siteEntry, "en/index.html");
  assert.equal(entry.fragment, "intro");
  const references: Record<string, string>[] = [{ path, scope: "project" }, { href: "dist/en/" + encodeURIComponent(name) }];
  for (const params of references) {
    const file = await (await inspect(params)).json();
    assert.equal(file.path, path);
    assert.equal(file.scope, "project");
  }
  const invalid: Record<string, string>[] = [{ href: "" }, { href: "https://example.org" }, { href: path, path }, { href: path, scope: "native" }];
  for (const params of invalid)
    assert.equal((await inspect(params)).status, 400);
});

test("opening a folder reference reads the authorized original, not a same-named project file", async t => {
  const origin = await serve(t);
  const ownerDir = join(root, "share-owner");
  const original = join(ownerDir, "Attachments");
  mkdirSync(original, { recursive: true });
  const owner = addProject(ownerDir), recipient = addProject(directory);
  writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
  const name = "\u6296\u97f3\u5f85\u53d1\u8d27 [2] #%20.xlsx";
  writeFileSync(join(original, name), "shared original");
  mkdirSync(join(directory, "Attachments"), { recursive: true });
  writeFileSync(join(directory, "Attachments", name), "project copy");
  const share = await workspaceAccess.save(owner.path, { name: "attachments", path: original,
    participants: [{ projectId: recipient.id, projectPath: directory, access: "read" }] });
  await workspaceAccess.respond(directory, share.id, share.revision, "accepted");
  const reference = createSharedFileReference(share.id, name);
  const inspect = (href: string) => fetch(origin + "/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId: "p", href }));
  const resolved = await inspect("@" + reference);
  assert.equal(resolved.status, 200, await resolved.clone().text());
  const file = await resolved.json();
  assert.equal(file.path, reference);
  assert.equal(file.name, name);
  assert.equal(file.scope, "shared");
  const download = () => fetch(origin + "/api/attachments?" + new URLSearchParams({ operation: "download", projectId: "p", path: file.path, scope: file.scope }));
  assert.equal(await (await download()).text(), "shared original");
  const local = await inspect(`@Attachments/${name}`);
  assert.equal((await local.json()).path, `Attachments/${name}`);
  const accepted = workspaceAccess.owned(owner.path).find(item => item.id === share.id)!;
  await workspaceAccess.remove(owner.path, share.id, accepted.revision);
  assert.equal((await inspect("@" + reference)).status, 404);
  assert.equal((await download()).status, 404);
});

test("a single-file share never admits a sibling and revocation interrupts a download", async t => {
  const origin = await serve(t);
  const ownerDir = join(root, "single-share-owner");
  mkdirSync(ownerDir);
  const owner = addProject(ownerDir), recipient = addProject(directory);
  writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
  const file = join(ownerDir, "large.bin"), size = 32 * 1024 * 1024;
  writeFileSync(file, Buffer.alloc(size, 23));
  writeFileSync(join(ownerDir, "private.bin"), "sibling");
  const share = await workspaceAccess.save(owner.path, { name: "one file", path: file,
    participants: [{ projectId: recipient.id, projectPath: directory, access: "read" }] });
  await workspaceAccess.respond(directory, share.id, share.revision, "accepted");
  const accepted = workspaceAccess.owned(owner.path).find(item => item.id === share.id)!;
  const download = (relativePath = "", headers?: HeadersInit) => fetch(origin + "/api/attachments?" + new URLSearchParams({
    operation: "download", projectId: "p", path: createSharedFileReference(share.id, relativePath), scope: "shared",
  }), { headers });
  assert.equal((await download("private.bin")).status, 404);
  const tail = await download("", { Range: "bytes=-2" });
  assert.equal(tail.status, 206);
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), new Uint8Array([23, 23]));

  const started = await download();
  assert.equal(started.status, 200);
  const reader = started.body!.getReader();
  const first = await reader.read();
  assert.ok(first.value && first.value.length > 0 && first.value.length < size);
  await workspaceAccess.remove(owner.path, share.id, accepted.revision);
  await assert.rejects(async () => { while (!(await reader.read()).done) { /* Consume until the transfer is cut off. */ } });
  assert.equal((await download()).status, 404);
});

test('old base64 upload envelopes are rejected instead of silently retained', async t => {
  const origin = await serve(t);
  const response=await fetch(origin+'/api/attachments?operation=upload',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'p',name:'legacy.txt',contentBase64:'eA=='})});
  assert.equal(response.status,400);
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

test("inline HTML attachments cannot execute as the workspace origin", async t => {
  const origin = await serve(t);
  const name = "inline-attachment.html";
  const html = "<!doctype html><title>Attachment</title>";
  writeFileSync(join(directory, name), html);
  const response = await fetch(origin + "/api/attachments?" + new URLSearchParams({
    operation: "download", projectId: "p", path: name, inline: "1",
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal(await response.text(), html);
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
