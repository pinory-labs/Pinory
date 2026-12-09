import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { withFilesystemLock } from "../../../../resources/extension-runtime/runtime-lock.mjs";
import { planNodeInstallerCacheMounts } from "./installer-cache.ts";
import { prepareSupervisorInstallerCaches } from "./supervisor-installer-cache.ts";

const target = `/pinory/runtime/node/22.21.1/linux-${process.arch}/lib/node_modules/npm`;
const environment = { language: "node", dependencies: { lockFiles: { default: "package-lock.json" } } };
function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(join(tmpdir(), "pinory-installer-cache-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const source = join(root, "source"), cache = join(root, "cache");
  fs.mkdirSync(join(source, "bin"), { recursive: true });
  fs.writeFileSync(join(source, "package.json"), '{"name":"npm","version":"10.9.4"}');
  fs.writeFileSync(join(source, "bin/npm-cli.js"), "trusted installer");
  const mount = (key = "a".repeat(64)) => ({ source, target, access: "read" as const, installerCache: { key } });
  return { root, source, cache, mount };
}

test("installer planning uses the selected runtime identity and skips native Linux storage", t => {
  const { root } = fixture(t), runtimeRoot = join(root, "runtime");
  const directory = join(runtimeRoot, "node/22.21.1", "linux-" + process.arch);
  fs.mkdirSync(join(directory, "bin"), { recursive: true });
  fs.mkdirSync(join(directory, "lib/node_modules/npm/bin"), { recursive: true });
  fs.writeFileSync(join(directory, "bin/node"), "node");
  fs.writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "node", version: "22.21.1", platform: "linux", arch: process.arch, executable: "bin/node" }));
  const npm = join(directory, "lib/node_modules/npm");
  fs.writeFileSync(join(npm, "package.json"), '{"version":"10.9.4"}');
  fs.writeFileSync(join(npm, "bin/npm-cli.js"), "original");
  const first = planNodeInstallerCacheMounts(runtimeRoot, environment, "private-linux-volume");
  assert.equal(first.length, 1); assert.equal(first[0].target, target);
  assert.deepEqual(planNodeInstallerCacheMounts(runtimeRoot, environment, "private-linux-volume"), first);
  assert.deepEqual(planNodeInstallerCacheMounts(runtimeRoot, environment, "extension-data"), []);
  assert.deepEqual(planNodeInstallerCacheMounts(runtimeRoot, { language: "node" }, "private-linux-volume"), []);
  assert.deepEqual(planNodeInstallerCacheMounts(runtimeRoot, { ...environment, executable: "custom/node" }, "private-linux-volume"), []);
  fs.writeFileSync(join(npm, "bin/npm-cli.js"), "updated trusted npm");
  assert.notEqual(planNodeInstallerCacheMounts(runtimeRoot, environment, "private-linux-volume")[0].installerCache!.key, first[0].installerCache!.key);
  assert.deepEqual(planNodeInstallerCacheMounts(runtimeRoot, { language: "python", subprocesses: { node: environment } }, "private-linux-volume"),
    planNodeInstallerCacheMounts(runtimeRoot, environment, "private-linux-volume"));
});

test("extensions reuse one persistent installer without rescanning or rewriting the source", async t => {
  const { source, cache, mount } = fixture(t);
  let copies = 0;
  const filesystem = { ...fs, cpSync: ((...args: Parameters<typeof fs.cpSync>) => { copies++; fs.cpSync(...args); }) as typeof fs.cpSync };
  const first = mount();
  await prepareSupervisorInstallerCaches([first], filesystem, withFilesystemLock, cache);
  assert.notEqual(first.source, source); assert.equal(first.target, target); assert.equal(first.access, "read");
  assert.equal(fs.readFileSync(join(first.source, "bin/npm-cli.js"), "utf8"), "trusted installer");
  const second = mount();
  await prepareSupervisorInstallerCaches([second], { ...filesystem, cpSync() { throw new Error("must reuse"); } }, withFilesystemLock, cache);
  assert.equal(second.source, first.source); assert.equal(copies, 1);
  assert.equal(fs.readFileSync(join(source, "bin/npm-cli.js"), "utf8"), "trusted installer");
  assert.ok(!fs.readdirSync(join(cache, "npm")).some(name => /\.(?:partial|lock)$/.test(name)));
  const updated = mount("b".repeat(64));
  await prepareSupervisorInstallerCaches([updated], filesystem, withFilesystemLock, cache);
  assert.equal(copies, 2); assert.notEqual(updated.source, first.source);
  assert.ok(fs.existsSync(first.source), "a new version preserves an installer already in use");
});

test("failed cache publication cleans scratch and permits a later retry", async t => {
  const { source, cache, mount } = fixture(t);
  await assert.rejects(prepareSupervisorInstallerCaches([mount()], { ...fs, cpSync(_source, stage) {
    fs.mkdirSync(stage.toString(), { recursive: true }); throw new Error("copy failed");
  } }, withFilesystemLock, cache), /copy failed/);
  assert.deepEqual(fs.readdirSync(join(cache, "npm")), []);
  const retried = mount();
  await prepareSupervisorInstallerCaches([retried], fs, withFilesystemLock, cache);
  assert.ok(fs.existsSync(join(retried.source, ".pinory-installer-ready")));
  assert.ok(fs.existsSync(join(source, "bin/npm-cli.js")));
});

test("concurrent Supervisor processes publish the same installer only once", { timeout: 15000 }, async t => {
  const { root, cache, mount } = fixture(t), copies = join(root, "copies.log");
  const helper = pathToFileURL(resolve("app/core/security/sandbox/supervisor-installer-cache.ts")).href;
  const lock = pathToFileURL(resolve("resources/extension-runtime/runtime-lock.mjs")).href;
  const code = `import * as fs from 'node:fs';import {prepareSupervisorInstallerCaches} from ${JSON.stringify(helper)};
    import {withFilesystemLock} from ${JSON.stringify(lock)};
    const filesystem={...fs,cpSync(...args){fs.appendFileSync(${JSON.stringify(copies)},process.pid+String.fromCharCode(10));fs.cpSync(...args);}};
    await prepareSupervisorInstallerCaches([${JSON.stringify(mount())}],filesystem,
      (target,action)=>withFilesystemLock(target,async()=>{await new Promise(done=>setTimeout(done,300));return action();}),${JSON.stringify(cache)});`;
  const run = () => new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; }); child.on("error", fail);
    child.on("exit", code => code === 0 ? done() : fail(new Error(stderr || "cache child failed: " + code)));
  });
  await Promise.all([run(), run()]);
  assert.equal(fs.readFileSync(copies, "utf8").trim().split(/\r?\n/).length, 1);
  assert.equal(fs.readdirSync(join(cache, "npm")).length, 1);
});
