import { identityFixture } from "./fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PinoryHostApi } from "../../../resources/extension-runtime/pinory-host.ts";
import type { ExtensionServerApiRequest } from "../../../resources/extension-runtime/pinory-host.ts";
import { configDefaults, readExtensionConfigState } from "../../../app/core/extension-settings.ts";
import { readPluginManifest, writePluginConfigPatch } from "../../../app/core/plugin-manifest.ts";
import { settings, settingsSchema } from "../../../resources/extensions/pinory-memory/review.ts";
import { handleMemory } from "../../../resources/extensions/pinory-memory/service.ts";
import { revision } from "../../../resources/extensions/pinory-memory/store.ts";

const pluginPath = resolve("resources/extensions/pinory-memory");
const manifest = readPluginManifest(pluginPath);

async function fixture(t: any) {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-config-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = join(base, "project"), agentDir = join(base, "agent");
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await mkdir(agentDir);
  const host = { ...identityFixture, cwd, agentDir, data: { project: join(base, "data"), global: join(base, "global") }, extensions: {
    readConfigState: (projectDir: string, id: string) => readExtensionConfigState(projectDir, agentDir, "plugins", id, manifest.configSchema)
  } } as unknown as PinoryHostApi;
  return { host, cwd, agentDir };
}

test("memory native form defaults agree with runtime and project values inherit global settings", async t => {
  const { host, cwd, agentDir } = await fixture(t);
  assert.deepEqual(settingsSchema.parse({}), configDefaults(manifest.configSchema));
  assert.deepEqual(await settings(host), {
    autoLearn: true, everyRounds: 10, dream: false, intervalMinutes: 1440, idleMinutes: 5, mode: "snapshot", provider: "", modelId: ""
  });
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { config: {
    autoLearn: false, everyRounds: 15, dream: true, intervalMinutes: 360,
    review: { model: { primary: "service:two/family/model:v1" } }
  } } } } }));
  await writeFile(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { config: { idleMinutes: 8 } } } } }));
  assert.deepEqual(await settings(host), {
    autoLearn: false, everyRounds: 15, dream: true, intervalMinutes: 360, idleMinutes: 8, mode: "snapshot", provider: "service:two", modelId: "family/model:v1"
  });
});

test("host config writer persists memory settings used at runtime without a private settings API", async t => {
  const { host, cwd } = await fixture(t);
  const original = { model: "keep-current-model", plugins: { entries: { other: { enabled: true, config: { keep: "unchanged" } } } } };
  await writeFile(join(cwd, ".pi/settings.json"), JSON.stringify(original));
  const config = { ...configDefaults(manifest.configSchema), autoLearn: false, dream: true, mode: "excerpt", review: { model: { primary: "service/family/model:v1" } } };
  writePluginConfigPatch(cwd, { path: pluginPath, targetScope: "project", config });
  const saved = JSON.parse(await readFile(join(cwd, ".pi/settings.json"), "utf8"));
  assert.equal(saved.model, original.model);
  assert.deepEqual(saved.plugins.entries.other, original.plugins.entries.other);
  const effective = await settings(host);
  assert.equal(effective.autoLearn, false); assert.equal(effective.dream, true);
  assert.deepEqual([effective.mode, effective.provider, effective.modelId], ["excerpt", "service", "family/model:v1"]);
  await assert.rejects(handleMemory({ context: { pinory: host }, body: { action: "settings", settings: config } } as unknown as ExtensionServerApiRequest), /Unknown memory operation/);
});

test("invalid native values fail explicitly and stale private settings cannot override the host", async t => {
  const { host, cwd } = await fixture(t);
  await mkdir(host.data.project!, { recursive: true });
  await writeFile(join(host.data.project!, "settings.json"), JSON.stringify({ dream: true, provider: "obsolete", modelId: "obsolete" }));
  assert.equal((await settings(host)).dream, false);
  assert.equal((await settings(host)).provider, "");
  for (const config of [{ everyRounds: 1 }, { intervalMinutes: 14 }, { idleMinutes: 121 }, { review: { model: { primary: "missing-provider" } } }]) {
    await writeFile(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { config } } } }));
    await assert.rejects(settings(host), /Too small|Too big|请从已配置的模型中选择/);
  }
  host.extensions.readConfigState = () => { throw Error("Extension configuration unavailable"); };
  await assert.rejects(settings(host), /Extension configuration unavailable/);
});

test("memory content commits directly to its selected file without saving or reloading settings", async t => {
  const { host, cwd } = await fixture(t);
  const nativeFile = join(cwd, ".pi/settings.json"), native = JSON.stringify({ plugins: { entries: { "pinory-memory": { config: { dream: true } } } } });
  await writeFile(nativeFile, native);
  const call = (body: Record<string, unknown>) => handleMemory({ context: { pinory: host }, body } as unknown as ExtensionServerApiRequest);
  const first = await call({ action: "save", scope: "project", content: "Project deploys containers", revision: revision("") }) as any;
  await call({ action: "save", scope: "global", content: "Shared server environment", revision: revision("") });
  assert.equal(await readFile(join(host.data.project!, "MEMORY.md"), "utf8"), "Project deploys containers\n");
  assert.equal(await readFile(join(host.data.global!, "MEMORY.md"), "utf8"), "Shared server environment\n");
  assert.equal(await readFile(nativeFile, "utf8"), native);
  await assert.rejects(call({ action: "save", scope: "project", content: "stale edit", revision: revision("") }), /变化/);
  await assert.rejects(call({ action: "save", scope: "user", content: "profile", revision: revision("") }), /scope/);
  const status = await call({ action: "status" }) as any;
  assert.deepEqual(Object.keys(status.facts), ["global", "project", "agent"]);
  assert.equal(status.facts.project.revision, first.revision);
});
