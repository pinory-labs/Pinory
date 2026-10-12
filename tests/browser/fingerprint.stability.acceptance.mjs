import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const enabled = process.env.PINORY_BROWSER_STABILITY_ACCEPTANCE === "1";
const fingerprintPath = process.env.PINORY_BROWSER_FINGERPRINT_PATH;
const root = enabled ? mkdtempSync(join(tmpdir(), "pi-browser-stability-")) : null;
if (root) { process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi"); process.env.PINORY_PROJECT_DIR = root; }

const { BrowserManager } = await import(`../../resources/extensions/pinory-browser/lib/browser-manager.mjs?acceptance=${Date.now()}`);
const { probeIdentity } = await import(`../../resources/extensions/pinory-browser/lib/identity.mjs?acceptance=${Date.now()}`);
const { saveAccount, saveWorkflow, accountProfileDir, removePath } = await import(`../../resources/extensions/pinory-browser/lib/storage.mjs?acceptance=${Date.now()}`);
const { replayWorkflow } = await import(`../../resources/extensions/pinory-browser/lib/workflow.mjs?acceptance=${Date.now()}`);

test.after(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
});

test("fingerprint workflow succeeds across ten fixed-Profile restarts", {
  timeout: 300000,
  skip: !enabled || !fingerprintPath || !existsSync(fingerprintPath)
}, async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    if (request.url?.startsWith("/form")) {
      response.end(`<!doctype html><title>Acceptance Form</title><input id="query"><button id="submit" onclick="document.body.dataset.submitted=document.querySelector('#query').value">Submit</button><div style="height:2400px"></div>`);
      return;
    }
    response.end('<!doctype html><title>Acceptance Home</title><a id="form-link" href="/form">Open form</a>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const account = saveAccount({
    accountId: "stability-account",
    mode: "fingerprint",
    profileName: "stability-account",
    fingerprintSeed: 424242,
    browserPath: fingerprintPath,
    timezone: "Asia/Shanghai",
    locale: "zh-CN",
    gpuMode: "real",
    disableSpoofing: ["canvas"],
    interactionMode: "humanized",
    allowedDomains: ["127.0.0.1"]
  });
  saveWorkflow({
    version: 1,
    name: "Stability Acceptance",
    description: "Local release acceptance workflow.",
    parameters: { query: { type: "string", required: true, sensitive: false } },
    steps: [
      { id: "open-form", type: "click", locator: "#form-link", sensitive: false },
      { id: "fill-query", type: "type", locator: "#query", value: { $param: "query" }, clear: true, typingStyle: "precise", sensitive: false },
      { id: "submit-form", type: "click", locator: "#submit", sensitive: false },
      { id: "scroll-result", type: "scroll", direction: "down", amount: 700 }
    ],
    outputs: {}
  });

  const manager = new BrowserManager();
  const results = [];
  try {
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const session = `stability-${cycle}`;
      try {
        await manager.launch({ session, accountId: account.id, url: origin, headed: false });
        const replay = await replayWorkflow(manager, { session, name: "Stability Acceptance", parameters: { query: `cycle-${cycle}` } });
        const runtime = manager.get(session);
        const page = await runtime.connection.send("Runtime.evaluate", {
          expression: "({submitted:document.body.dataset.submitted,scrollY})",
          returnByValue: true
        });
        const identity = await probeIdentity(manager, session);
        results.push({
          success: replay.status === "completed" && replay.completedSteps === 4 && page.result.value.submitted === `cycle-${cycle}` && page.result.value.scrollY > 0,
          signature: JSON.stringify({
            userAgent: identity.browser.userAgent,
            hardwareConcurrency: identity.browser.hardwareConcurrency,
            deviceMemory: identity.browser.deviceMemory,
            canvas: identity.browser.canvas,
            webgl: identity.browser.webgl,
            language: identity.browser.language,
            timezone: identity.browser.timezone
          })
        });
      } catch (error) {
        results.push({ success: false, error: error instanceof Error ? error.message : String(error) });
      } finally {
        try { await manager.stop(session); } catch {}
      }
    }
  } finally {
    await manager.shutdown();
    server.close();
    removePath(accountProfileDir(account));
  }

  assert.ok(results.filter((result) => result.success).length >= 9, JSON.stringify(results, null, 2));
  assert.equal(new Set(results.filter((result) => result.signature).map((result) => result.signature)).size, 1);
});
