import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-panel-api-"));
const projectDir = join(root, "project");
mkdirSync(projectDir, { recursive: true });
process.env.PINORY_AGENT_DIR = join(root, ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { handleBrowserPanelApi } = await import(`../../resources/extensions/pinory-browser/lib/panel-api.mjs?panel=${Date.now()}`);
const { panelKeyDescriptor } = await import(`../../resources/extensions/pinory-browser/lib/browser-panel.mjs?keys=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("browser panel bootstrap is lazy and does not create a browser session", async () => {
  const result = await handleBrowserPanelApi({
    body: { sessionId: "chat-session", action: "bootstrap", payload: {} },
    context: { projectDir }
  });
  assert.equal(result.ok, true);
  assert.equal(result.session, null);
  assert.deepEqual(result.runtimes, []);
  assert.deepEqual(result.tabs, []);
  assert.equal(result.view, null);
});

test("browser panel rejects unsafe PiAgentUI session identifiers", async () => {
  await assert.rejects(() => handleBrowserPanelApi({
    body: { sessionId: "../other", action: "bootstrap" },
    context: { projectDir }
  }), /invalid panel session id/);
});

test("browser panel maps bounded keyboard events to native CDP descriptors", () => {
  assert.deepEqual(panelKeyDescriptor({ key: "Home", code: "Home", modifiers: 0 }), {
    key: "Home",
    code: "Home",
    modifiers: 0,
    windowsVirtualKeyCode: 36,
    nativeVirtualKeyCode: 36
  });
  assert.deepEqual(panelKeyDescriptor({ key: "x", code: "KeyX", modifiers: 0, text: "x" }), {
    key: "x",
    code: "KeyX",
    modifiers: 0,
    windowsVirtualKeyCode: 88,
    nativeVirtualKeyCode: 88,
    text: "x",
    unmodifiedText: "x"
  });
  assert.throws(() => panelKeyDescriptor({ key: "UnboundedSpecialKey", code: "Custom" }), /unsupported keyboard key/);
});
