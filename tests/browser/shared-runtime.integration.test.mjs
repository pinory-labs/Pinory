import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Linux project reuses shared fingerprint runtime and a global account without global configuration rights", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE, timeout: 120000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-shared-runtime-"));
  const other = join(root, "second-project");
  const previousImage = process.env.PINORY_CONTAINER_IMAGE;
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  const call = async (name, args = {}) => {
    const result = await browserCall(root, name, args); assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent;
  };
  const id = `global-fixture-${process.pid}`;
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const account = await call("account_save", { accountId: id, accountScope: "global", mode: "fingerprint", fingerprintPlatform: "windows", hardwareConcurrency: 4, locale: "zh-CN", timezone: "Asia/Shanghai", confirm: true });
    assert.equal(Number.isInteger(account.fingerprintSeed), true);
    await stopBrowserServices(root);
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
    const environment = await call("browser_environment");
    assert.equal(environment.platform, "linux"); assert.equal(environment.fingerprintChromium.available, true);
    assert.match(environment.fingerprintChromium.path, /\/150\.0\.7871\.186\/linux-x64\//);
    assert.equal(environment.accountCapabilities.globalWritable, false);
    await assert.rejects(browserCall(root, "account_save", { accountId: id, accountScope: "global", mode: "chrome", confirm: true }), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
    const launched = await call("browser_launch", { session: "fixture", accountId: id, url: "about:blank", headed: false, confirm: true });
    assert.equal(launched.accountScope, "global");
    writeProjectRuntimeSettings(other, { executionMode: "project-isolated", approvalMode: "trusted" });
    const conflict = await browserCall(other, "browser_launch", { session: "another-owner", accountId: id, url: "about:blank", headed: false, confirm: true });
    assert.equal(conflict.isError, true);
    assert.equal(conflict.structuredContent.code, "BROWSER_PROFILE_BUSY");
    assert.equal(conflict.structuredContent.phase, "profile_ownership");
    const identity = await call("browser_identity_probe", { session: "fixture" });
    assert.equal(identity.browser.hardwareConcurrency, 4);
    assert.match(identity.browser.platform, /Win/);
    assert.equal(identity.browser.timezone, "Asia/Shanghai");
    await call("browser_stop", { session: "fixture", confirm: true });
  } finally {
    await stopBrowserServices(other);
    await projectContainers.removeProject(other);
    await stopBrowserServices(root);
    await projectContainers.removeProject(root);
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    try { await call("account_delete", { accountId: id, accountScope: "global", confirm: true }); } finally { await stopBrowserServices(root); }
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
