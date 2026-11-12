import test from "node:test";
import assert from "node:assert/strict";
import { fingerprintBuild, supportsFingerprintPlatform } from "../../resources/apps/pinory-browser/lib/fingerprint-build.mjs";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installedFingerprintVersion } from "../../resources/apps/pinory-browser/lib/fingerprint-installation.mjs";

test("an old or unknown installation is never reported as the download version", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-fingerprint-version-"));
  try {
    assert.equal(installedFingerprintVersion(root), null);
    writeFileSync(join(root, "148.0.7750.1.manifest"), "");
    assert.equal(installedFingerprintVersion(root), null);
    writeFileSync(join(root, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: "150.0.7871.186" }));
    assert.equal(installedFingerprintVersion(root), "150.0.7871.186");
    writeFileSync(join(root, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: "invalid" }));
    assert.equal(installedFingerprintVersion(root), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("pins separate verified fingerprint assets for Windows and Linux x64", () => {
  const windows = fingerprintBuild("win32", "x64");
  const linux = fingerprintBuild("linux", "x64");
  assert.equal(windows.version, "150.0.7871.186");
  assert.equal(windows.archiveType, "zip");
  assert.equal(windows.sha256, "4d549c326e51ebbabf562fd365eb5380d9d4a81200da2c60f075c688d9a77e03");
  assert.equal(linux.version, windows.version);
  assert.equal(linux.archiveType, "tar.xz");
  assert.equal(linux.sha256, "48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055");
  assert.match(linux.url, /x86_64_linux\.tar\.xz$/);
});

test("fingerprint support is fail-closed for unlisted platforms", () => {
  assert.equal(supportsFingerprintPlatform("darwin", "x64"), false);
  assert.equal(supportsFingerprintPlatform("linux", "arm64"), false);
  assert.equal(fingerprintBuild("darwin", "x64"), null);
});
