import test from "node:test";
import assert from "node:assert/strict";
import { buildBrowserEnv, buildLaunchArgs, isContainerRoot, resolveBrowserTempDir, resolveHeaded } from "../../resources/apps/pinory-browser/lib/browser-manager.mjs";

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
  assert.ok(args.includes("--disable-background-timer-throttling"));
  assert.ok(args.includes("--disable-renderer-backgrounding"));
  assert.ok(args.includes("--window-size=1920,1080"));
  assert.ok(args.includes(`--fingerprint-platform=${process.platform === "linux" ? "linux" : "windows"}`));
  assert.equal(args.includes("--no-sandbox"), isContainerRoot());
});

test("launch viewport overrides the account default for one browser session", () => {
  const args = buildLaunchArgs({
    account: { viewport: { width: 1366, height: 768 } },
    viewport: { width: 1600, height: 900 },
    selectedMode: "chrome",
    profileDir: process.platform === "win32" ? "F:\\profile" : "/tmp/profile",
    port: 39992,
    headed: true
  });
  assert.ok(args.includes("--window-size=1600,900"));
  assert.equal(args.includes("--headless=new"), false);
  assert.equal(args.includes("--start-maximized"), false);
});

test("GPU and Canvas policy choices independently reach native fingerprint launch flags", () => {
  for (const gpu of ["real", "seed"]) for (const canvas of ["real", "seed"]) {
    const args = buildLaunchArgs({ account: { fingerprintSeed: 42, gpuMode: gpu, disableSpoofing: canvas === "real" ? ["font", "canvas"] : ["font"] },
      selectedMode: "fingerprint", profileDir: process.platform === "win32" ? "F:\\profile" : "/tmp/profile", port: 39993, headed: false });
    const real = args.find(value => value.startsWith("--disable-spoofing="))?.split("=")[1].split(",") ?? [];
    assert.equal(real.includes("gpu"), gpu === "real"); assert.equal(real.includes("canvas"), canvas === "real");
    assert.equal(real.includes("font"), true);
  }
});

test("fingerprint launch defaults Canvas to real and leaves the GPU default unchanged", () => {
  const args = buildLaunchArgs({ account: { fingerprintSeed: 42 }, selectedMode: "fingerprint", profileDir: "/tmp/default-policy", port: 39995, headed: false });
  assert.ok(args.includes("--disable-spoofing=canvas"));
});

test("a copied desktop identity configures fingerprint OS and CPU independently of the runtime OS", () => {
  const args = buildLaunchArgs({ account: { fingerprintSeed: 99, fingerprintPlatform: "macos", hardwareConcurrency: 12 },
    selectedMode: "fingerprint", profileDir: "/tmp/fingerprint-test", port: 39994, headed: false });
  assert.ok(args.includes("--fingerprint-platform=macos"));
  assert.ok(args.includes("--fingerprint-hardware-concurrency=12"));
});

test("invalid launch viewport fails before browser arguments are built", () => {
  assert.throws(() => buildLaunchArgs({
    viewport: { width: 0, height: 1080 },
    selectedMode: "chrome",
    profileDir: "/tmp/profile",
    port: 39993,
    headed: false
  }), /viewport.width/);
});

test("Linux Chromium keeps a strictly private inherited temporary directory", () => {
  const fsOps = fakeTempFs(() => 0o40700);
  const warnings = [];
  const directory = resolveBrowserTempDir({
    platform: "linux",
    env: { TMPDIR: "/data/runtime-home/Temp" },
    uid: 1000,
    fsOps,
    warn: (message) => warnings.push(message)
  });

  assert.equal(directory, "/data/runtime-home/Temp");
  assert.equal(warnings.length, 0);
  assert.equal(fsOps.removed.length, 1);
});

test("Linux Chromium falls back once when inherited storage changes 0700 to 0705", () => {
  const fsOps = fakeTempFs((path) => path.startsWith("/data/") ? 0o40705 : 0o40700);
  const warnings = [];
  const options = {
    platform: "linux",
    env: { TMPDIR: "/data/runtime-home/Temp", TEMP: "/data/runtime-home/Temp", TMP: "/data/runtime-home/Temp" },
    uid: 1000,
    fsOps,
    warn: (message) => warnings.push(message)
  };

  assert.equal(resolveBrowserTempDir(options), "/tmp/pinory-browser-1000");
  assert.equal(resolveBrowserTempDir(options), "/tmp/pinory-browser-1000");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /using \/tmp\/pinory-browser-1000 for Chromium only/);
  assert.ok(fsOps.chmodded.some(({ path, mode }) => path === "/tmp/pinory-browser-1000" && mode === 0o700));
  assert.equal(fsOps.removed.length, 4);
});

test("an explicitly configured Linux Chromium temp directory fails closed when permissions stay broad", () => {
  const fsOps = fakeTempFs(() => 0o40705);
  assert.throws(
    () => resolveBrowserTempDir({
      platform: "linux",
      env: { PINORY_BROWSER_TMP_DIR: "/data/browser-temp", TMPDIR: "/tmp" },
      uid: 1000,
      fsOps
    }),
    /PINORY_BROWSER_TMP_DIR must support strict 0700 permissions.*permissions are 705/
  );
});

test("a Linux temp candidate is rejected when its permission probe cannot be removed", () => {
  const fsOps = fakeTempFs(() => 0o40700);
  fsOps.rmSync = () => { throw new Error("cleanup denied"); };
  assert.throws(
    () => resolveBrowserTempDir({
      platform: "linux",
      env: { PINORY_BROWSER_TMP_DIR: "/tmp/custom-browser-temp" },
      uid: 1000,
      fsOps
    }),
    /cannot remove permission probe.*cleanup denied/
  );
});

test("browser child environment uses one resolved temporary directory", () => {
  const env = buildBrowserEnv(
    { proxyRef: "BROWSER_PROXY_PASSWORD", timezone: "Asia/Shanghai" },
    "/tmp/pinory-browser-1000",
    {
      BROWSER_PROXY_PASSWORD: "secret",
      OPENAI_API_KEY: "secret-2",
      PINORY_SECRET_BROKER_TOKEN: "secret-3",
      SAFE_BROWSER_FLAG: "1",
      DISPLAY: ":0",
      TMPDIR: "/old-a",
      TEMP: "/old-b",
      TMP: "/old-c"
    }
  );
  assert.equal(env.BROWSER_PROXY_PASSWORD, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.PINORY_SECRET_BROKER_TOKEN, undefined);
  assert.equal(env.SAFE_BROWSER_FLAG, "1");
  assert.equal(env.DISPLAY, ":0");
  assert.equal(env.TZ, "Asia/Shanghai");
  assert.equal(env.TMPDIR, "/tmp/pinory-browser-1000");
  assert.equal(env.TEMP, env.TMPDIR);
  assert.equal(env.TMP, env.TMPDIR);
});

function fakeTempFs(modeForPath) {
  const removed = [];
  const chmodded = [];
  return {
    removed,
    chmodded,
    mkdirSync() {},
    chmodSync(path, mode) { chmodded.push({ path, mode }); },
    statSync(path) { return { mode: modeForPath(path) }; },
    rmSync(path) { removed.push(path); }
  };
}
