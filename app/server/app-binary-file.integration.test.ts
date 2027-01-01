import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { appBinaryDiagnosticHeader, appBinaryFileEndpoint, appBinaryFileHeader } from "../../resources/extension-runtime/app-binary-file-contract.ts";
import { appFileStagingLocation } from "../core/project-storage-location.ts";
import { openControlPlane } from "../core/control-plane/index.ts";
import { WorkspaceAccessStore } from "../core/workspace-access.ts";
import { createSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { localBinaryStorage } from "../core/security/local-binary-storage.ts";
import { resolveContainerEngine } from "../core/security/sandbox/container-engine.ts";
import { runContainerCommand } from "../core/security/sandbox/container-command.ts";
import { projectContainerName, projectContainers } from "../core/security/sandbox/project-containers.ts";
import { startFileProtocolServer, testFileProtocols } from "../../tests/fixtures/file-protocol-server.ts";

test("authenticated App views stream binary documents through the real Core without broadening authority", {
  skip: !localBinaryStorage() && "No managed local storage adapter is installed",
  timeout: 360_000,
}, async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "pinory-app-file-")), home = join(root, "home"), project = join(root, "project");
  const isolated = join(root, "isolated");
  const stage = join(home, ...appFileStagingLocation(project, home).parts);
  const editorPath = process.env.PINORY_BINARY_TEST_EDITOR;
  const protocolImage = process.env.PINORY_TEST_NATIVE_IMAGE;
  const smbImage = process.env.PINORY_TEST_SMB_IMAGE;
  for (const dir of [project, isolated]) {
    const appPath = join(dir, ".pi", "apps", "fixture");
    mkdirSync(appPath, { recursive: true });
    writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ approvalMode: "trusted" }));
    writeFileSync(join(appPath, "app.json"), JSON.stringify({ id: "fixture", name: "File fixture", apps: [
      { id: "page", label: "File fixture", connection: "page", entry: "page.html", instanceScope: "project" },
    ] }));
    writeFileSync(join(appPath, "page.html"), "<!doctype html><title>File fixture</title>");
  }
  if (editorPath) cpSync(editorPath, join(project, ".pi", "apps", "pinory-wasi-worker-example"), { recursive: true });
  provisionProjects(home, [
    { id: "binary", name: "Binary fixture", path: project, summary: "", executionMode: "host-unrestricted" },
    { id: "isolated", name: "Isolated fixture", path: isolated, summary: "", executionMode: "project-isolated" },
  ]);
  const settings = disabledBuiltinExtensions();
  settings.apps.entries["pinory-files"] = { enabled: true };
  if (protocolImage) settings.plugins.entries["pi-secrets-local"] = { enabled: true };
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify(settings));

  const portProbe = createServer();
  portProbe.listen(0, "127.0.0.1"); await once(portProbe, "listening");
  const port = (portProbe.address() as { port: number }).port;
  await new Promise<void>(done => portProbe.close(() => done()));
  const origin = "http://127.0.0.1:" + port;
  const proc = spawn(process.execPath, ["--experimental-strip-types", resolve("app/server/server.ts")], {
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "", phase = "Core startup";
  proc.stdout.on("data", chunk => { log += chunk; });
  proc.stderr.on("data", chunk => { log += chunk; });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill(); await once(proc, "exit"); }
    if (phase) t.diagnostic(`${phase}\n${log.slice(-8000)}`);
    if (process.platform === "linux" && protocolImage) await projectContainers.removeProject(isolated);
    rmSync(root, { recursive: true, force: true });
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try { if ((await fetch(origin + "/api/auth/status")).ok) break; } catch { /* Core not listening yet. */ }
    assert.ok(Date.now() < deadline && proc.exitCode === null, `Core did not reach its readiness route.\n${log}`);
    await new Promise(done => setTimeout(done, 100));
  }
  const owner = await ownerClient(origin);
  const post = (path: string, input: unknown, token?: string) => owner(origin + "/api/apps/" + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token && { "x-pinory-app-connection": token }) },
    body: JSON.stringify(input),
  });
  await t.test("bundled Files view downloads only the admitted original, including resumed ranges", {
    skip: process.platform !== "linux" || (!existsSync(resolve("resources/apps/pinory-files/ui/dist/index.html")) && "Build the bundled Files App UI first"),
  }, async t => {
    const plane = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
    t.after(() => plane.database.close());
    const shares = new WorkspaceAccessStore(plane.shares);
    const source = join(project, "shared-original.mp4");
    const size = 24 * 1024 * 1024;
    writeFileSync(source, Buffer.alloc(size, 42));
    writeFileSync(join(project, "not-shared.txt"), "not shared");
    const share = await shares.save(project, { name: "Single file", path: source,
      participants: [{ projectId: "isolated", projectPath: isolated, access: "read" }] });
    await shares.respond(isolated, share.id, share.revision, "accepted");
    const open = await post("open", { projectId: "isolated", key: "pinory-files:files" });
    assert.equal(open.status, 200, await open.clone().text());
    const view = await open.json();
    const path = createSharedFileReference(share.id);
    const url = new URL("_api/files", new URL(view.sourceUrl, origin));
    url.search = new URLSearchParams({ operation: "download", inline: "1", path }).toString();
    t.after(async () => { await post("close", {}, view.token); });
    const download = (init?: RequestInit) => fetch(url, init); // opaque frame has no host cookie
    const info = await download({ method: "HEAD" });
    assert.equal(info.status, 200, await info.clone().text());
    assert.equal(info.headers.get("content-length"), String(size));
    assert.equal(info.headers.get("content-type"), "video/mp4");
    assert.equal(info.headers.get("cache-control"), "private, no-cache");
    const etag = info.headers.get("etag")!;
    assert.equal((await download({ headers: { "If-None-Match": etag } })).status, 304);
    const range = await download({ headers: { Range: "bytes=-8", "If-Range": etag } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), `bytes ${size - 8}-${size - 1}/${size}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), Buffer.alloc(8, 42));
    assert.equal((await download({ headers: { Range: `bytes=${size}-` } })).status, 416);
    const sibling = new URL(url);
    sibling.searchParams.set("path", createSharedFileReference(share.id, "not-shared.txt"));
    assert.equal((await fetch(sibling)).status, 403);

    const attached = new URL(url);
    attached.searchParams.delete("inline");
    const full = await fetch(attached);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("cache-control"), "no-store");
    assert.match(full.headers.get("content-disposition")!, /^attachment/);
    let count = 0;
    for await (const block of full.body! as unknown as AsyncIterable<Uint8Array>) {
      assert.equal(block[0], 42); count += block.byteLength;
    }
    assert.equal(count, size);
    assert.equal(statSync(source).size, size);

    const pending = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      const request = httpRequest(url, resolve);
      request.once("error", reject);
      request.end();
    });
    pending.pause();
    assert.equal(pending.statusCode, 200);
    const current = shares.owned(project).find(item => item.id === share.id)!;
    await shares.remove(project, share.id, current.revision);
    await new Promise(done => setTimeout(done, 1100));
    let received = 0;
    await assert.rejects(async () => { for await (const block of pending) received += block.length; });
    assert.ok(received < size, "revocation interrupts an already admitted stream");
    const removed = await download({ headers: { "If-None-Match": etag } });
    assert.equal(removed.status, 403, "revocation must also prevent reusing a cached representation");
  });

  const manageVault = (method: string, payload = {}) => owner(origin + "/api/secrets/provider/manage", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "isolated", provider: "local", method, payload }),
  });
  for (const protocol of testFileProtocols) await t.test(`bundled Files view streams a registered ${protocol} file without resumable ranges`, {
    skip: process.platform !== "linux" || !protocolImage || (protocol === "smb" && !smbImage)
      || !existsSync(resolve("resources/apps/pinory-files/ui/dist/index.html")),
  }, async t => {
    const engine = resolveContainerEngine()!;
    const network = await runContainerCommand(engine, ["network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", "bridge"], 5000);
    const address = network.stdout?.trim();
    assert.ok(address && /^\d+\.\d+\.\d+\.\d+$/.test(address), network.stderr);
    const sourceId = randomUUID(), folder = join(root, protocol), fileName = "large report.bin", size = 24 * 1024 * 1024;
    const sample = Buffer.alloc(size, 31);
    const expected = createHash("sha256").update(sample).digest("hex");
    mkdirSync(join(folder, "files"), { recursive: true });
    writeFileSync(join(folder, "files", fileName), sample);
    const fixture = await startFileProtocolServer({ engine, protocol, image: protocolImage!, smbImage, gateway: address,
      fixtureDir: folder, exportDir: join(folder, "files"), readOnly: true });
    t.after(fixture.close);
    const vaultPassword = "file fixture vault password";
    if (protocol === "webdav") {
      const created = await manageVault("create", { password: vaultPassword });
      assert.equal(created.status, 200, await created.clone().text());
    }
    const saved = await manageVault("add", { label: `${protocol} test fixture`, username: fixture.username, secret: fixture.password });
    assert.equal(saved.status, 200, await saved.clone().text());
    const { entry: { secretRef } } = await saved.json();
    const plane = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
    try {
      plane.policies.replace("isolated", { "app:pinory-files": {
        "files-read": "allow", network: "allow", "file-sharing": "allow", credentials: "allow",
      } });
      plane.database.sql.prepare(`INSERT INTO file_connections (id, project_id, name, url, access, credential_ref, host_key, revision, updated_at)
        VALUES (?, 'isolated', ?, ?, 'edit', ?, ?, 1, ?)`
      ).run(sourceId, `${protocol} test fixture`, fixture.url, JSON.stringify(secretRef), fixture.hostKey ?? null, Date.now());
    } finally { plane.database.close(); }
    const containerId = async () => (await runContainerCommand(engine,
      ["inspect", "--format", "{{.Id}}", projectContainerName(isolated)], 5000)).stdout?.trim();
    const oldContainer = await containerId();
    const open = await post("open", { projectId: "isolated", key: "pinory-files:files" });
    assert.equal(open.status, 200, await open.clone().text());
    const view = await open.json();
    t.after(async () => { await post("close", {}, view.token); });
    const url = new URL("_api/files", new URL(view.sourceUrl, origin));
    url.search = new URLSearchParams({ operation: "download", path: createSharedFileReference(sourceId, fileName) }).toString();
    const transfer = fetch(url, { signal: AbortSignal.timeout(45_000),
      headers: { Range: "bytes=10-20", "If-Range": '"not-a-validator"' } });
    // Enabling credential use permits this App to ask, not to use any saved account.
    const approveCredential = async () => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const pending = await owner(origin + "/api/security/approvals?projectId=isolated");
        assert.equal(pending.status, 200);
        const { approvals } = await pending.json();
        const approval = approvals.find((item: { request: { operation: string; capability: string } }) =>
          item.request.operation === "files.connection.credential" && item.request.capability === "secret.use");
        if (approval) {
          const granted = await owner(origin + "/api/security/approvals/" + encodeURIComponent(approval.id), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: "isolated", action: "approve", scope: "project" }),
          });
          assert.equal(granted.status, 200, await granted.clone().text());
          return;
        }
        assert.ok(Date.now() < deadline, "The Files App did not request the configured account");
        await new Promise(done => setTimeout(done, 100));
      }
    };
    const [response] = await Promise.all([transfer, approveCredential()]);
    assert.equal(response.status, 200, `${await (response.ok ? Promise.resolve("") : response.clone().text())}\n${log.slice(-3000)}`);
    assert.equal(response.headers.get("content-length"), String(size));
    assert.equal(response.headers.get("accept-ranges"), "none");
    assert.equal(response.headers.get("etag"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    let count = 0;
    const hash = createHash("sha256");
    for await (const block of response.body! as unknown as AsyncIterable<Uint8Array>) {
      hash.update(block); count += block.byteLength;
    }
    assert.equal(count, size);
    assert.equal(hash.digest("hex"), expected);
    const running = await containerId();
    assert.ok(running);
    if (oldContainer) assert.equal(running, oldContainer);
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(size));

    const startDownload = () => new Promise<import("node:http").IncomingMessage>((done, reject) => {
      const request = httpRequest(url, done);
      request.once("error", reject);
      request.end();
    });
    const cancelled = await startDownload();
    assert.equal(cancelled.statusCode, 200);
    cancelled.destroy();
    assert.equal((await fetch(url, { method: "HEAD" })).status, 200, "Cancelling one request does not revoke the App or source");
    assert.equal(await containerId(), running);

    if (protocol === "sftp") {
      const locked = await startDownload();
      t.after(() => locked.destroy());
      assert.equal(locked.statusCode, 200);
      const lock = await manageVault("lock");
      assert.equal(lock.status, 200, await lock.clone().text());
      let afterLock = 0;
      await assert.rejects(async () => { for await (const block of locked) afterLock += block.length; });
      assert.ok(afterLock < size, "Locking the vault interrupts a download that already opened the source");
      const unlock = await manageVault("unlock", { password: vaultPassword });
      assert.equal(unlock.status, 200, await unlock.clone().text());
    }

    const paused = await startDownload();
    paused.pause();
    assert.equal(paused.statusCode, 200);
    t.after(() => { paused.destroy(); });
    const repository = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
    try {
      repository.database.sql.prepare("DELETE FROM file_connections WHERE id = ?").run(sourceId);
    } finally { repository.database.close(); }
    let after = 0;
    await assert.rejects(async () => { for await (const block of paused) after += block.length; });
    assert.ok(after < size);
    assert.equal((await fetch(url)).status, 403);
    assert.doesNotMatch(log, /extensionId: 'pinory-files'/, "A browser download does not prepare the Files worker");
  });

  const opened = await post("open", { projectId: "binary", key: "fixture:page", includeStartup: true });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { token, assetUrl } = await opened.json();
  assert.equal(existsSync(stage), false, "App startup does not initialize binary storage");
  const issue = (operation: string, path: string, version?: string) => post("platform", { action: "files.binary", operation, path, version }, token);
  const ticket = async (operation: string, path: string, version?: string) => {
    const response = await issue(operation, path, version);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).ticket as string;
  };
  const raw = (value: string, method = "GET", body?: Uint8Array<ArrayBuffer>, range?: string, frameOrigin = "null", diagnosticId?: string) =>
    fetch(origin + appBinaryFileEndpoint, { method, headers: { Origin: frameOrigin, [appBinaryFileHeader]: value,
      ...(body && { "content-type": "application/octet-stream" }), ...(range && { Range: range }),
      ...(diagnosticId && { [appBinaryDiagnosticHeader]: diagnosticId }) }, body });
  const preflight = await fetch(origin + appBinaryFileEndpoint, { method: "OPTIONS", headers: {
    Origin: "null", "Access-Control-Request-Method": "GET",
    "Access-Control-Request-Headers": `${appBinaryFileHeader}, ${appBinaryDiagnosticHeader}, range`,
  } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers") ?? "", new RegExp(appBinaryDiagnosticHeader));
  const build = (fill: number) => new Uint8Array(24 * 1024 * 1024).fill(fill);
  const name = "large-document.pptx";

  phase = "Document creation and destination inspection";
  for (const operation of ["open", "read", "save", "saveAs"]) {
    const old = await post("platform", { action: "files", operation, path: name, contentBase64: "YQ==" }, token);
    assert.equal(old.status, 400, await old.clone().text());
  }
  assert.equal(existsSync(join(project, name)), false);
  assert.equal((await raw("a".repeat(32))).status, 404);
  assert.equal((await issue("read", "../escape")).status, 400);
  const create = await ticket("write", name);
  assert.equal(existsSync(stage), false);
  assert.equal((await raw(create, "GET", undefined, undefined, origin)).status, 403);
  assert.equal((await raw(create)).status, 404);
  const originalBytes = build(0);
  for (let index = 0; index < originalBytes.length; index++) originalBytes[index] = index % 251;
  const expectedOriginal = Buffer.from(originalBytes.buffer);
  const first = await raw(create, "PUT", originalBytes);
  assert.equal(first.status, 200, await first.clone().text());
  const { version } = await first.json();
  const destination = (path: string) => post("platform", { action: "files.destination", path }, token);
  const existing = await destination(name);
  assert.equal(existing.status, 200, await existing.clone().text());
  assert.deepEqual(await existing.json(), { path: name, exists: true, version });
  const absent = await destination("new-document.pptx");
  assert.equal(absent.status, 200, await absent.clone().text());
  assert.deepEqual(await absent.json(), { path: "new-document.pptx", exists: false });
  assert.equal((await destination(".pi/settings.json")).status, 501);
  assert.equal((await raw(create, "PUT", new Uint8Array(0))).status, 404, "write ticket is not replayable");
  phase = "Read 24 MiB original";
  const original = await raw(await ticket("read", name));
  assert.equal(original.status, 200);
  assert.equal(original.headers.get("access-control-allow-origin"), "null");
  assert.equal(original.headers.get("etag"), `"${version}"`);
  let received = 0; const reader = original.body!.getReader();
  // Stop consuming for a moment so the transport also runs under backpressure.
  await new Promise(done => setTimeout(done, 250));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    assert.ok(Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      .equals(expectedOriginal.subarray(received, received + value.byteLength)));
    received += value.byteLength;
  }
  assert.equal(received, 24 * 1024 * 1024);
  phase = "Replace original and read back its range";
  const saved = await raw(await ticket("write", name, version), "PUT", build(38));
  assert.equal(saved.status, 200, await saved.clone().text());
  const updated = (await saved.json()).version;
  assert.notEqual(updated, version);
  const metadata = await post("platform", { action: "files.stat", path: name }, token);
  assert.equal(metadata.status, 200, await metadata.clone().text());
  assert.deepEqual(await metadata.json(), {
    path: name, name, size: 24 * 1024 * 1024, version: updated, readable: true, limits: {},
  });
  const range = await raw(await ticket("read", name, updated), "GET", undefined, "bytes=4-9");
  assert.equal(range.status, 206);
  assert.match(range.headers.get(appBinaryDiagnosticHeader) ?? "", /^[0-9a-f-]{36}$/i);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), new Uint8Array(6).fill(38));
  const firstSegment = await raw(await ticket("read", name, updated), "GET", undefined, "bytes=0-4194303");
  const diagnosticId = firstSegment.headers.get(appBinaryDiagnosticHeader)!;
  assert.equal(firstSegment.status, 206);
  assert.equal((await firstSegment.arrayBuffer()).byteLength, 4 * 1024 * 1024);
  const secondSegment = await raw(await ticket("read", name, updated), "GET", undefined, "bytes=4194304-8388607", "null", diagnosticId);
  assert.equal(secondSegment.status, 206);
  assert.equal(secondSegment.headers.get(appBinaryDiagnosticHeader), diagnosticId);
  assert.equal((await secondSegment.arrayBuffer()).byteLength, 4 * 1024 * 1024);
  const emptyWrite = await ticket("write", "empty.bin");
  assert.equal((await raw(emptyWrite, "PUT", new Uint8Array(0))).status, 200);
  const emptyRange = await raw(await ticket("read", "empty.bin"), "GET", undefined, "bytes=0-4194303");
  assert.equal(emptyRange.status, 200, await emptyRange.clone().text());
  assert.equal(emptyRange.headers.get("content-length"), "0");
  assert.equal(emptyRange.headers.get("x-pinory-file-size"), "0");
  assert.deepEqual(new Uint8Array(await emptyRange.arrayBuffer()), new Uint8Array(0));
  const browserPath = process.env.PINORY_BINARY_TEST_BROWSER;
  if (browserPath) {
    phase = "Chromium sandbox and editor";
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ executablePath: browserPath, headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(origin + "/api/auth/status");
      await page.setContent(`<iframe sandbox="allow-scripts" src="${assetUrl}"></iframe>`);
      const frame = await (await page.waitForSelector("iframe"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForFunction(() => document.title === "File fixture");
      const binaryUrl = origin + appBinaryFileEndpoint;
      const received = await frame.evaluate(async ({ url, ticket, header }) => {
        const response = await fetch(url, { credentials: "omit", headers: { [header]: ticket, Range: "bytes=1-3" } });
        return { status: response.status, bytes: [...new Uint8Array(await response.arrayBuffer())] };
      }, { url: binaryUrl, ticket: await ticket("read", name, updated), header: appBinaryFileHeader });
      assert.deepEqual(received, { status: 206, bytes: [38, 38, 38] });
      const uploaded = await frame.evaluate(({ url, ticket, header }) => new Promise<number>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        xhr.setRequestHeader(header, ticket);
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.onload = () => resolve(xhr.status);
        xhr.onerror = () => reject(new Error("Sandbox upload was blocked"));
        xhr.send(new Blob([Uint8Array.of(1, 2, 3)]));
      }), { url: binaryUrl, ticket: await ticket("write", "sandbox-copy.pptx"), header: appBinaryFileHeader });
      assert.equal(uploaded, 200);
      if (editorPath) {
        const fileName = "sample.txt", originalPath = join(project, fileName);
        writeFileSync(originalPath, "original");
        chmodSync(originalPath, 0o600);
        const editor = await post("open", { projectId: "binary", key: "pinory-wasi-worker-example:editor" });
        assert.equal(editor.status, 200, await editor.clone().text());
        const editorToken = (await editor.json()).token;
        const launch = await post("platform", { action: "launch" }, editorToken);
        assert.equal(launch.status, 200, await launch.clone().text());
        const login = await page.request.post(origin + "/api/auth/login", {
          data: { username: "test-owner", password: "temporary test password" },
        });
        assert.ok(login.ok(), await login.text());
        await page.goto(origin + (await launch.json()).url + "?exclusive=1");
        const workbench = page.frameLocator('iframe[title="Text Workbench"]');
        const status = workbench.locator("#status");
        const waitStatus = async (text: string) => {
          try { await status.filter({ hasText: new RegExp(`^${text}$`) }).waitFor({ timeout: 15_000 }); }
          catch (error) { throw new Error(`Expected ${text}; App status: ${await status.textContent()}`, { cause: error }); }
        };
        const dialog = page.locator(".platform-file-dialog");
        const fileRequests: string[] = [];
        page.on("request", request => { if (request.url().endsWith(appBinaryFileEndpoint)) fileRequests.push(request.method()); });
        await workbench.locator("#open").click({ trial: true });
        assert.deepEqual(fileRequests, [], "An empty editor does not access the document transfer route");
        await workbench.locator("#open").click();
        await dialog.getByRole("button", { name: /browse project files|浏览项目文件/i }).click();
        await dialog.getByRole("button", { name: fileName, exact: true }).click();
        await waitStatus("Opened");
        await workbench.locator("#draft").fill("draft");
        await workbench.locator("#save-as").click();
        await dialog.getByRole("button", { name: /^(cancel|取消)$/i }).click();
        await waitStatus("Save cancelled");
        assert.equal(readFileSync(originalPath, "utf8"), "original");

        await workbench.locator("#save-as").click();
        await dialog.locator("input").fill("editor-copy.txt");
        await dialog.locator("footer button").last().click();
        await waitStatus("Saved");
        const copy = join(project, "editor-copy.txt");
        assert.equal(readFileSync(copy, "utf8"), "draft");
        await workbench.locator("#draft").fill("edited");
        await workbench.locator("#save").click();
        await waitStatus("Saved");
        assert.equal(readFileSync(copy, "utf8"), "edited");
        assert.equal(readFileSync(originalPath, "utf8"), "original");

        await workbench.locator("#draft").fill("downloaded");
        await workbench.locator("#save-as").click();
        const downloaded = page.waitForEvent("download");
        await dialog.getByRole("button", { name: /download to this device|下载到/i }).click();
        assert.equal((await downloaded).suggestedFilename(), "editor-copy.txt");
        await waitStatus("Downloaded a copy");
        assert.equal(readFileSync(copy, "utf8"), "edited");
        const draft = workbench.locator("#draft");
        assert.equal(await draft.inputValue(), "downloaded");
      }
    } finally { await browser.close(); }
  }
  phase = "Stale overwrite, Save As and isolated project";
  const stale = await raw(await ticket("write", name, version), "PUT", Uint8Array.of(0));
  assert.equal(stale.status, 409, `${await stale.clone().text()}\n${log.slice(-3000)}`);
  assert.equal((await stale.json()).code, "FILE_VERSION_CONFLICT");
  assert.equal((await raw(await ticket("write", "copy.pptx"), "PUT", build(38))).status, 200);
  assert.deepEqual(readdirSync(stage), []);
  const openedIsolated = await post("open", { projectId: "isolated", key: "fixture:page" });
  assert.equal(openedIsolated.status, 200, await openedIsolated.clone().text());
  const isolatedToken = (await openedIsolated.json()).token;
  const isolatedIssue = (operation: "read" | "write", path: string) =>
    post("platform", { action: "files.binary", operation, path }, isolatedToken);
  assert.equal((await isolatedIssue("read", join(project, name))).status, 400);
  const isolatedWrite = await isolatedIssue("write", name);
  assert.equal(isolatedWrite.status, 200, await isolatedWrite.clone().text());
  const bound = await raw((await isolatedWrite.json()).ticket, "PUT", Uint8Array.of(33));
  assert.equal(bound.status, 200, await bound.clone().text());
  const isolatedRead = await isolatedIssue("read", name);
  const isolatedResponse = await raw((await isolatedRead.json()).ticket);
  assert.deepEqual(new Uint8Array(await isolatedResponse.arrayBuffer()), Uint8Array.of(33));

  const unused = await ticket("read", name);
  phase = "Abort incomplete upload when closing the App";
  const interrupted = "interrupted.pptx", uploading = await ticket("write", interrupted);
  const partial = httpRequest(origin + appBinaryFileEndpoint, { method: "PUT",
    headers: { Origin: "null", [appBinaryFileHeader]: uploading, "Content-Type": "application/octet-stream", "Content-Length": 128 * 1024 } });
  const receipt = once(partial, "response", { signal: AbortSignal.timeout(10_000) });
  void receipt.catch(() => {});
  try {
    partial.write(Buffer.alloc(64 * 1024));
    const stageDeadline = Date.now() + 10_000;
    while (!readdirSync(stage).length) {
      assert.ok(Date.now() < stageDeadline, "The live request should have opened a private stage");
      await new Promise(done => setTimeout(done, 25));
    }
    assert.equal((await post("close", {}, token)).status, 200);
    const [reply] = await receipt;
    assert.equal(reply.statusCode, 409);
    reply.resume();
    assert.deepEqual(readdirSync(stage), []);
    assert.equal(existsSync(join(project, interrupted)), false);
  } finally { partial.destroy(); }
  assert.equal((await raw(unused)).status, 404, "closed App view revokes pending credentials");
  phase = "";
});
