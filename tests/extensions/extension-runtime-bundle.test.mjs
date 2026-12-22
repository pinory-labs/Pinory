import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { packageApp } from "../../scripts/package-app.mjs";
import { bundleLinuxDependencies } from "../../scripts/bundle-linux-dependencies.mjs";
import { npmArchiveCachePath, reuseNpmArchives } from "../../scripts/npm-archive-cache.mjs";
import { extensionPackageLockIssues } from "../../scripts/check-bundled-extension-locks.mjs";
import { verificationTemp } from "../verification/context.mjs";
import { packExtension, unpackExtension } from "../../app/core/platform/package-codec.ts";

const json = path => JSON.parse(readFileSync(path, "utf8"));
function fixture(t, { plugin = false, implicit = false, dependencies = {}, extra = {}, metadata = {}, manifest = {}, lockVersion = 3, code } = {}) {
  const parent = mkdtempSync(join(verificationTemp(), "extension-bundle-"));
  t.after(() => rmSync(parent, { recursive: true, force: true, maxRetries: 5 }));
  const source = join(parent, "src");
  const write = (file, data) => {
    const path = join(source, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
  };
  const root = { name: "bundle-test", dependencies, devDependencies: { builder: "1.0.0" }, ...metadata };
  const packages = { "": root, "node_modules/builder": { version: "1.0.0", dev: true } };
  for (const [key, { code = "export default 42;", ...spec }] of Object.entries(extra)) {
    const name = key.split("node_modules/").at(-1);
    packages[key] = { version: "1.0.0", ...spec };
    write(`${key}/package.json`, { name, type: "module", main: "index.js", license: "MIT", ...packages[key] });
    write(`${key}/index.js`, code);
    write(`${key}/LICENSE`, `License of ${name}`);
  }
  const filename = plugin ? "plugin.json" : "app.json";
  write(filename, { id: root.name, name: "Bundle test", runtimeEntries: implicit ? undefined : ["./main.js"],
    ...(implicit && { projectServices: { sync: { entry: "./index.ts", start: "start" } } }),
    ...(plugin && { secretProvider: { entry: "./provider.ts", factory: "createProvider" } }), ...manifest });
  write(implicit ? "index.ts" : "main.js", code);
  if (plugin) write("provider.ts", "export const createProvider = (): string => 'ok';");
  write("package.json", root);
  write("THIRD-PARTY-NOTICES.txt", "Original license");
  write("package-lock.json", { lockfileVersion: lockVersion, packages, ...(lockVersion === 2 &&
    { dependencies: { builder: { version: "1.0.0", dev: true } } }) });
  return async (installLocal = false) => {
    const out = await packageApp(source, join(parent, installLocal ? "installed" : "light"), { installLocal });
    const manifest = json(join(out, filename));
    assert.deepEqual(json(join(source, "package-lock.json")).packages, packages);
    assert.deepEqual(extensionPackageLockIssues(out), []);
    const pkg = json(join(out, "package.json"));
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(existsSync(join(out, "node_modules/builder")), false);
    const load = (entry = manifest.runtimeEntries[0]) => import(pathToFileURL(join(out, entry)).href);
    return { out, pkg, manifest, load };
  };
}

test("a browser provider shares its compiled entry and explicitly requested empty locks survive", async t => {
  const pack = fixture(t, { code: "export const provider = 'available';", manifest: {
    browserProvider: { version: 1, view: "view", entry: "./main.js" },
    serverApis: { api: { process: { command: "node", environment: { language: "node",
      dependencies: { lockFiles: { default: "./package-lock.json" } } } } } },
  } });
  const { out, manifest, load } = await pack();
  assert.equal(manifest.browserProvider.entry, manifest.runtimeEntries[0]);
  assert.equal((await load(manifest.browserProvider.entry)).provider, "available");
  assert.deepEqual(Object.keys(json(join(out, "package-lock.json")).packages), [""]);
});

test("non-optional peers are mandatory and npm v2 development trees are not shipped", async t => {
  const metadata = { peerDependencies: { adapter: "1.0.0" } };
  const code = "export default 0;";
  await assert.rejects(fixture(t, { code, metadata })(), /Missing runtime lock entry: adapter/);
  const optional = await fixture(t, { code, metadata: { ...metadata, peerDependenciesMeta: { adapter: { optional: true } } } })(true);
  assert.equal((await optional.load()).default, 0);
  const { out, load } = await fixture(t, { lockVersion: 2, dependencies: { answer: "1.0.0" },
    extra: { "node_modules/answer": {} }, code: "export { default } from 'answer';" })(true);
  const lock = json(join(out, "package-lock.json"));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.dependencies, undefined);
  assert.deepEqual(Object.keys(lock.packages), ["", "node_modules/answer"]);
  assert.equal((await load()).default, 42);
});

