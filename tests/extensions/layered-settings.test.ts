import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLayeredExtensionSettings, writeLayeredExtensionSettings } from "../../resources/extension-runtime/layered-settings.ts";
import { resolveExtensionDataDirectories, requireExtensionDataDirectory } from "../../resources/extension-runtime/extension-data.ts";

test("settings inherit individual values while account groups stay whole and writes remain in the chosen layer", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-layer-settings-"));
  const data = { project: join(root, "p"), globalDefaults: join(root, "g"), systemDefaults: join(root, "s"), default: join(root, "p") };
  const save = (dir: string, value: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "settings.json"), JSON.stringify(value)); };
  try {
    save(data.systemDefaults, { limits: { n: 10, flag: true }, list: [1, 2], account: { id: "system", secret: "s" }, title: "Default" });
    save(data.globalDefaults, { limits: { n: 0 }, account: { id: "global" }, title: "" });
    save(data.project, { limits: { flag: false }, list: [], optional: null });
    const inherited = await readLayeredExtensionSettings(data, "settings.json", { atomicPaths: ["account"] });
    assert.deepEqual(inherited.value, { limits: { n: 0, flag: false }, list: [], account: { id: "global" }, title: "", optional: null });
    assert.equal(inherited.sources["limits.n"], "global"); assert.equal(inherited.sources["limits.flag"], "project");
    assert.equal(inherited.sources.account, "global");
    const before = readFileSync(join(data.globalDefaults, "settings.json"), "utf8");
    await writeLayeredExtensionSettings(data, "settings.json", { title: "Project" });
    assert.equal(readFileSync(join(data.globalDefaults, "settings.json"), "utf8"), before);
    assert.equal((await readLayeredExtensionSettings(data, "settings.json")).sources["limits.flag"], "system");
    await assert.rejects(writeLayeredExtensionSettings(data, "settings.json", {}, "global"), /unavailable/);
    assert.deepEqual((await readLayeredExtensionSettings(data, "settings.json", { scope: "project" })).value, { title: "Project" });
    await assert.rejects(readLayeredExtensionSettings(data, "../secret"), /Invalid/);
    save(data.project, JSON.parse('{"account":{"__proto__":{}}}'));
    await assert.rejects(readLayeredExtensionSettings(data, "settings.json", { atomicPaths: ["account"] }), /Unsafe/);
    writeFileSync(join(data.project, "settings.json"), "broken");
    await assert.rejects(readLayeredExtensionSettings(data, "settings.json"), SyntaxError);
    const allocated = resolveExtensionDataDirectories({ id: "fixture", kind: "app", projectDir: root, agentDir: join(root, "home/.pi"), resourcesDir: join(root, "resources"), installationScope: "project" });
    assert.ok(allocated.globalDefaults); assert.ok(allocated.systemDefaults);
    assert.throws(() => requireExtensionDataDirectory(allocated, "global"), /unavailable/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
