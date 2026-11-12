import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-storage-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const storage = await import(`../../resources/apps/pinory-browser/lib/storage.mjs?storage=${Date.now()}`);
const workflow = await import(`../../resources/apps/pinory-browser/lib/workflow.mjs?workflow=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true }));

test("new fingerprint identities generate a persistent seed without running a browser", () => {
  const saved = storage.saveAccount({ accountId: "auto-seed", mode: "fingerprint" });
  assert.equal(Number.isInteger(saved.fingerprintSeed), true);
  assert.ok(saved.fingerprintSeed >= 0 && saved.fingerprintSeed <= 0xffffffff);
  assert.deepEqual(saved.disableSpoofing, ["canvas"]);
  assert.equal(saved.gpuMode, "seed");
  const updated = storage.saveAccount({ accountId: "auto-seed", mode: "fingerprint", locale: "zh-CN" });
  assert.equal(updated.fingerprintSeed, saved.fingerprintSeed);
  const requested = storage.saveAccount({ accountId: saved.id, disableSpoofing: ["audio"] });
  assert.deepEqual(requested.disableSpoofing, ["audio"]);
  assert.equal(requested.fingerprintSeed, saved.fingerprintSeed);
  storage.saveAccount({ accountId: saved.id, gpuMode: "seed", disableSpoofing: [] });
  const preserved = storage.saveAccount({ accountId: saved.id, locale: "zh-CN" });
  assert.equal(preserved.gpuMode, "seed"); assert.deepEqual(preserved.disableSpoofing, []);
  assert.throws(() => storage.saveAccount({ accountId: "invalid-seed", mode: "fingerprint", fingerprintSeed: -1 }), { code: "BROWSER_ACCOUNT_INVALID" });
  assert.throws(() => storage.saveAccount({ accountId: "invalid-window", mode: "chrome", viewport: { width: 0, height: 600 } }), { code: "BROWSER_ACCOUNT_INVALID" });
});

test("read-only global accounts remain usable while registry mutations are rejected", () => {
  const account = storage.saveAccount({ accountId: "global-read-only", mode: "chrome" }, "global");
  process.env.PINORY_BROWSER_GLOBAL_ACCOUNT_WRITE_ALLOWED = "0";
  try {
    assert.equal(storage.findAccount(account.id).accountScope, "global");
    assert.ok(storage.accountProfileDir(account));
    assert.throws(() => storage.saveAccount({ accountId: account.id, mode: "chrome" }, "global"), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
    assert.throws(() => storage.deleteAccount(account.id, "global"), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
    assert.equal(storage.saveAccount({ accountId: "still-project", mode: "chrome" }).accountScope, "project");
  } finally { delete process.env.PINORY_BROWSER_GLOBAL_ACCOUNT_WRITE_ALLOWED; }
});

test("account registry saves fixed fingerprint identity without credentials", () => {
  const saved = storage.saveAccount({
    accountId: "shop-a",
    mode: "fingerprint",
    fingerprintSeed: 184721,
    proxyServer: "socks5://127.0.0.1:19001",
    timezone: "America/Los_Angeles",
    locale: "en-US",
    gpuMode: "real",
    disableSpoofing: ["font", "canvas"],
    interactionMode: "humanized"
  });
  assert.equal(saved.id, "shop-a");
  assert.equal(saved.fingerprintSeed, 184721);
  assert.equal(storage.getAccount("shop-a").gpuMode, "real");
  assert.deepEqual(storage.getAccount("shop-a").disableSpoofing, ["font", "canvas"]);
  assert.equal(storage.getAccount("shop-a").interactionMode, "humanized");
  assert.deepEqual(storage.getAccount("shop-a").viewport, { width: 1920, height: 1080 });
});

test("device rendering references remain diagnostic and preserve the chosen GPU and Canvas policy", () => {
  const fingerprintReference = { platform: "Win32", capturedAt: "2026-11-12T00:00:00.000Z",
    canvas: { probe: "pinory-canvas-v1", hash: "1234abcd", length: 1200 },
    webgl: { version: "WebGL 2.0", vendor: "Example", renderer: "Reference GPU", extensionCount: 20, maxTextureSize: 16384 } };
  const saved = storage.saveAccount({ accountId: "rendering-choice", mode: "fingerprint", gpuMode: "real", disableSpoofing: ["canvas"], fingerprintReference });
  assert.deepEqual(saved.fingerprintReference, fingerprintReference);
  const updated = storage.saveAccount({ accountId: saved.id, mode: "fingerprint", locale: "en-US" });
  assert.equal(updated.gpuMode, "real"); assert.deepEqual(updated.disableSpoofing, ["canvas"]);
  assert.deepEqual(updated.fingerprintReference, fingerprintReference);
  assert.equal(storage.saveAccount({ accountId: saved.id, mode: "fingerprint", fingerprintReference: null }).fingerprintReference, undefined);
  assert.throws(() => storage.saveAccount({ accountId: "bad-reference", mode: "fingerprint", fingerprintReference: { ...fingerprintReference, platform: "x".repeat(129) } }), { code: "BROWSER_ACCOUNT_INVALID" });
});

test("account registry persists and validates the default viewport", () => {
  const saved = storage.saveAccount({
    accountId: "compact-browser",
    mode: "chrome",
    viewport: { width: 1366, height: 768 }
  });
  assert.deepEqual(saved.viewport, { width: 1366, height: 768 });
  assert.throws(() => storage.saveAccount({ accountId: "bad-viewport", mode: "chrome", viewport: { width: 319, height: 768 } }), /viewport.width/);
  assert.throws(() => storage.saveAccount({ accountId: "bad-viewport-height", mode: "chrome", viewport: { width: 1366, height: 4321 } }), /viewport.height/);
  assert.throws(() => storage.saveAccount({ accountId: "bad-viewport-type", mode: "chrome", viewport: { width: "1920", height: 1080 } }), /viewport.width/);
});

test("account lookup falls back from project to global and reports the matched layer", () => {
  storage.saveAccount({ accountId: "layered-default", mode: "chrome" }, "global");
  assert.equal(storage.findAccount("layered-default").accountScope, "global");
  assert.equal(storage.findAccount("layered-default", "project"), null);
  storage.saveAccount({ accountId: "layered-default", mode: "fingerprint", fingerprintSeed: 7 }, "project");
  assert.equal(storage.findAccount("layered-default").accountScope, "project");
  assert.equal(storage.findAccount("layered-default", "global").mode, "chrome");
  const matches = storage.listAccounts().filter(account => account.id === "layered-default");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].accountScope, "project");
  assert.equal(storage.listAccounts("global").find(account => account.id === "layered-default").mode, "chrome");
  assert.equal(storage.listAccounts(undefined, true).filter(account => account.id === "layered-default").length, 2);
});

test("account registry rejects unknown spoofing surfaces", () => {
  assert.throws(() => storage.saveAccount({
    accountId: "bad-spoofing",
    mode: "fingerprint",
    fingerprintSeed: 1,
    disableSpoofing: ["unknown"]
  }), /unsupported disableSpoofing value/);
});

test("account registry rejects authenticated proxy URLs", () => {
  assert.throws(() => storage.saveAccount({
    accountId: "bad-proxy",
    mode: "fingerprint",
    fingerprintSeed: 1,
    proxyServer: "http://user:password@example.com:8080"
  }), /must not contain credentials/);
});

test("account registry validates domain allowlists", () => {
  const saved = storage.saveAccount({
    accountId: "domain-list",
    mode: "chrome",
    allowedDomains: ["Example.COM", "example.com", "localhost", "127.0.0.1"]
  });
  assert.deepEqual(saved.allowedDomains, ["example.com", "localhost", "127.0.0.1"]);
  for (const domain of ["*.example.com", ".example.com", "https://example.com", "example.com:443", "com"]) {
    assert.throws(() => storage.saveAccount({
      accountId: `bad-domain-${domain.length}`,
      mode: "chrome",
      allowedDomains: [domain]
    }), /invalid allowed domain/);
  }
});

test("isInside handles POSIX boundaries without prefix false positives", () => {
  assert.equal(storage.isInside("/data/project/.pi/skills", "/data/project/.pi/skills/browser/SKILL.md"), true);
  assert.equal(storage.isInside("/data/project/.pi/skills", "/data/project/.pi/skills"), true);
  assert.equal(storage.isInside("/data/project/.pi/skills", "/data/project/.pi/skills-old/SKILL.md"), false);
  assert.equal(storage.isInside("/data/project/.pi/skills", "/data/project/.pi/skills/../secrets"), false);
});

test("isInside keeps Windows drive and separator handling", () => {
  assert.equal(storage.isInside("F:\\project\\.pi\\skills", "F:\\project\\.pi\\skills\\browser\\SKILL.md"), true);
  assert.equal(storage.isInside("F:\\project\\.pi\\skills", "F:\\project\\.pi\\skills-old\\SKILL.md"), false);
  assert.equal(storage.isInside("F:\\project\\.pi\\skills", "F:\\project\\other"), false);
});

test("workflow persists and exports a global skill", () => {
  storage.saveWorkflow({
    version: 1,
    name: "Example Search",
    description: "Run an example search.",
    parameters: { query: { type: "string", required: true, sensitive: false } },
    steps: [
      { id: "open-example", type: "open", url: "https://example.com" },
      { id: "fill-query", type: "type", locator: "input[name=q]", value: { $param: "query" }, sensitive: false }
    ],
    outputs: {}
  });
  const exported = workflow.exportWorkflowSkill({ name: "Example Search", overwrite: true });
  assert.equal(exported.skill, "browser-workflow-example-search");
  assert.deepEqual(exported.parameters, ["query"]);
});
