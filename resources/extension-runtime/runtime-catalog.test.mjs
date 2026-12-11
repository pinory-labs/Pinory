import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installRuntimeComponent, installedRuntimeComponent, resolveRuntimeComponentVersion, runtimeComponent, runtimeComponentDirectory, runtimeComponents, runtimeComponentSupports } from "./runtime-catalog.mjs";

test("the managed runtime catalog is the source of supported targets, official origins and destinations", () => {
  assert.deepEqual(runtimeComponents.map(component => component.id), [
    "node", "python", "go", "dotnet", "dotnet-aspnetcore", "dotnet-sdk", "tools/rg", "tools/fd",
    "browsers/obscura", "browsers/chromium", "browsers/fingerprint-chromium"
  ]);
  for (const component of runtimeComponents) {
    assert.ok(Object.isFrozen(component));
    assert.ok(Object.isFrozen(component.origins));
    assert.ok(component.origins.every(origin => /^https:\/\/[a-z0-9.-]+$/.test(origin)));
    assert.ok(component.targets.length > 0);
    for (const target of component.targets) {
      const [platform, arch] = target.split("-");
      assert.equal(runtimeComponentSupports(component.id, platform, arch), true);
      assert.equal(runtimeComponentDirectory(component.id, "1.2.3", platform, arch),
        `${component.directory}/1.2.3/${target}`);
    }
  }
  assert.equal(runtimeComponent("not-allowlisted"), undefined);
});

test("component destinations reject unknown targets and unresolved version requirements", () => {
  assert.throws(() => runtimeComponentDirectory("node", "latest", "linux", "x64"), /version/);
  assert.throws(() => runtimeComponentDirectory("tools/rg", "1.2.3", "freebsd", "x64"), /Unsupported runtime component target/);
});

test("Chrome resolves a compatible four-part version using only the target's official archive", async () => {
  const id = "browsers/chromium", platform = "linux", arch = "x64";
  const download = async url => {
    assert.equal(url, "https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json");
    const versions = ["143.0.1.8", "143.0.1.12", "144.0.0.0"].map(version => ({ version, downloads: { chrome: [{
      platform: "linux64", url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/linux64/chrome-linux64.zip`
    }] } }));
    return Response.json({ versions });
  };
  assert.equal(await resolveRuntimeComponentVersion({ id, platform, arch, requirement: "143", download }), "143.0.1.12");
  assert.equal(await resolveRuntimeComponentVersion({ id, platform, arch, requirement: "=143.0.1.8", download }), "143.0.1.8");
});

test("browser checksum failure cleans the lock and partial files; only a verified target becomes visible", async t => {
  const id = "browsers/chromium", version = "143.0.1.12", platform = "linux", arch = "x64";
  const runtime = mkdtempSync(join(tmpdir(), "pinory-catalog-browser-"));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("fixture"), "chrome-linux64/chrome", { mode: 0o100755 });
  zip.end();
  const bytes = await buffer(zip.outputStream);
  let checksum = "";
  const download = async () => new Response(bytes, { headers: { "x-goog-hash": `crc32c=aaaa, md5=${checksum}`, "content-length": String(bytes.length) } });
  let progress;
  const install = () => installRuntimeComponent({ id, version, platform, arch, layout: { runtime }, download, onProgress: value => progress = value });
  await assert.rejects(install(), /checksum mismatch/);
  assert.deepEqual(readdirSync(join(runtime, id, version)), []);
  assert.equal(installedRuntimeComponent(id, runtime, platform, arch), undefined);
  checksum = createHash("md5").update(bytes).digest("base64");
  await install();
  assert.deepEqual(progress, { received: bytes.length, total: bytes.length });
  assert.equal(installedRuntimeComponent(id, runtime, platform, arch, `=${version}`).version, version);
  assert.equal(installedRuntimeComponent(id, runtime, platform, arch, "=143.0.1.11"), undefined);
  assert.equal(installedRuntimeComponent(id, runtime, "win32", arch), undefined);
  assert.deepEqual(readdirSync(join(runtime, id, version)), ["linux-x64"]);
});

test("Go toolchain installation uses the caller's allowlisted downloader", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "pinory-catalog-go-"));
  const requested = [];
  const blocked = new Error("blocked by catalog download policy");
  try {
    await assert.rejects(installRuntimeComponent({
      id: "go", version: "1.0.0", platform: "linux", arch: "x64",
      layout: { runtime }, env: {},
      download: async input => {
        requested.push(String(input));
        throw blocked;
      }
    }), error => error === blocked);
    assert.deepEqual(requested, ["https://go.dev/dl/?mode=json&include=all"]);
  } finally {
    rmSync(runtime, { recursive: true, force: true });
  }
});
