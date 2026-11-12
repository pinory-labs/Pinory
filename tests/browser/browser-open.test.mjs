import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "browser-open-"));
process.env.PINORY_PROJECT_DIR = root;
process.env.PINORY_AGENT_DIR = join(root, "home/.pi");
const { callTool, manager } = await import("../../resources/apps/pinory-browser/lib/tools.mjs");
const { saveAccount, deleteAccount } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
test.after(() => rmSync(root, { recursive: true, force: true }));

test("open resolves the configured layered default and starts once without discovery calls", async t => {
  saveAccount({ accountId: "default", mode: "chrome" }, "global");
  const launches = [];
  t.mock.method(manager, "environment", () => assert.fail("no environment preflight"));
  t.mock.method(manager, "open", () => assert.fail("a fresh launch already opens the URL"));
  t.mock.method(manager, "launch", async args => { launches.push(args); return { mode: args.mode, accountId: args.accountId }; });
  const args = { session: "web", url: "https://example.test", confirm: true };
  const result = await callTool("browser_open", args);
  assert.equal(result.started, true);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].accountId, "default");
  assert.equal(launches[0].accountScope, "global");
  assert.equal(launches[0].url, args.url);
  await assert.rejects(callTool("browser_open", { ...args, accountScope: "project" }), { code: "BROWSER_ACCOUNT_NOT_CONFIGURED" });
  assert.equal(launches.length, 1, "explicit scope never falls back to global");
  deleteAccount("default", "global");
});

test("opening an existing session needs no account registry and preserves its identity", async t => {
  const session = "current";
  manager.sessions.set(session, { session, accountId: "shop", accountScope: "project", mode: "fingerprint" });
  let navigations = 0;
  t.mock.method(manager, "launch", () => assert.fail("do not launch again"));
  t.mock.method(manager, "open", async (name, url, newTab) => { navigations++; return { name, url, newTab }; });
  try {
    const result = await callTool("browser_open", { session, url: "https://example.test", newTab: true });
    assert.equal(result.newTab, true);
    for (const selection of [{ accountId: "other" }, { accountScope: "global" }, { mode: "chrome" }]) {
      await assert.rejects(callTool("browser_open", { session, url: "https://example.test", ...selection }), { code: "BROWSER_SESSION_CONFIGURATION_MISMATCH" });
    }
    assert.equal(navigations, 1);
  } finally { manager.sessions.delete(session); }
});

test("new opens require confirmation and concurrent opens do not duplicate navigation", async t => {
  let release;
  t.mock.method(manager, "launch", () => new Promise(resolve => { release = resolve; }));
  t.mock.method(manager, "open", () => assert.fail("no navigation replay"));
  const args = { session: "concurrent", url: "https://example.test", mode: "chrome" };
  await assert.rejects(callTool("browser_open", args), /confirm=true/);
  const first = callTool("browser_open", { ...args, confirm: true });
  await assert.rejects(callTool("browser_open", { ...args, confirm: true }), { code: "BROWSER_SESSION_BUSY" });
  release({ mode: "chrome" }); await first;
});

test("opening a starting or closing session returns busy without another launch", async t => {
  t.mock.method(manager, "launch", () => assert.fail("no second launch"));
  t.mock.method(manager, "open", () => assert.fail("no navigation during lifecycle changes"));
  for (const state of [{ starting: true }, { stopping: true }]) {
    manager.sessions.set("transition", { session: "transition", ...state });
    try { await assert.rejects(callTool("browser_open", { session: "transition", url: "about:blank", confirm: true }), { code: "BROWSER_SESSION_BUSY" }); }
    finally { manager.sessions.delete("transition"); }
  }
});

test("failed and cancelled opens release their in-flight entry without retrying", async t => {
  let attempts = 0;
  t.mock.method(manager, "launch", async () => { attempts++; throw Object.assign(new Error("unavailable"), { code: "BROWSER_PROGRAM_UNAVAILABLE" }); });
  const args = { session: "failed", url: "https://example.test", mode: "chrome", confirm: true };
  await assert.rejects(callTool("browser_open", args), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
  await assert.rejects(callTool("browser_open", args), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
  assert.equal(attempts, 2, "only explicit caller retries execute");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(callTool("browser_open", args, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(attempts, 2);
});

test("launch forwards only public launch settings, never hidden identity overrides", async t => {
  let launch;
  t.mock.method(manager, "launch", async args => { launch = args; return { mode: args.mode }; });
  await callTool("browser_launch", { session: "public-only", mode: "chrome", confirm: true,
    transientAccount: { browserPath: "untrusted" }, disposable: true });
  assert.equal(launch.transientAccount, undefined);
  assert.equal(launch.disposable, undefined);
});
