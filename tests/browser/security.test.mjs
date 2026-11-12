import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-security-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { callTool, manager } = await import(`../../resources/apps/pinory-browser/lib/tools.mjs?security=${Date.now()}`);
const { validateBrowserUrl } = await import(`../../resources/apps/pinory-browser/lib/browser-manager.mjs?security=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test("sensitive input rejects literal secrets before browser access", async () => {
  await assert.rejects(() => callTool("browser_type", {
    session: "missing",
    ref: 1,
    text: "do-not-log-this",
    sensitive: true,
    confirm: true
  }), /requires allowPlaintext=true/);
});

test("sensitive literal input requires explicit plaintext risk acceptance and confirmation", async () => {
  manager.sessions.set("plaintext-sensitive-test", { session: "plaintext-sensitive-test", disposable: false });
  try {
    await assert.rejects(() => callTool("browser_type", {
      session: "plaintext-sensitive-test",
      ref: 1,
      text: "not-recorded-by-plugin",
      sensitive: true,
      allowPlaintext: true,
      confirm: false
    }), /requires confirm=true/);
    let runtimeError;
    try {
      await callTool("browser_type", {
        session: "plaintext-sensitive-test",
        ref: 1,
        text: "not-recorded-by-plugin",
        sensitive: true,
        allowPlaintext: true,
        confirm: true
      });
    } catch (error) {
      runtimeError = error;
    }
    assert.ok(runtimeError);
    assert.doesNotMatch(runtimeError.message, /allowPlaintext|requires confirm/);
  } finally {
    manager.sessions.delete("plaintext-sensitive-test");
  }
});

test("provider SecretRef input fails closed when Broker identity is unavailable", async () => {
  manager.sessions.set("secret-ref-test", { session: "secret-ref-test", disposable: false });
  try {
    await assert.rejects(() => callTool("browser_type", {
      session: "secret-ref-test",
      ref: 1,
      secretRef: { source: "provider", provider: "1password", id: "op://PiAgentUI/browser-test/password" },
      sensitive: true,
      confirm: true
    }), /Broker is unavailable/);
  } finally {
    manager.sessions.delete("secret-ref-test");
  }
});

test("account identity changes require explicit confirmation", async () => {
  await assert.rejects(() => callTool("account_save", {
    accountId: "shop-a",
    mode: "fingerprint",
    fingerprintSeed: 1,
    confirm: false
  }), /requires confirm=true/);
});

test("implicit launch requires the fixed default fingerprint identity", async () => {
  await assert.rejects(() => callTool("browser_launch", {
    session: "implicit-default",
    confirm: true
  }), /browser account is not configured: default/);
});

test("launch preserves layered identity lookup and never widens an explicit account scope", async () => {
  const originalLaunch = manager.launch;
  const launches = [];
  manager.launch = async options => { launches.push(options.accountScope); return { accountId: options.accountId, mode: options.mode }; };
  try {
    await callTool("account_save", { accountId: "scope-fixture", accountScope: "global", mode: "chrome", confirm: true });
    await callTool("browser_launch", { session: "scope-fixture", accountId: "scope-fixture", confirm: true });
    assert.deepEqual(launches, ["global"]);
    await assert.rejects(callTool("browser_launch", { session: "scope-fixture", accountId: "scope-fixture", accountScope: "project", confirm: true }), error => {
      assert.equal(error.code, "BROWSER_ACCOUNT_NOT_CONFIGURED");
      assert.equal(error.toolReport.phase, "account_resolution");
      assert.deepEqual(error.toolReport.accountLookup, { accountId: "scope-fixture", requestedScope: "project", searchedScopes: ["project"] });
      assert.equal(error.toolReport.page, undefined);
      assert.match(error.toolReport.suggestion, /不自动切换范围/);
      return true;
    });
    assert.deepEqual(launches, ["global"], "a missing explicit identity must not launch or fall back");
    await callTool("account_save", { accountId: "scope-fixture", mode: "chrome", confirm: true });
    await callTool("browser_launch", { session: "scope-fixture", accountId: "scope-fixture", confirm: true });
    await callTool("browser_launch", { session: "scope-fixture", accountId: "scope-fixture", accountScope: "global", confirm: true });
    assert.deepEqual(launches, ["global", "project", "global"]);
  } finally {
    manager.launch = originalLaunch;
  }
});

test("Canvas consistency probe requires explicit confirmation", async () => {
  await assert.rejects(() => callTool("canvas_consistency_probe", {
    fingerprintSeed: 1,
    confirm: false
  }), /requires confirm=true/);
});

test("about:blank bypasses hostname allowlists while other about URLs remain blocked", () => {
  const account = { id: "url-guard", allowedDomains: ["example.com"] };
  assert.doesNotThrow(() => validateBrowserUrl("about:blank", account));
  assert.throws(() => validateBrowserUrl("about:settings", account), /only about:blank is allowed/);
  assert.throws(() => validateBrowserUrl("https://example.net/", account), /domain is not allowed/);
});

test("browser launch rejects unsafe URLs before starting Chrome", async () => {
  await callTool("account_save", {
    accountId: "url-guard",
    mode: "chrome",
    allowedDomains: ["example.com"],
    confirm: true
  });
  await assert.rejects(() => callTool("browser_launch", {
    session: "about-settings",
    accountId: "url-guard",
    url: "about:settings",
    confirm: true
  }), /only about:blank is allowed/);
  await assert.rejects(() => callTool("browser_launch", {
    session: "credential-url",
    accountId: "url-guard",
    url: "https://user:password@example.com/",
    confirm: true
  }), /must not contain credentials/);
  await assert.rejects(() => callTool("browser_launch", {
    session: "outside-domain",
    accountId: "url-guard",
    url: "https://example.net/",
    confirm: true
  }), /domain is not allowed/);
});

test("disposable sessions reject sensitive actions", async () => {
  manager.sessions.set("disposable-test", { session: "disposable-test", disposable: true });
  try {
    await assert.rejects(() => callTool("browser_click", {
      session: "disposable-test",
      ref: 1,
      sensitive: true,
      confirm: true
    }), /sensitive actions are not allowed/);
    await assert.rejects(() => callTool("browser_type", {
      session: "disposable-test",
      ref: 1,
      textRef: "TEST_SECRET",
      sensitive: true,
      confirm: true
    }), /sensitive actions are not allowed/);
    await assert.rejects(() => callTool("browser_upload", {
      session: "disposable-test",
      ref: 1,
      pathRef: "TEST_UPLOAD_PATH",
      confirm: true
    }), /uploads are not allowed/);
  } finally {
    manager.sessions.delete("disposable-test");
  }
});

test("iframe selection enforces the account domain policy", async () => {
  manager.sessions.set("frame-policy-test", {
    session: "frame-policy-test",
    connection: {
      async send(method) {
        if (method === "Page.getFrameTree") return {
          frameTree: {
            frame: { id: "main", url: "https://allowed.example/" },
            childFrames: [{ frame: { id: "blocked-frame", url: "https://blocked.example/embed?token=hidden" } }]
          }
        };
        if (method === "Target.getTargets") return { targetInfos: [] };
        throw new Error(`unexpected CDP method: ${method}`);
      }
    },
    target: { id: "main", url: "https://allowed.example/" },
    refs: new Map(),
    policyAccount: { id: "frame-policy", allowedDomains: ["allowed.example"] },
    frameSessions: new Map()
  });
  try {
    await assert.rejects(() => manager.switchFrame("frame-policy-test", "blocked-frame"), /domain is not allowed/);
  } finally {
    manager.sessions.delete("frame-policy-test");
  }
});

test("session events are bounded and drainable", () => {
  const runtime = { session: "event-test", events: [], eventSequence: 0 };
  manager.sessions.set("event-test", runtime);
  try {
    for (let index = 0; index < 205; index += 1) manager.pushEvent(runtime, "test", { value: index });
    const snapshot = manager.events("event-test", false);
    assert.equal(snapshot.events.length, 200);
    assert.equal(snapshot.events[0].value, 5);
    assert.equal(manager.events("event-test", true).events.length, 200);
    assert.equal(manager.events("event-test", false).events.length, 0);
  } finally {
    manager.sessions.delete("event-test");
  }
});

test("fingerprint identities preserve explicit Canvas choices and explain known crash risk", async () => {
  const masked = await callTool("account_save", {
    accountId: "masked-canvas",
    mode: "fingerprint",
    fingerprintSeed: 2,
    gpuMode: "seed",
    disableSpoofing: [],
    confirm: true
  });
  assert.match(masked.warnings[0], /seed-based spoofing/);
  assert.match(masked.warnings[0], /崩溃/);
  assert.deepEqual(masked.disableSpoofing, []);

  const exposed = await callTool("account_save", {
    accountId: "real-canvas",
    mode: "fingerprint",
    fingerprintSeed: 3,
    disableSpoofing: ["canvas"],
    confirm: true
  });
  assert.match(exposed.warnings[0], /link accounts/);

  const accounts = await callTool("account_list");
  for (const id of ["masked-canvas", "real-canvas"]) {
    assert.equal(accounts.find((account) => account.id === id)?.warnings?.length, 1);
  }
});
