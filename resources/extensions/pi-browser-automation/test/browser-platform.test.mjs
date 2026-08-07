import test from "node:test";
import assert from "node:assert/strict";
import { buildLaunchArgs, isContainerRoot, resolveHeaded } from "../lib/browser-manager.mjs";

test("omitted headed mode follows the host display environment", () => {
  const withoutDisplay = resolveHeaded(undefined, {});
  const withX11 = resolveHeaded(undefined, { DISPLAY: ":99" });
  const withWayland = resolveHeaded(undefined, { WAYLAND_DISPLAY: "wayland-0" });
  if (process.platform === "win32") {
    assert.equal(withoutDisplay, true);
  } else {
    assert.equal(withoutDisplay, false);
  }
  assert.equal(withX11, true);
  assert.equal(withWayland, true);
});

test("explicit headed mode fails clearly without a Linux display", () => {
  if (process.platform === "win32") return;
  assert.throws(() => resolveHeaded(true, {}), /no DISPLAY or WAYLAND_DISPLAY/);
});

test("fingerprint launch arguments match the current supported platform", () => {
  const args = buildLaunchArgs({
    account: { fingerprintSeed: 424242, locale: "zh-CN", disableSpoofing: [] },
    selectedMode: "fingerprint",
    profileDir: process.platform === "win32" ? "F:\\profile" : "/tmp/profile",
    port: 39991,
    headed: false
  });
  assert.ok(args.includes("--headless=new"));
  assert.ok(args.includes(`--fingerprint-platform=${process.platform === "linux" ? "linux" : "windows"}`));
  assert.equal(args.includes("--no-sandbox"), isContainerRoot());
});
