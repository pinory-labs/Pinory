import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("managed Obscura keeps the account, seed, page storage and panel on the same browser", {
  skip: !process.env.PINORY_TEST_OBSCURA, timeout: 60000
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-managed-obscura-"));
  process.env.PINORY_PROJECT_DIR = root;
  process.env.PINORY_AGENT_DIR = join(root, "agent");
  process.env.PINORY_RUNTIME_DIR ??= join(root, "runtime");
  const { callTool, manager } = await import("../../resources/apps/pinory-browser/lib/tools.mjs");
  const { handleBrowserPanelRequest, setBrowserPanelManager } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  const { evaluate } = await import("../../resources/apps/pinory-browser/lib/cdp.mjs");
  const requestAgents = [];
  const proxy = createServer((request, response) => {
    requestAgents.push(request.headers["user-agent"]);
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Managed Obscura</title><button>Browser fixture</button>");
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  setBrowserPanelManager(manager);
  const session = "manual", accountId = "trial";
  const panel = action => handleBrowserPanelRequest({ projectDir: root, sessionId: "qa", action });
  const open = (name = session) => callTool("browser_open", { session: name, accountId, accountScope: "project", url: "http://fixture.example/", confirm: true });
  const stop = name => callTool("browser_stop", { session: name, confirm: true });
  const read = expression => evaluate(manager.get(session).connection, expression);
  const observed = "[navigator.userAgent, navigator.platform, Intl.DateTimeFormat().resolvedOptions().timeZone, innerWidth, innerHeight, screen.width, screen.height, navigator.hardwareConcurrency, navigator.deviceMemory]";
  try {
    const saved = await callTool("account_save", { accountId, mode: "obscura", browserPath: process.env.PINORY_TEST_OBSCURA,
      fingerprintSeed: 123, obscuraProfile: 6, timezone: "Asia/Shanghai", viewport: { width: 964, height: 648 },
      proxyServer: `http://127.0.0.1:${proxy.address().port}`, confirm: true });
    assert.equal(saved.fingerprintSeed, 123);
    const first = await open();
    assert.equal(first.mode, "obscura");
    assert.equal(first.target.title, "Managed Obscura");
    assert.match(first.profileDir, /profiles[/\\]trial$/);
    if (process.platform === "linux") await t.test("managed Linux screenshots distinguish CJK glyphs", async () => {
      const connection = manager.get(session).connection;
      await read(`document.body.insertAdjacentHTML('beforeend','<div id="glyph-test" style="position:fixed;inset:0;z-index:999;background:white;color:black;font:32px sans-serif"></div>')`);
      const captureGlyph = async glyph => {
        await read(`document.getElementById('glyph-test').textContent = ${JSON.stringify(glyph)}`);
        return (await connection.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 64, height: 64, scale: 1 } })).data;
      };
      try {
        const firstGlyph = await captureGlyph("\u5e97");
        assert.notEqual(await captureGlyph("\u5546"), firstGlyph, "distinct CJK glyphs must not render as identical missing-character boxes");
        assert.equal(await captureGlyph("\u5e97"), firstGlyph);
      } finally { await read("document.getElementById('glyph-test').remove()"); }
    });
    const before = await read(observed);
    assert.match(before[0], /Chrome\/145\./);
    assert.deepEqual(before.slice(1, 5), ["MacIntel", "Asia/Shanghai", 964, 648]);
    await read("localStorage.setItem('fixture', 'persisted')");
    assert.match((await panel("bootstrap")).view.image, /^data:image\/jpeg;base64,.{100}/);
    await panel("close_panel");
    assert.equal((await open("peer")).pid, first.pid);
    await stop("peer");
    assert.equal(await read("document.title"), "Managed Obscura");
    await stop(session);
    assert.throws(() => process.kill(first.pid, 0), { code: "ESRCH" });
    await open();
    assert.deepEqual(await read(observed), before);
    assert.equal(await read("localStorage.getItem('fixture')"), "persisted");
    await stop(session);
    await callTool("account_save", { accountId, fingerprintSeed: 456, confirm: true });
    await open();
    assert.notDeepEqual((await read(observed)).slice(5), before.slice(5));
    assert.equal(await read("localStorage.getItem('fixture')"), "persisted");
    await stop(session);
    const overrides = { obscuraPlatform: "linux", obscuraUserAgent: "PinoryFixture/2", obscuraGeolocation: { latitude: -12.5, longitude: 0 } };
    await callTool("account_save", { accountId, ...overrides, confirm: true });
    await open();
    assert.ok(requestAgents.includes(overrides.obscuraUserAgent));
    const [lat, lon] = await read("new Promise((ok,no)=>navigator.geolocation.getCurrentPosition(p=>ok([p.coords.latitude,p.coords.longitude]),no))");
    assert.ok(Math.abs(lat + 12.5) < 0.1 && Math.abs(lon) < 0.1, "reported location must be near the configured center");
    await stop(session);
    await callTool("account_save", { accountId, obscuraUserAgent: null, obscuraGeolocation: null, obscuraPlatform: null, obscuraStealth: false, obscuraProfile: "rotate", confirm: true });
    const reset = (await callTool("account_list", {})).find(a => a.id === accountId);
    assert.equal(reset.obscuraStealth, false);
    assert.equal(reset.obscuraGeolocation, undefined);
    assert.equal(reset.obscuraUserAgent, undefined);
    await open();
    assert.notEqual(await read("navigator.userAgent"), overrides.obscuraUserAgent);
    assert.equal(await read("localStorage.getItem('fixture')"), "persisted");
  } finally {
    try { await manager.shutdown(); } finally {
      setBrowserPanelManager(undefined);
      proxy.closeAllConnections();
      await new Promise(resolve => proxy.close(resolve));
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});