test("Linux deliveries reuse only verified npm archives across targets", async t => {
  const root = mkdtempSync(join(verificationTemp(), "linux-bundle-"));
  const previous = process.env.NPM_CONFIG_CACHE;
  process.env.NPM_CONFIG_CACHE = join(root, "cache");
  t.after(() => {
    if (previous === undefined) delete process.env.NPM_CONFIG_CACHE;
    else process.env.NPM_CONFIG_CACHE = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const metadata = { name: "test", dependencies: { sample: "1.0.0" } };
  const sha = createHash("sha512").update("sample archive").digest();
  const digest = sha.toString("hex");
  const cache = npmArchiveCachePath(digest);
  const dest = join(root, "vendor", "npm");
  const archive = join(dest, digest + ".tgz");
  mkdirSync(dirname(cache), { recursive: true });
  mkdirSync(dest, { recursive: true });
  writeFileSync(cache, "bad cache");
  await reuseNpmArchives([{ digest }], dest);
  assert.deepEqual(readdirSync(dest), []);
  writeFileSync(cache, "sample archive");
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
    "": metadata, "node_modules/sample": { version: "1.0.0", integrity: "sha512-" + sha.toString("base64"),
      resolved: "https://example.invalid/sample.tgz" }
  } }));
  await bundleLinuxDependencies(root, ["x64", "arm64"]);
  assert.deepEqual(readdirSync(dest), [digest + ".tgz"]);
  assert.equal(readFileSync(archive, "utf8"), "sample archive");
  writeFileSync(archive, "bad authored archive");
  await assert.rejects(bundleLinuxDependencies(root, ["x64"]), /SHA-512 mismatch/);
});

test("an implicit Pi entry shared with a service is exported once", async t => {
  const pack = fixture(t, { plugin: true, implicit: true, code: "export function start(): number { return 12; }" });
  const { manifest, load } = await pack();
  assert.deepEqual(manifest.runtimeEntries, [manifest.projectServices.sync.entry]);
  assert.equal((await load()).start(), 12);
});

test("a portable ESM plugin and secret provider run without an installation", async t => {
  const pack = fixture(t, { plugin: true, code: "import answer from 'answer'; export default answer;",
    dependencies: { answer: "1.0.0" }, extra: { "node_modules/answer": {} } });
  for (const installed of [false, true]) {
    const { out, pkg, manifest, load } = await pack(installed);
    assert.equal(pkg.dependencies, undefined);
    assert.equal(existsSync(join(out, "node_modules")), false);
    assert.equal(existsSync(join(out, "package-lock.json")), false);
    assert.match(readFileSync(join(out, "THIRD-PARTY-NOTICES.txt"), "utf8"), /Original license[\s\S]*License of answer/);
    assert.equal((await load()).default, 42);
    assert.equal((await load(manifest.secretProvider.entry)).createProvider(), "ok");
  }
});

test("only the unbundled runtime tree remains, including nested and optional platform locks", async t => {
  const pack = fixture(t, {
    code: "import x from 'answer'; import y from 'native'; export default x+y;",
    dependencies: { answer: "1.0.0", native: "1.0.0" },
    extra: {
      "node_modules/answer": {},
      "node_modules/native": { hasInstallScript: true, dependencies: { sub: "1.0.0" },
        optionalDependencies: { platform: "1.0.0" }, code: "export { default } from 'sub';" },
      "node_modules/native/node_modules/sub": {},
      "node_modules/platform": { os: ["linux"] },
    },
  });
  for (const installed of [false, true]) {
    const { out, pkg, load } = await pack(installed);
    assert.deepEqual(pkg.dependencies, { native: "1.0.0" });
    const lock = json(join(out, "package-lock.json")).packages;
    assert.deepEqual(Object.keys(lock).sort(), ["", "node_modules/native", "node_modules/native/node_modules/sub", "node_modules/platform"]);
    assert.deepEqual(lock[""].dependencies, pkg.dependencies);
    assert.equal(existsSync(join(out, "node_modules/answer")), false);
    assert.equal(existsSync(join(out, "node_modules/native")), installed);
    if (installed) assert.equal((await load()).default, 84);
  }
});

