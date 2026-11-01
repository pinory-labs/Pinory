import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import { runtimeDir } from "../../app/core/paths.ts";
import { CapabilityBroker, createSystemPrincipal } from "../../app/core/security/broker.ts";
import { createDefaultSecurityPolicy } from "../../app/core/security/policy.ts";
import { ExecutionRunner, getRunnerCapabilities } from "../../app/core/security/runner.ts";
import { projectContainers } from "../../app/core/security/sandbox/project-containers.ts";
import { fingerprintBuild } from "../../resources/apps/pinory-browser/lib/fingerprint-build.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const build = fingerprintBuild("linux", process.arch);
const directory = build && join(runtimeDir, "browsers", "fingerprint-chromium", build.version, "linux-" + process.arch);
const binary = directory && existsSync(directory)
  ? [join(directory, "chrome"), ...readdirSync(directory).map(name => join(directory, name, "chrome"))].find(existsSync) : undefined;
const available = Boolean(binary && getRunnerCapabilities().some(item => item.backend === "container" && item.available));
const testImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();

test("Linux Fingerprint Chromium recovers crashed pages through the common project Runner", {
  skip: available && testImage ? false : "Requires PINORY_TEST_SUPERVISOR_IMAGE and Linux Fingerprint Chromium", timeout: 120000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-sandbox-"));
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  broker.addGrant({ scope: "session", sessionId: "browser-test", principalId: "fixture", capability: "process.exec", effect: "allow" });
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "browser-test", chain: [{ kind: "user", id: "fixture" }] });
  try {
    const result = await new ExecutionRunner(broker).run({
      executable: "node", arguments: ["--test", "/pinory/source/tests/browser/crash-recovery.integration.test.mjs"], cwd: root, principal,
      env: { PINORY_TEST_BROWSER_PATH: "/pinory/test-browser/" + relative(directory, binary).replaceAll("\\", "/"), PINORY_TEST_BROWSER_MODE: "fingerprint" },
      constraints: { runner: "isolated-strict", roots: [root], network: "deny", timeoutMs: 100000,
        containerImage: testImage,
        allowedEnvironment: ["PINORY_TEST_BROWSER_PATH", "PINORY_TEST_BROWSER_MODE"] },
      readOnlyMounts: [
        { source: join(repo, "resources"), target: "/pinory/source/resources" },
        { source: join(repo, "tests", "browser"), target: "/pinory/source/tests/browser" },
        { source: dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), target: "/pinory/source/node_modules/playwright-core" },
        { source: directory, target: "/pinory/test-browser" }
      ]
    });
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /# pass 1/);
  } finally {
    await projectContainers.closeProject(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
