import assert from "node:assert/strict";
import test from "node:test";
import { renderAppResource } from "./app-resource.ts";

test("sandbox CSP permits business WebSockets only under the current view and public transport", () => {
  for (const [http, socket] of [["http", "ws"], ["https", "wss"]]) {
    const origin = `${http}://pinory.example:30143`;
    const html = renderAppResource("<html><head></head></html>", `${origin}/api/apps/assets/package/`, {},
      `${origin}/api/apps/view/live-view/?projectId=fixture`);
    const connects = html.match(/connect-src ([^;]+)/)![1]!.split(" ");
    assert.deepEqual(connects, [`${origin}/api/apps/assets/package/`, `${origin}/api/apps/view/live-view/_api/`,
      `${socket}://pinory.example:30143/api/apps/view/live-view/_api/`]);
    assert.ok(!connects.includes("'self'") && !connects.includes("*"));
    assert.doesNotMatch(html, /allow-same-origin|unsafe-eval/);
  }
});

test("declared external sockets remain explicit without widening the App's business scope", () => {
  const html = renderAppResource("<head></head>", "https://pinory.example/assets/app/", {
    csp: { connectDomains: ["wss://service.example"] }
  }, "https://pinory.example/api/apps/view/current/");
  const connects = html.match(/connect-src ([^;]+)/)![1]!.split(" ");
  assert.ok(connects.includes("wss://service.example"));
  assert.ok(connects.includes("wss://pinory.example/api/apps/view/current/_api/"));
  assert.ok(!connects.includes("wss://pinory.example"));
});

test("only standard hosted views can connect to the exact file transfer route", () => {
  const origin = "https://pinory.example", base = `${origin}/api/apps/assets/package/`;
  const business = `${origin}/api/apps/view/current/`;
  const policy = (fileTransfers: boolean) => renderAppResource("<head></head>", base, {}, business, undefined, { fileTransfers })
    .match(/connect-src ([^;]+)/)![1]!.split(" ");
  assert.deepEqual(policy(true), [...policy(false), `${origin}/api/apps/file-content`]);
  assert.ok(!policy(false).some(token => token.includes("file-content")));
  assert.ok(!policy(true).includes(origin));
});

test("computation permissions are independent and do not grant URL workers or JS eval", () => {
  const base = "https://pinory.example/assets/app/";
  for (const requiredCapabilities of [[], ["wasm"], ["dedicatedWorker"], ["wasm", "dedicatedWorker"]] as const) {
    const html = renderAppResource("<head></head>", base, {}, base, {
      contractVersion: "1.1", minimum: "web", preferred: ["web"], requiredCapabilities: [...requiredCapabilities], optionalCapabilities: [],
    });
    assert.equal(html.includes("'wasm-unsafe-eval'"), requiredCapabilities.some(capability => capability === "wasm"));
    assert.equal(html.match(/; worker-src ([^"&]+)"/)?.[1], requiredCapabilities.some(capability => capability === "dedicatedWorker") ? "blob:" : "'none'");
    assert.doesNotMatch(html, /'unsafe-eval'|allow-same-origin/);
  }
});
