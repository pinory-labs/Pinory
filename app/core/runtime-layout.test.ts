import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { migrateRuntimeLayout } from "./runtime-layout.ts";

function fixture(run: (layout: Parameters<typeof migrateRuntimeLayout>[0]) => void): void {
  const appHomeDir = mkdtempSync(join(tmpdir(), "pinory-layout-"));
  try {
    run({ appHomeDir, runtimeHomeDir: join(appHomeDir, "runtime-home"),
      hostStateDir: join(appHomeDir, ".pi", "pinory"), cacheDir: join(appHomeDir, ".pi", "cache") });
  } finally { rmSync(appHomeDir, { recursive: true, force: true }); }
}

function file(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

test("existing schemas and tool downloads migrate without touching Pi assets or child HOME", () => fixture(layout => {
  const { appHomeDir: root, runtimeHomeDir: home, hostStateDir: state, cacheDir: cache } = layout;
  file(join(root, ".pinory", "mcp-tools", "schema.json"), "cached tools");
  file(join(root, ".pinory", "mcp-plans", "plan.json"), "runtime plan");
  file(join(root, ".pinory", "mcp-workers-123.json"), "worker identity");
  file(join(root, ".pi", "model-catalog-cache.json"), "model catalog");
  file(join(home, ".cache", "pi-coding-agent", "tool.exe"), "tool binary");
  file(join(home, "tool-cache", "npm-cache", "package"), "npm package");
  file(join(home, "tool-cache", "pnpm-store", "package"), "pnpm package");
  file(join(home, "tool-cache", "npm-global", "bin", "installed.exe"), "installed tool");
  const assets = [join(root, ".pi", "settings.json"), join(root, ".pi", "sessions", "session.jsonl"),
    join(root, ".pi", "runtime", "media-tasks.json"), join(home, ".mitmproxy", "certificate"),
    join(home, "AppData", "Roaming", "tool.config"), join(root, "projects.json")];
  for (const path of assets) file(path, "persistent asset");
  migrateRuntimeLayout(layout);
  for (const [path, expected] of [
    [join(cache, "mcp-tools", "schema.json"), "cached tools"],
    [join(cache, "model-catalog-cache.json"), "model catalog"],
    [join(cache, "xdg", "pi-coding-agent", "tool.exe"), "tool binary"],
    [join(cache, "npm-cache", "package"), "npm package"],
    [join(cache, "pnpm-store", "package"), "pnpm package"],
    [join(state, "mcp-plans", "plan.json"), "runtime plan"],
    [join(state, "mcp-workers-123.json"), "worker identity"],
    [join(home, "npm-global", "bin", "installed.exe"), "installed tool"]
  ]) assert.equal(readFileSync(path, "utf8"), expected);
  for (const path of assets) assert.equal(readFileSync(path, "utf8"), "persistent asset");
  for (const path of [join(root, ".pinory"), join(root, ".pi", "model-catalog-cache.json"), join(home, "tool-cache"), join(home, ".cache")]) assert.equal(existsSync(path), false);
  assert.deepEqual(migrateRuntimeLayout(layout), { moved: [], conflicts: [], duplicates: [] });
}));

test("different existing data wins and old conflicts remain recoverable inside the new state directory", () => fixture(layout => {
  const oldFile = join(layout.appHomeDir, ".pinory", "mcp-tools", "schema.json");
  const currentFile = join(layout.cacheDir, "mcp-tools", "schema.json");
  file(oldFile, "old schema");
  file(currentFile, "new schema");
  const result = migrateRuntimeLayout(layout);
  assert.equal(readFileSync(currentFile, "utf8"), "new schema");
  assert.equal(readFileSync(result.conflicts[0], "utf8"), "old schema");
  assert.equal(existsSync(oldFile), false);
  assert.equal(existsSync(join(layout.appHomeDir, ".pinory")), false);
  assert.deepEqual(migrateRuntimeLayout(layout), { moved: [], conflicts: [], duplicates: [] });
}));

test("identical cache files are deduplicated by content, not just their name or length", () => fixture(layout => {
  const oldFile = join(layout.runtimeHomeDir, "tool-cache", "npm-cache", "same");
  const target = join(layout.cacheDir, "npm-cache", "same");
  file(oldFile, "identical");
  file(target, "identical");
  const result = migrateRuntimeLayout(layout);
  assert.deepEqual(result.duplicates, [oldFile]);
  assert.equal(readFileSync(target, "utf8"), "identical");
  assert.equal(existsSync(oldFile), false);
  assert.equal(existsSync(join(layout.hostStateDir, "migration-conflicts")), false);
}));

test("both legacy brands and earlier nested caches are consolidated with conflicts preserved", () => fixture(layout => {
  file(join(layout.hostStateDir, "mcp-tools", "nested.json"), "nested cache");
  file(join(layout.appHomeDir, ".pinory", "mcp-tools", "same.json"), "pinory");
  file(join(layout.appHomeDir, ".piagentui", "mcp-tools", "same.json"), "legacy");
  file(join(layout.appHomeDir, ".piagentui", "mcp-plans", "plan.json"), "legacy plan");
  const result = migrateRuntimeLayout(layout);
  assert.equal(readFileSync(join(layout.cacheDir, "mcp-tools", "same.json"), "utf8"), "pinory");
  assert.equal(readFileSync(join(layout.cacheDir, "mcp-tools", "nested.json"), "utf8"), "nested cache");
  assert.equal(readFileSync(result.conflicts[0], "utf8"), "legacy");
  assert.equal(readFileSync(join(layout.hostStateDir, "mcp-plans", "plan.json"), "utf8"), "legacy plan");
  assert.equal(existsSync(join(layout.appHomeDir, ".piagentui")), false);
}));

test("overlapping custom paths fail before moving their source", () => fixture(layout => {
  const source = join(layout.runtimeHomeDir, ".cache");
  file(join(source, "asset"), "keep");
  assert.throws(() => migrateRuntimeLayout({ ...layout, cacheDir: source }), /paths overlap/);
  assert.equal(readFileSync(join(source, "asset"), "utf8"), "keep");
}));

test("migration rejects a destination junction instead of writing through it", () => fixture(layout => {
  const outside = join(layout.appHomeDir, "outside");
  mkdirSync(outside);
  mkdirSync(dirname(layout.cacheDir), { recursive: true });
  symlinkSync(outside, layout.cacheDir, process.platform === "win32" ? "junction" : "dir");
  file(join(layout.appHomeDir, ".pinory", "mcp-tools", "schema.json"), "keep");
  assert.throws(() => migrateRuntimeLayout(layout), /symbolic links/);
  assert.equal(existsSync(join(outside, "mcp-tools")), false);
  assert.equal(readFileSync(join(layout.appHomeDir, ".pinory", "mcp-tools", "schema.json"), "utf8"), "keep");
}));

test("custom cache and runtime HOME paths migrate into the explicitly configured locations", () => fixture(layout => {
  const home = join(layout.appHomeDir, "custom-home");
  const cache = join(layout.appHomeDir, "custom-cache");
  file(join(home, "tool-cache", "pip-cache", "package"), "wheel");
  file(join(home, ".cache", "model"), "weights");
  file(join(layout.appHomeDir, ".pinory", "mcp-tools", "schema.json"), "tools");
  migrateRuntimeLayout({ ...layout, runtimeHomeDir: home, cacheDir: cache });
  assert.equal(readFileSync(join(cache, "pip-cache", "package"), "utf8"), "wheel");
  assert.equal(readFileSync(join(cache, "xdg", "model"), "utf8"), "weights");
  assert.equal(readFileSync(join(cache, "mcp-tools", "schema.json"), "utf8"), "tools");
  assert.equal(existsSync(layout.cacheDir), false);
}));

test("explicitly retaining the previous tool cache root does not remove that active root", () => fixture(layout => {
  const cache = join(layout.runtimeHomeDir, "tool-cache");
  file(join(cache, "npm-cache", "package"), "cache");
  file(join(layout.appHomeDir, ".pinory", "mcp-tools", "schema.json"), "tools");
  migrateRuntimeLayout({ ...layout, cacheDir: cache });
  assert.equal(readFileSync(join(cache, "npm-cache", "package"), "utf8"), "cache");
  assert.equal(readFileSync(join(cache, "mcp-tools", "schema.json"), "utf8"), "tools");
  assert.deepEqual(migrateRuntimeLayout({ ...layout, cacheDir: cache }), { moved: [], conflicts: [], duplicates: [] });
}));
