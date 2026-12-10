import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const executable = process.env.PINORY_TEST_OBSCURA;

test("Obscura uses the public external CDP session lifecycle", { skip: !executable, timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-external-cdp-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  process.env.PINORY_PROJECT_DIR = root;
  process.env.PINORY_AGENT_DIR = join(root, "agent");
  process.env.PINORY_RUNTIME_DIR ??= join(root, "runtime");
  const { callTool, manager } = await import("../../resources/apps/pinory-browser/lib/tools.mjs");
  const { handleBrowserPanelRequest, setBrowserPanelManager } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  setBrowserPanelManager(manager);
  t.after(() => setBrowserPanelManager(undefined));
  const panel = action => handleBrowserPanelRequest({ projectDir: root, sessionId: "trial-viewer", action });
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Pinory CDP trial</title><button>Trial button</button>");
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const ready = join(root, "ready");
  const child = spawn(resolve(executable), ["serve", "--host", "127.0.0.1", "--port", "0",
    "--ready-file", ready, "--allow-private-network"], { windowsHide: true, cwd: root, stdio: "ignore" });
  const exit = once(child, "close");
  const session = "external-trial";
  let attached = false;
  try {
    let address;
    for (let i = 0; i < 100 && !address && child.exitCode === null; i++) {
      const contents = await readFile(ready, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      if (contents) {
        const { host, port } = JSON.parse(contents);
        assert.equal(host, "127.0.0.1");
        assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
        address = `${host}:${port}`;
      }
      if (!address) await delay(100);
    }
    assert.ok(address, "Obscura did not publish its loopback endpoint");
    const cdpUrl = `http://${address}`;
    const { webSocketDebuggerUrl } = await (await fetch(`${cdpUrl}/json/version`)).json();
    await callTool("browser_connect", { session, cdpUrl: webSocketDebuggerUrl, confirm: true });
    attached = true;
    await callTool("browser_open", { session, url: `http://127.0.0.1:${fixture.address().port}/` });
    const state = await callTool("browser_state", { session });
    assert.equal(state.data.title, "Pinory CDP trial");
    const preview = await panel("bootstrap");
    assert.equal(preview.view.targetId, (await callTool("browser_tabs", { session }))[0].id);
    assert.match(preview.view.image, /^data:image\/jpeg;base64,.{100}/);
    await panel("close_panel");
    assert.equal((await callTool("browser_state", { session })).data.title, "Pinory CDP trial");
    const second = `${session}-second`;
    await callTool("browser_connect", { session: second, cdpUrl: webSocketDebuggerUrl, confirm: true });
    try {
      const secondTabs = await callTool("browser_tabs", { session: second });
      assert.equal(secondTabs.length, 1);
      assert.notEqual(secondTabs[0].id, preview.view.targetId);
    } finally {
      await callTool("browser_stop", { session: second, confirm: true });
    }
    assert.equal((await callTool("browser_state", { session })).data.title, "Pinory CDP trial");
    await callTool("browser_stop", { session, confirm: true });
    attached = false;
    assert.ok((await fetch(`${cdpUrl}/json/version`)).ok, "detach must not terminate an external browser");
  } finally {
    try {
      if (attached) await callTool("browser_stop", { session, confirm: true });
    } finally {
      child.kill();
      await exit;
      fixture.closeAllConnections();
      await new Promise(resolveClose => fixture.close(resolveClose));
    }
  }
});
