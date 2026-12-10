import test from "node:test";
import assert from "node:assert/strict";
import { detectClientEnvironment, matchObscuraProfile } from "../../resources/apps/pinory-browser/ui/client-environment.mjs";

test("Obscura matches only a supported desktop OS and the nearest available Chromium major", () => {
  const match = (fingerprintPlatform, userAgent) => matchObscuraProfile({ fingerprintPlatform, userAgent })?.id;
  assert.equal(match("macos", "Chrome/145.0"), 6);
  assert.equal(match("windows", "Chrome/150.0 Edg/150.0"), 3);
  assert.equal(match("windows", "Chromium/142.0"), 0);
  assert.equal(match("linux", "Chrome/150.0"), undefined);
  assert.equal(match(undefined, "Chrome/150.0"), undefined);
  assert.equal(match("macos", "Version/18.0 Safari/605.1"), undefined);
});
test("local browser inspection uses display dimensions, not the App iframe dimensions", () => {
  const result = detectClientEnvironment({ navigator: { language: "zh-CN", platform: "Win32", userAgent: "test-browser", hardwareConcurrency: 8 },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040 }, devicePixelRatio: 1.25 });
  assert.deepEqual(result.viewport, { width: 1920, height: 1040 });
  assert.equal(result.locale, "zh-CN"); assert.equal(result.platform, "Win32");
  assert.equal(result.fingerprintPlatform, "windows");
  assert.equal(result.screen.pixelRatio, 1.25);
  assert.equal(result.cookies, undefined); assert.equal(result.canvas, undefined);
  assert.deepEqual(result.rendering, { canvas: null, webgl: null });
});

test("mobile client identities are not copied as a desktop OS", () => {
  const result = detectClientEnvironment({ navigator: { language: "en-US", platform: "Linux armv8", userAgent: "Android" }, screen: { width: 390, height: 844 } });
  assert.equal(result.fingerprintPlatform, undefined);
});
