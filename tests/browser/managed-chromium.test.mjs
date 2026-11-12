import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromiumBuild as buildFor, chromiumStableMetadataUrl, stableChromiumBuild } from "../../resources/apps/pinory-browser/lib/chromium-build.mjs";
const chromiumVersion = "157.0.8103.50";
const chromiumBuild = (platform = process.platform, arch = process.arch, version = chromiumVersion) => buildFor(platform, arch, version);

const root = mkdtempSync(join(tmpdir(), "pinory-stable-browser-"));
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_AGENT_DIR = join(root, "agent");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { paths } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
const chromiumDir = join(paths.browsersDir, "chromium", chromiumVersion, `${process.platform}-${process.arch}`);
const { discoverManagedChromium, inspectManagedChromium, installManagedChromium } = await import("../../resources/apps/pinory-browser/lib/managed-chromium.mjs");
const metadata = build => ({ channels: { Stable: { channel: "Stable", version: build.version, downloads: { chrome: [{ platform: build.assetPlatform, url: build.url }] } } } });
function seed(version) {
  const build = chromiumBuild(process.platform, process.arch, version);
  const directory = join(paths.browsersDir, "chromium", version, `${process.platform}-${process.arch}`);
  const executable = join(directory, build.executable);
  mkdirSync(dirname(executable), { recursive: true }); writeFileSync(executable, "existing browser fixture");
  writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "chromium", version, platform: process.platform, arch: process.arch, executable: build.executable }));
  return executable;
}
function preparation(build, { validate = async () => {} } = {}) {
  const requests = [];
  return { requests, options: { confirm: true, validate,
    fetchImpl: async url => {
      requests.push(url);
      if (url === chromiumStableMetadataUrl) return Response.json(metadata(build));
      assert.equal(url, build.url); return new Response("official download fixture");
    },
    extract: async (_archive, stage) => { const executable = join(stage, build.executable); mkdirSync(dirname(executable), { recursive: true }); writeFileSync(executable, "new browser fixture"); },
  } };
}
test.afterEach(() => { delete process.env.PINORY_RUNTIME_INSTALL_ALLOWED; rmSync(paths.runtimeRoot, { recursive: true, force: true }); });
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("official stable metadata supports native targets and rejects arbitrary URLs and invalid versions", () => {
  for (const [platform, arch] of [["win32", "x64"], ["win32", "ia32"], ["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"]]) {
    const build = chromiumBuild(platform, arch);
    assert.deepEqual(stableChromiumBuild(metadata(build), platform, arch), build);
  }
  assert.equal(chromiumBuild("win32", "arm64"), null);
  const build = chromiumBuild(), malicious = metadata(build);
  malicious.channels.Stable.downloads.chrome[0].url = "https://example.com/chrome.zip";
  assert.throws(() => stableChromiumBuild(malicious), /unavailable or invalid/);
  assert.throws(() => stableChromiumBuild({ channels: { Stable: { channel: "Stable", version: "../../escape" } } }), /Invalid stable/);
  assert.throws(() => stableChromiumBuild({ channels: { Beta: {} } }), /Stable channel/);
});

test("offline discovery selects the newest registered browser version without network requests", () => {
  seed("136.0.7103.25"); const newest = seed(chromiumVersion);
  const before = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("offline inspection must never request updates"); };
  try { assert.equal(discoverManagedChromium(), newest); assert.equal(inspectManagedChromium().browserVersion, chromiumVersion); }
  finally { globalThis.fetch = before; }
});

test("unregistered flat programs and Playwright package versions are not browser installations", () => {
  const directory = join(paths.browsersDir, "chromium", "1.52.0", `${process.platform}-${process.arch}`);
  mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, "chrome"), "old package-version fixture");
  writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "chromium", version: "1.52.0", platform: process.platform, arch: process.arch, executable: "chrome" }));
  writeFileSync(join(paths.browsersDir, "chromium", "chrome"), "flat fixture");
  assert.equal(inspectManagedChromium().available, false);
});

test("installation requires host authorization and confirmation before contacting upstream", async () => {
  const fetchImpl = () => { throw new Error("must not contact upstream"); };
  await assert.rejects(installManagedChromium({ confirm: true, fetchImpl }), /host-authorized/);
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  await assert.rejects(installManagedChromium({ fetchImpl }), /confirm=true/);
});

test("stable installation validates before publication, registers the actual browser version and cleans its archive", async () => {
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  const build = chromiumBuild(); let checked = false;
  const fixture = preparation(build, { validate: async (executable, version) => {
    assert.equal(version, build.version); assert.ok(existsSync(executable)); checked = true;
    assert.equal(discoverManagedChromium(), null, "unfinished installations must not be discovered");
  } });
  const result = await installManagedChromium(fixture.options);
  assert.equal(checked, true); assert.equal(result.reused, false); assert.equal(result.version, build.version);
  assert.equal(discoverManagedChromium(), result.path);
  const manifest = JSON.parse(readFileSync(join(chromiumDir, ".pinory-runtime.json"), "utf8"));
  assert.equal(manifest.provider, "chrome-for-testing"); assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(fixture.requests, [chromiumStableMetadataUrl, build.url]);
  assert.deepEqual(readdirSync(paths.runtimeDownloadsDir), []);
  assert.equal(existsSync(join(paths.browsersDir, "chromium.install.lock")), false);
});

test("an explicit update reuses the latest installed version after one metadata request and no archive download", async () => {
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  const executable = seed(chromiumVersion), fixture = preparation(chromiumBuild());
  const result = await installManagedChromium(fixture.options);
  assert.equal(result.reused, true); assert.equal(result.path, executable);
  assert.deepEqual(fixture.requests, [chromiumStableMetadataUrl]);
});

test("a newer stable version is installed alongside an active task's original executable", async () => {
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  const old = seed("136.0.7103.25"), next = chromiumBuild(process.platform, process.arch, "158.0.8200.1");
  const result = await installManagedChromium(preparation(next).options);
  assert.equal(result.version, next.version); assert.equal(discoverManagedChromium(), result.path);
  assert.equal(readFileSync(old, "utf8"), "existing browser fixture");
});

test("failed validation keeps the previous browser and removes incomplete state", async () => {
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  const old = seed("136.0.7103.25"), fixture = preparation(chromiumBuild(), { validate: async () => { throw new Error("wrong native version"); } });
  await assert.rejects(installManagedChromium(fixture.options), /wrong native version/);
  assert.equal(discoverManagedChromium(), old);
  assert.equal(existsSync(chromiumDir), false); assert.equal(existsSync(`${chromiumDir}.extracting`), false);
  assert.deepEqual(readdirSync(paths.runtimeDownloadsDir), []);
  assert.equal(existsSync(join(paths.browsersDir, "chromium.install.lock")), false);
});

test("an unavailable update channel reports update failure without disabling an installed browser", async () => {
  process.env.PINORY_RUNTIME_INSTALL_ALLOWED = "1";
  const old = seed(chromiumVersion);
  await assert.rejects(installManagedChromium({ confirm: true, fetchImpl: async () => { throw new Error("offline"); } }), { code: "BROWSER_UPDATE_UNAVAILABLE" });
  assert.equal(discoverManagedChromium(), old);
  assert.equal(existsSync(join(paths.browsersDir, "chromium.install.lock")), false);
});
