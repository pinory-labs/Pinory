import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { discoverApps } from "../../app/core/apps/registry.ts";
import { buildExample } from "../../docs/public/examples/wasi-worker-app/build.mjs";

export async function verifyWasiWorker({ page, project, releaseWasmFailure, wasmRequests }) {
  const id = "pinory-wasi-worker-example";
  const key = `${id}:editor`;
  const source = "original.txt", copy = "copy.txt";
  const sourcePath = join(project, source), copyPath = join(project, copy);
  writeFileSync(sourcePath, "first draft", { mode: 0o600 });
  await buildExample(join(project, ".pi", "apps", id));
  const definition = discoverApps(project).find(app => app.key === key);
  assert.equal(definition?.fileOpenMode, "reference");
  assert.deepEqual(definition.fileTypes, [".txt"]);
  const frame = page.frameLocator(`iframe[title="${definition.label}"]`);
  const status = frame.locator("#status"), draft = frame.locator("#draft"), name = frame.locator("#filename");
  const wait = async text => {
    try { await status.filter({ hasText: new RegExp(`^${text}$`) }).waitFor({ timeout: 15000 }); }
    catch (error) { throw new Error(`Expected ${text}, got ${await status.textContent({ timeout: 1000 }).catch(() => "no status")}`, { cause: error }); }
  };
  const action = id => frame.locator(`#${id}`).click();
  const open = () => page.evaluate(([project, key]) => window.fixture.open("test", key, project), [project, key]);
  const deliver = (view, path) => page.evaluate(([id, path]) => window.fixture.openDocument(id, path), [view.instanceId, path]);
  const close = view => page.evaluate(id => window.fixture.close(id), view.instanceId);
  const view = await open();
  try {
    await frame.locator("#engine-progress").waitFor({ state: "visible" });
    assert.match(await frame.locator("#engine-message").textContent(), /Downloading/);
  } finally { releaseWasmFailure(); }
  await frame.locator("#retry-engine").waitFor({ state: "visible" });
  assert.match(await frame.locator("#engine-message").textContent(), /HTTP 503/);
  await action("retry-engine");
  await wait("Ready");
  assert.equal(wasmRequests(), 2);
  const refused = await status.evaluate(() => new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => { port1.close(); reject(new Error("Asset boundary did not return a response")); }, 5000);
    port1.onmessage = ({ data }) => { clearTimeout(timer); port1.close(); resolve(data); };
    parent.postMessage({ type: "pinory:packaged-asset", path: "/api/apps/catalog" }, new URL(document.baseURI).origin, [port2]);
  }));
  assert.match(refused.error, /inside the App resource directory/);
  console.log("PASS App engine displays download progress, reports a download failure and retries without closing the view");
  await deliver(view, source);
  assert.equal(await name.textContent(), source);
  assert.equal(await draft.inputValue(), "first draft");
  const engine = page.workers().find(worker => worker.url().startsWith("blob:"));
  assert.ok(engine, "the App view owns a Blob Worker");

  for (let turn = 0; turn < 24; turn++) {
    const phrase = `draft ${turn}: ` + (turn === 5 ? "abc".repeat(1800) : "abc");
    await draft.fill(phrase);
    await action("uppercase");
    await wait("Converted");
    assert.equal(await draft.inputValue(), phrase.toUpperCase());
  }
  await page.evaluate(id => window.fixture.setActive(id, false), view.instanceId);
  await page.evaluate(id => window.fixture.setActive(id, true), view.instanceId);
  assert.ok(page.workers().includes(engine));
  assert.equal(await draft.inputValue(), "DRAFT 23: ABC");
  await action("save");
  await wait("Saved");
  assert.equal(readFileSync(sourcePath, "utf8"), "DRAFT 23: ABC");
  console.log("PASS Packaged WASI reactor processes files repeatedly in one Worker and saves through the host");

  writeFileSync(sourcePath, "someone else's edit");
  await draft.fill("local edit");
  await action("save");
  await status.filter({ hasText: /文件或位置已变化/ }).waitFor();
  assert.equal(readFileSync(sourcePath, "utf8"), "someone else's edit");
  assert.equal(await draft.inputValue(), "local edit");
  assert.equal(await name.textContent(), source);

  const dialog = page.locator(".platform-file-dialog");
  await action("save-as");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await wait("Save cancelled");
  assert.equal(await name.textContent(), source);
  assert.equal(await draft.inputValue(), "local edit");
  assert.equal(existsSync(copyPath), false);

  await action("save-as");
  await dialog.waitFor();
  await dialog.getByRole("textbox", { name: "Path in this project" }).fill(copy);
  await dialog.getByRole("button", { name: "Save file", exact: true }).click();
  await wait("Saved");
  assert.equal(await name.textContent(), copy);
  assert.equal(readFileSync(copyPath, "utf8"), "local edit");
  await draft.fill("continued after save as");
  await action("save");
  await wait("Saved");
  assert.equal(readFileSync(copyPath, "utf8"), "continued after save as");
  assert.equal(readFileSync(sourcePath, "utf8"), "someone else's edit");

  await Promise.all([once(engine, "close", { signal: AbortSignal.timeout(10000) }), close(view)]);
  const reopened = await open();
  await wait("Ready");
  assert.equal(wasmRequests(), 2, "reopening the same App must not transfer the cached WASM again");
  await deliver(reopened, copy);
  assert.equal(await draft.inputValue(), "continued after save as");
  await close(reopened);
  const wasm = join(project, ".pi", "apps", id, "ui", "uppercase.wasm");
  writeFileSync(wasm, Buffer.concat([readFileSync(wasm), Buffer.from([0, 2, 1, 120])]));
  const updated = await open();
  await wait("Ready");
  assert.equal(wasmRequests(), 3, "changing the packaged WASM must fetch the updated bytes");
  await close(updated);
  console.log("PASS WASI App preserves drafts on conflicts and cancellation, rebinds on Save As, releases the Worker and reopens the saved bytes");
  console.log("PASS WASM is reused from the browser cache on reopen and reloaded when the package changes");
}
