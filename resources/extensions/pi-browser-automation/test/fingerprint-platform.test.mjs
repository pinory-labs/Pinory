import test from "node:test";
import assert from "node:assert/strict";
import { fingerprintBuild, supportsFingerprintPlatform } from "../lib/fingerprint-build.mjs";

test("pins separate verified fingerprint assets for Windows and Linux x64", () => {
  const windows = fingerprintBuild("win32", "x64");
  const linux = fingerprintBuild("linux", "x64");
  assert.equal(windows.version, "148.0.7778.215");
  assert.equal(windows.archiveType, "zip");
  assert.equal(windows.sha256, "9ef3f471b7a6641b4224532522b29141ce3746e27d55788d88e2fd951f362579");
  assert.equal(linux.version, windows.version);
  assert.equal(linux.archiveType, "tar.xz");
  assert.equal(linux.sha256, "70d239830332e5820aa34dfcb284161cac0429eee25da642830afe04bda717f4");
  assert.match(linux.url, /x86_64_linux\.tar\.xz$/);
});

test("fingerprint support is fail-closed for unlisted platforms", () => {
  assert.equal(supportsFingerprintPlatform("darwin", "x64"), false);
  assert.equal(supportsFingerprintPlatform("linux", "arm64"), false);
  assert.equal(fingerprintBuild("darwin", "x64"), null);
});
