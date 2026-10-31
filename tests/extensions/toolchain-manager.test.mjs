import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLanguageRuntime, prepareExtensionEnvironment } from "../../resources/extension-runtime/runtime-manager.mjs";

const root = mkdtempSync(join(tmpdir(), "pinory-toolchain-contract-"));
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
const platform = `${process.platform}-${process.arch}`;

test("open language declaration installs a verified distribution once, reuses the version and never polls arbitrary PATH", async () => {
  const bytes = Buffer.from("verified fictitious cross platform language"), hash = createHash("sha256").update(bytes).digest("hex");
  const layout = { runtime: join(root, "open-language") };
  const distribution = { version: "7.2.1", platforms: { [platform]: { url: "https://example.invalid/language.tar.gz", sha256: hash, root: "sdk", executable: "bin/compiler" } } };
  let downloads = 0;
  const run = async (exe, args) => {
    if (exe === "tar" && args[0] === "-tf") return { code: 0, stdout: "sdk/bin/compiler\n", stderr: "" };
    if (exe === "tar") { mkdirSync(join(args.at(-1), "sdk/bin"), { recursive: true }); writeFileSync(join(args.at(-1), "sdk/bin/compiler"), "fixture"); return { code: 0, stdout: "", stderr: "" }; }
    return { code: existsSync(exe) ? 0 : 1, stdout: "AnyLanguage 7.2.1", stderr: "" };
  };
  const options = { language: "any-language", version: "^7.2", distribution, layout, run, env: { PATH: "untrusted" }, allowInstall: true, download: async () => { downloads++; return new Response(bytes); } };
  const [one, two] = await Promise.all([resolveLanguageRuntime(options), resolveLanguageRuntime(options)]);
  assert.equal(one.executable, two.executable); assert.equal(downloads, 1);
  assert.equal((await resolveLanguageRuntime(options)).source, "portable"); assert.equal(downloads, 1);
  assert.deepEqual(readdirSync(join(layout.runtime, "any-language")), ["7.2.1"]);
  assert.ok(existsSync(join(layout.runtime, "any-language", "7.2.1", platform, ".pinory-runtime.json")));
});

test("unknown languages need an explicit executable or distribution; checksum and traversal failures leave no installation", async () => {
  const layout = { runtime: join(root, "invalid") };
  await assert.rejects(resolveLanguageRuntime({ language: "another-language", layout, env: { PATH: "" }, allowInstall: true }), /supply an executable or a pinned distribution/);
  const base = { language: "another-language", layout, env: { PATH: "" }, allowInstall: true, distribution: { version: "1.0.0", platforms: { [platform]: { url: "https://example.invalid/a.tar.gz", sha256: "0".repeat(64), executable: "compiler" } } }, download: async () => new Response("bad") };
  await assert.rejects(resolveLanguageRuntime(base), /checksum/);
  assert.deepEqual(readdirSync(join(layout.runtime, "another-language")), []);
  const escape = structuredClone(base.distribution); escape.platforms[platform].executable = "../escape";
  await assert.rejects(resolveLanguageRuntime({ ...base, distribution: escape }), /inside the archive/);
});

test("precompiled applications never select a runtime or fetch a compiler", async () => {
  const file = join(root, "native-program"); writeFileSync(file, "fixture");
  const prepared = await prepareExtensionEnvironment({ command: "./native-program", packageRoot: root,
    layout: { runtime: join(root, "must-remain-absent") }, env: {}, download: async () => { throw new Error("unexpected compiler download"); } });
  assert.equal(prepared.executable, file); assert.equal(existsSync(join(root, "must-remain-absent")), false);
});

test("Rust target check compiles and links; finding cargo alone is not sufficient", async () => {
  const cargo = join(root, "rust/bin/cargo" + (process.platform === "win32" ? ".exe" : ""));
  let linked = false;
  const run = async (exe, args) => {
    if (args.includes("--version")) return { code: 0, stdout: "cargo 1.90.0", stderr: "" };
    if (args.includes("--target")) { linked = true; return { code: 1, stdout: "", stderr: "linker not found" }; }
    throw new Error("Unexpected process");
  };
  await assert.rejects(resolveLanguageRuntime({ language: "rust", executable: cargo, version: "1.90", target: "x86_64-unknown-linux-gnu", layout: { runtime: root }, env: {}, run }), /cannot link/);
  assert.equal(linked, true);
});

test("concurrent Rust targets share installation but each checks its own linker and gets its own environment", async () => {
  const bytes = Buffer.from("rust fixture"), hash = createHash("sha256").update(bytes).digest("hex");
  const checked = [], layout = { runtime: join(root, "concurrent-targets") };
  let downloads = 0;
  const run = async (exe, args) => {
    if (exe === "tar" && args[0] === "-tf") return { code: 0, stdout: "bin/cargo\n", stderr: "" };
    if (exe === "tar") { mkdirSync(join(args.at(-1), "bin")); writeFileSync(join(args.at(-1), "bin/cargo"), "fixture"); return { code: 0, stdout: "", stderr: "" }; }
    if (args.includes("--target")) {
      const target = args[args.indexOf("--target") + 1]; checked.push(target);
      return { code: target === "bad-target" ? 1 : 0, stdout: "", stderr: "missing linker" };
    }
    return { code: existsSync(exe) ? 0 : 1, stdout: "cargo 1.90.0", stderr: "" };
  };
  const options = { language: "rust", version: "1.90", layout, run, env: {}, allowInstall: true,
    distribution: { version: "1.90.0", platforms: { [platform]: { url: "https://example.invalid/rust.tar.gz", sha256: hash, executable: "bin/cargo" } } },
    download: async () => { downloads++; return new Response(bytes); } };
  const results = await Promise.allSettled([resolveLanguageRuntime({ ...options, target: "good-target" }), resolveLanguageRuntime({ ...options, target: "bad-target" })]);
  assert.equal(downloads, 1); assert.deepEqual(checked.sort(), ["bad-target", "good-target"]);
  assert.equal(results[0].status, "fulfilled"); assert.equal(results[0].value.env.CARGO_BUILD_TARGET, "good-target");
  assert.equal(results[1].status, "rejected"); assert.match(results[1].reason.message, /cannot link/);
});