test("shared, dynamic and peer dependencies retain their runtime identity", async t => {
  for (const scenario of ["shared", "dynamic", "peer"]) {
    const shared = scenario === "shared";
    const pack = fixture(t, {
      dependencies: { answer: "1.0.0", ...(shared && { second: "1.0.0" }) },
      metadata: scenario === "peer" ? { peerDependencies: { answer: "1.0.0" } } : {},
      code: "import x from 'answer'; export default x;" + (scenario === "dynamic" ? "export const load = id => import(id);" : ""),
      extra: { "node_modules/answer": {}, ...(shared && { "node_modules/second": { dependencies: { answer: "1.0.0" } } }) },
    });
    const { pkg, load } = await pack(true);
    assert.equal(pkg.dependencies.answer, "1.0.0", scenario);
    assert.equal((await load()).default, 42);
  }
});

test("a build-only dependency cannot be borrowed from the host", async t => {
  const pack = fixture(t, { code: "import x from 'builder'; export default x;" });
  await assert.rejects(pack(), /Declare extension runtime dependencies.*builder/);
});

test("a cross-platform delivery survives ZIP import, without installed trees, secrets or other targets", async t => {
  const root = mkdtempSync(join(verificationTemp(), "delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const source = join(root, "source");
  const write = (name, value) => {
    const file = join(source, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  const sha = createHash("sha512").update("locked npm").digest();
  const npm = `vendor/npm/${sha.toString("hex")}.tgz`;
  const wheel = "vendor/linux-x64/demo-1.0-py3-none-any.whl";
  write(npm, "locked npm");
  write(wheel, "locked wheel");
  write("vendor/win32-x64/demo-1.0-py3-none-any.whl", "wrong OS");
  write("node_modules/ignored/index.js", "ignored");
  write(".env.local", "private");
  write("index.html", "<main>Test</main>");
  write("production.lock", `demo==1.0 --hash=sha256:${createHash("sha256").update("locked wheel").digest("hex")}`);
  const metadata = { name: "example", dependencies: { demo: "1.0.0" } };
  write("app.json", { id: "example", name: "Example", version: "1.0.0", apps: [{ id: "demo", entry: "index.html" }],
    serverApis: { service: { process: { command: "python", environment: {
      language: "python", version: "3.12", dependencies: { lockFiles: { "linux-x64": "production.lock" } }
    } } } } });
  write("package.json", metadata);
  write("package-lock.json", { lockfileVersion: 3, packages: {
    "": metadata, "node_modules/demo": { version: "1.0.0", integrity: "sha512-" + sha.toString("base64"),
      resolved: "https://example.invalid/demo.tgz" }
  } });
  const light = await packageApp(source, join(root, "light"));
  for (const file of [npm, wheel, ".env.local", "node_modules"]) assert.equal(existsSync(join(light, file)), false);
  const options = { withDependencies: true, target: "linux-x64" };
  const out = await packageApp(source, join(root, "offline"), options);
  const manifest = { schemaVersion: 2, id: "example/app", kind: "app", extensionId: "example", entry: "app.json",
    name: "Example", version: "1.0.0", requirements: { version: 1, environments: [
      { modes: ["project-isolated"], platforms: ["linux"], architectures: ["x64"] }
    ] } };
  const zip = join(root, "delivery.zip");
  const { coverage } = await packExtension(out, zip, manifest);
  assert.deepEqual(coverage[0].missing, []);
  assert.deepEqual(coverage[0].bundled.sort(), [npm, wheel].sort());
  const extracted = join(root, "extracted");
  await unpackExtension(zip, extracted, manifest);
  for (const path of [out, extracted]) {
    assert.equal(readFileSync(join(path, npm), "utf8"), "locked npm");
    assert.equal(readFileSync(join(path, wheel), "utf8"), "locked wheel");
    for (const file of ["node_modules", ".env.local", "vendor/win32-x64/demo-1.0-py3-none-any.whl"])
      assert.equal(existsSync(join(path, file)), false);
  }
  write(npm, "corrupted");
  await assert.rejects(packageApp(source, join(root, "failed"), options), /SHA-512/);
  assert.equal(existsSync(join(root, "failed")), false);
  assert.ok(!readdirSync(root).some(name => name.startsWith(".pinory-build-")));
  await assert.rejects(packageApp(source, join(root, "failed"), { ...options, target: "../outside" }), /delivery target/);
});
