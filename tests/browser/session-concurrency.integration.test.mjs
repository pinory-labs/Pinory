import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-concurrent-"));
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_AGENT_DIR = join(root, "agent");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { BrowserManager, discoverSystemChrome } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
const { saveAccount } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
const { evaluate } = await import("../../resources/apps/pinory-browser/lib/cdp.mjs");
const { workflowSave, replayWorkflow } = await import("../../resources/apps/pinory-browser/lib/workflow.mjs");
const { browserSessionNamespace } = await import("../../app/builtin-apps/browser/session-routing.ts");
const executable = process.env.PINORY_TEST_BROWSER_PATH ?? discoverSystemChrome();
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test("two Agent conversations share a Profile with independent pages, popups and lifetimes", { skip: !executable, timeout: 90000 }, async () => {
  const server = createServer((request, response) => {
    if (request.url.startsWith("/download-")) {
      const name = request.url.slice(1) + ".txt";
      response.writeHead(200, { "content-type": "text/plain", "content-disposition": `attachment; filename=${name}` });
      response.end(name); return;
    }
    response.setHeader("content-type", "text/html");
    response.end(`<title>${request.url}</title><input id="value"><button onclick="document.body.dataset.clicked='yes'">Go</button>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let manager;
  const a = browserSessionNamespace({ sessionId: "agent-a" }).arguments({ session: "default" });
  const b = browserSessionNamespace({ sessionId: "agent-b" }).arguments({ session: "default" });
  const args = { accountId: "shared", mode: "chrome", headed: false, interactionMode: "direct" };
  try {
    saveAccount({ accountId: "shared", profileName: "shared", mode: "chrome", browserPath: executable, interactionMode: "direct" });
    manager = new BrowserManager();
    const [first, second] = await Promise.all([
      manager.launch({ ...args, ...a, url: `${base}/a` }),
      manager.launch({ ...args, ...b, url: `${base}/b` })
    ]);
    assert.equal(first.pid, second.pid, "the Profile has one physical owner");
    assert.equal(first.cdpUrl, second.cdpUrl);
    assert.notEqual(first.target.id, second.target.id);
    assert.notEqual(first.session, second.session, "both Agents can call their session default");
    assert.equal(first.sessionName, "default");
    assert.equal(manager.environment(a.sessionOwner).activeSessions.length, 1);
    assert.equal((await manager.tabs(a.session)).length, 1);
    assert.equal((await manager.tabs(b.session)).length, 1);
    await assert.rejects(manager.switchTab(a.session, second.target.id), /available|belong/);
    await assert.rejects(manager.ensurePage(a.session, second.target.id), /belong/);
    await Promise.all([manager.open(a.session, `${base}/a-next`), manager.open(b.session, `${base}/b-next`)]);
    const ra = manager.get(a.session), rb = manager.get(b.session);
    await Promise.all([evaluate(ra.connection, "document.querySelector('input').value='A'"), evaluate(rb.connection, "document.querySelector('input').value='B'")]);
    assert.equal(await evaluate(ra.connection, "document.querySelector('input').value"), "A");
    assert.equal(await evaluate(rb.connection, "document.querySelector('input').value"), "B");
    workflowSave({ workflow: { version: 1, name: "Concurrent local form",
      parameters: { value: { type: "string", required: true, sensitive: false } },
      steps: [
        { id: "fill", type: "type", locator: "#value", value: { $param: "value" }, clear: true, typingStyle: "precise" },
        { id: "check", type: "assertValue", locator: "#value", expected: { $param: "value" } },
        { id: "read", type: "extractValue", locator: "#value", saveAs: "result" }
      ], outputs: { result: { $var: "result" } }
    } });
    const inFlight = new Map();
    for (const [label, runtime] of [["a", ra], ["b", rb]]) {
      const send = runtime.connection.send.bind(runtime.connection);
      runtime.connection.send = async (method, params, options) => {
        const key = `${label}:${method}:${params?.type ?? ""}`; inFlight.set(key, Date.now());
        try { return await send(method, params, options); } finally { inFlight.delete(key); }
      };
    }
    const results = await Promise.allSettled([
      replayWorkflow(manager, { session: a.session, name: "Concurrent local form", parameters: { value: "Alpha" } }),
      replayWorkflow(manager, { session: b.session, name: "Concurrent local form", parameters: { value: "Beta" } })
    ]);
    for (const result of results) if (result.status === "rejected") throw new Error(`${result.reason.message}; pending CDP: ${JSON.stringify([...inFlight].map(([method, at]) => ({ method, elapsed: Date.now() - at })))}`);
    const [wa, wb] = results.map(result => result.value);
    assert.equal(wa.status, "completed"); assert.equal(wb.status, "completed");
    assert.notEqual(wa.runId, wb.runId);
    assert.equal(wa.outputs.result, "Alpha"); assert.equal(wb.outputs.result, "Beta");
    await Promise.all([
      evaluate(ra.connection, `(() => {const a=document.createElement('a');a.href=${JSON.stringify(`${base}/download-a`)};a.download='download-a.txt';document.body.append(a);a.click();return true})()`),
      evaluate(rb.connection, `(() => {const a=document.createElement('a');a.href=${JSON.stringify(`${base}/download-b`)};a.download='download-b.txt';document.body.append(a);a.click();return true})()`)
    ]);
    const [da, db] = await Promise.all([
      manager.waitForDownload(a.session, { fileName: "download-a.txt", timeoutMs: 5000 }),
      manager.waitForDownload(b.session, { fileName: "download-b.txt", timeoutMs: 5000 })
    ]);
    assert.notEqual(da.guid, db.guid);
    assert.ok(!manager.get(a.session).events.some(event => event.type === "download_started" && event.guid === db.guid));
    await Promise.all([
      evaluate(ra.connection, `window.open(${JSON.stringify(`${base}/popup-a`)}) !== null`),
      evaluate(rb.connection, `window.open(${JSON.stringify(`${base}/popup-b`)}) !== null`)
    ]);
    const [pa, pb] = await Promise.all([
      manager.waitForPopup(a.session, { urlContains: "popup-a", timeoutMs: 5000 }),
      manager.waitForPopup(b.session, { urlContains: "popup-b", timeoutMs: 5000 })
    ]);
    assert.notEqual(pa.id, pb.id);
    assert.ok(!(await manager.tabs(a.session)).some(tab => tab.id === pb.id));
    await manager.stop(a.session, { force: true });
    assert.equal(manager.sessions.size, 1);
    await manager.open(b.session, `${base}/still-alive`);
    assert.equal(await evaluate(manager.get(b.session).connection, "document.title"), "/still-alive");
    const third = await manager.launch({ ...args, session: "third", url: `${base}/third` });
    assert.equal(third.pid, second.pid, "a replacement session reuses the surviving process");
    await Promise.all([manager.stop(b.session, { force: true }), manager.stop("third", { force: true })]);
    assert.equal(manager.sessions.size, 0);
    assert.equal(manager.profiles.size, 0);
  } finally {
    await manager?.shutdown();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
