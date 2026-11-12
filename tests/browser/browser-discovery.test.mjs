import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectFingerprintInstallation, browserInstallationError } from "../../resources/apps/pinory-browser/lib/browser-discovery.mjs";
test("unregistered files are diagnosed without starting them or asking for reinstallation", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-discovery-"));
  try {
    const component = join(root, "browsers/fingerprint-chromium"); mkdirSync(component, { recursive: true });
    writeFileSync(join(component, "chrome"), "not-an-executable");
    const found = inspectFingerprintInstallation([root], { platform: "linux", arch: "x64" });
    assert.equal(found.available, false); assert.equal(found.checked[0].status, "unregistered-program");
    assert.equal(browserInstallationError(found).code, "BROWSER_PROGRAM_UNAVAILABLE");
    assert.match(browserInstallationError(found).message, /browserPath/);
    const directory = join(component, "150.0.7871.186/linux-x64"); mkdirSync(directory, { recursive: true });
    assert.ok(inspectFingerprintInstallation([root], { platform: "linux", arch: "x64" }).checked.some(item => item.status === "invalid-installation-metadata"));
    writeFileSync(join(directory, "chrome"), "fixture");
    writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: "150.0.7871.186", platform: "linux", arch: "x64", executable: "chrome" }));
    const ready = inspectFingerprintInstallation([root], { platform: "linux", arch: "x64" });
    assert.equal(ready.available, true); assert.equal(ready.layout, "versioned");
    assert.equal(inspectFingerprintInstallation([root], { platform: "linux", arch: "arm64" }).status, "unsupported-platform");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a registered different fingerprint version is reported for update and never executed as the pinned build", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-version-discovery-"));
  try {
    const directory = join(root, "browsers/fingerprint-chromium/148.0.1.1/linux-x64"); mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "chrome"), "fixture");
    writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: "148.0.1.1", platform: "linux", arch: "x64", executable: "chrome" }));
    const found = inspectFingerprintInstallation([root], { platform: "linux", arch: "x64" });
    assert.equal(found.available, false);
    assert.equal(found.requiredVersion, "150.0.7871.186");
    assert.ok(found.checked.some(item => item.status === "version-mismatch" && item.versions.includes("148.0.1.1")));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
