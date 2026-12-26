import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { installRuntimeComponent, installedRuntimeComponent, resolveRuntimeComponentVersion, runtimeComponent, runtimeComponentCanInstall, runtimeComponentDirectory, runtimeComponents, runtimeComponentSupports } from "./runtime-catalog.mjs";

test("the managed runtime catalog is the source of supported targets, official origins and destinations", () => {
  assert.deepEqual(runtimeComponents.map(component => component.id), [
    "node", "python", "go", "rust", "dotnet", "dotnet-aspnetcore", "dotnet-sdk", "tools/rg", "tools/fd",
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

test("Rust installs only on a matching host and verifies its optional WASM target without reinstalling Cargo", async t => {
  const id = "rust", platform = process.platform, arch = process.arch, version = "1.90.0", buildTarget = "wasm32-unknown-unknown";
  if (!runtimeComponentSupports(id, platform, arch)) return t.skip("no managed Rust toolchain for this host");
  const foreignPlatform = platform === "linux" ? "win32" : "linux";
  assert.equal(runtimeComponentCanInstall(id, foreignPlatform, arch), false);
  const runtime = mkdtempSync(join(tmpdir(), "pinory-catalog-rust-"));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const suffix = platform === "win32" ? ".exe" : "";
  const bytes = Buffer.from("rustup fixture"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const policy = { runtime: { rust: { mode: "fixed", source: "origin" } }, catalog: { origin: { base: "https://static.rust-lang.org/" } } };
  let bootstraps = 0, targetAdds = 0, linkerWorks = false;
  const download = async url => {
    assert.equal(new URL(url).origin, "https://static.rust-lang.org");
    if (url.endsWith(".toml")) return new Response(`[pkg.rust]\nversion = "${version} (fixture)"\n`);
    if (url.endsWith(".sha256")) return new Response(sha256);
    bootstraps++;
    return new Response(bytes);
  };
  const result = (stdout = "", stderr = "", code = 0) => ({ code, stdout, stderr });
  const toolchainRoot = (home, toolchain) => join(home, "toolchains", toolchain);
  const run = async (exe, args, { env, cwd }) => {
    if (basename(exe) === "rustup-init" + suffix) {
      const host = args[args.indexOf("--default-host") + 1];
      assert.ok(args.includes("--no-modify-path"));
      const bin = join(toolchainRoot(env.RUSTUP_HOME, `${version}-${host}`), "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "cargo" + suffix), "cargo fixture");
      mkdirSync(join(env.CARGO_HOME, "bin"), { recursive: true });
      writeFileSync(join(env.CARGO_HOME, "bin", "rustup" + suffix), "rustup fixture");
      return result();
    }
    if (basename(exe) === "rustup" + suffix) {
      assert.deepEqual(args.slice(0, 3), ["target", "add", "--toolchain"]);
      assert.equal(args[4], buildTarget);
      assert.ok(args[3].startsWith(version + "-"));
      assert.equal(cwd, dirname(env.RUSTUP_HOME));
      const rustlib = join(toolchainRoot(env.RUSTUP_HOME, args[3]), "lib", "rustlib");
      mkdirSync(join(rustlib, buildTarget, "lib"), { recursive: true });
      writeFileSync(join(rustlib, `manifest-rust-std-${buildTarget}`), "fixture");
      targetAdds++;
      return result();
    }
    if (args[0] === "--version") return result(`cargo ${version}`);
    assert.equal(args[args.indexOf("--target") + 1], buildTarget);
    return linkerWorks ? result() : result("", "link test failed", 1);
  };
  const install = { id, platform, arch, version, layout: { runtime }, env: {}, policy, download, run };
  const ready = target => installedRuntimeComponent(id, runtime, platform, arch, version, target);
  assert.equal(await resolveRuntimeComponentVersion({ id, platform, arch, requirement: version, download }), version);
  await assert.rejects(installRuntimeComponent({ ...install, platform: foreignPlatform }), /Unsupported runtime component installation/);
  await assert.rejects(installRuntimeComponent({ ...install, buildTarget: "../foreign" }), /Unsupported build target/);
  assert.equal(bootstraps, 0);
  const base = await installRuntimeComponent(install);
  assert.equal(ready().executable, base.executable);
  assert.equal(ready(buildTarget), undefined);
  await assert.rejects(installRuntimeComponent({ ...install, buildTarget }), /link test failed/);
  assert.equal(ready(buildTarget), undefined);
  assert.equal(ready().executable, base.executable);
  linkerWorks = true;
  await Promise.all([installRuntimeComponent({ ...install, buildTarget }), installRuntimeComponent({ ...install, buildTarget })]);
  assert.equal(ready(buildTarget).executable, base.executable);
  assert.equal(bootstraps, 1);
  assert.equal(targetAdds, 1);
});
