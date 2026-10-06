import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const testHome = mkdtempSync(join(tmpdir(), "piagentui-media-config-"));
process.env.PIAGENTUI_HOME = testHome;
const { readModelsConfig, saveCapabilityModelsConfig } = await import("./model-config.ts");
const modelsFile = join(testHome, ".pi", "models.json");

after(() => {
  assert.equal(dirname(testHome), resolve(tmpdir()));
  assert.ok(basename(testHome).startsWith("piagentui-media-config-"));
  rmSync(testHome, { recursive: true, force: true });
});

test("legacy preferences migrate without backup files; connection and compatibility data survive", () => {
  mkdirSync(dirname(modelsFile), { recursive: true });
  const old = JSON.stringify({
    providers: { fixture: { apiKey: "fixture-key", headers: { "x-vendor": "keep" }, vendorField: 42, models: [] } },
    unrelated: { keep: true },
    piagentui: { otherSetting: 7, capabilityModels: { videoGeneration: { defaultModel: "fixture/video", groupSetting: true, models: [{
      id: "video", provider: "fixture", api: "agnes-video-async", timeoutMs: 20_000,
      defaultVideoSize: "720P", defaultImageSize: "2K", maxInputImages: 5,
      mediaOperations: ["text", "keyframe"], referenceImageFormat: "url", vendorField: 9
    }] } } }
  }, null, 2);
  writeFileSync(modelsFile, old);
  const first = readModelsConfig();
  const model = first.capabilityModels.videoGeneration.models[0]!;
  assert.equal(model.timeoutMs, 20_000);
  assert.deepEqual(model.capabilities, { operations: ["text", "keyframe"], maxInputImages: 5 });
  assert.equal(model.transport?.referenceImageFormat, "url");
  const stored = JSON.parse(readFileSync(modelsFile, "utf8"));
  assert.equal(stored.piagentui, undefined);
  assert.equal(stored.pinory.hostConfigVersion, 1);
  assert.equal(stored.pinory.capabilityConfigVersion, 2);
  assert.equal(stored.pinory.capabilityModels.videoGeneration.models[0].defaultVideoSize, undefined);
  assert.equal(stored.pinory.capabilityModels.videoGeneration.models[0].defaultImageSize, undefined);
  assert.equal(stored.pinory.capabilityModels.videoGeneration.models[0].vendorField, 9);
  const migrated = readFileSync(modelsFile, "utf8");
  readModelsConfig();
  assert.equal(readFileSync(modelsFile, "utf8"), migrated);
  const backups = readdirSync(dirname(modelsFile)).filter(name => name.includes("before-capability-v2"));
  assert.equal(backups.length, 0);
  saveCapabilityModelsConfig({ capabilityModels: first.capabilityModels });
  const saved = JSON.parse(readFileSync(modelsFile, "utf8"));
  assert.deepEqual(saved.providers, JSON.parse(old).providers);
  assert.deepEqual(saved.unrelated, { keep: true });
  assert.equal(saved.pinory.otherSetting, 7);
  assert.equal(saved.pinory.capabilityModels.videoGeneration.groupSetting, true);
  assert.equal(saved.pinory.capabilityModels.videoGeneration.models[0].vendorField, 9);
});

test("internal capabilities round-trip and clearing connection overrides restores provider inheritance", () => {
  const groups = readModelsConfig().capabilityModels;
  const base = { provider: "fixture", name: "fixture", baseUrl: "https://example.test/v1", apiKey: "override", authHeader: true,
    input: ["text", "image"], output: ["image"], timeoutMs: null, dimensions: null };
  groups.imageGeneration.models = [{ ...base, id: "image", api: "agnes-images", transport: { referenceImageFormat: "data-url" },
    capabilities: { operations: ["reference"], parameters: { size: { values: ["1K", "2K"] } } }, limits: { maxInputBytes: 5_000_000 },
    defaults: { size: "2K", aspectRatio: "16:9" } }];
  groups.textToSpeech.models = [{ ...base, id: "speech", api: "openai-audio-speech", input: ["text"], output: ["audio"], defaults: { voice: "custom-voice" } }];
  saveCapabilityModelsConfig({ capabilityModels: groups });
  const reloaded = readModelsConfig().capabilityModels;
  assert.deepEqual(reloaded.imageGeneration.models[0]!.capabilities, groups.imageGeneration.models[0]!.capabilities);
  assert.equal(reloaded.imageGeneration.models[0]!.limits?.maxInputBytes, 5_000_000);
  assert.deepEqual(reloaded.imageGeneration.models[0]!.defaults, { size: "2K", aspectRatio: "16:9" });
  assert.equal(reloaded.textToSpeech.models[0]!.defaults?.voice, "custom-voice");
  reloaded.imageGeneration.models[0]!.baseUrl = "";
  reloaded.imageGeneration.models[0]!.apiKey = "";
  reloaded.textToSpeech.models[0]!.defaults = undefined;
  saveCapabilityModelsConfig({ capabilityModels: reloaded });
  const model = JSON.parse(readFileSync(modelsFile, "utf8")).pinory.capabilityModels.imageGeneration.models[0];
  assert.equal(model.baseUrl, undefined);
  assert.equal(model.apiKey, undefined);
  assert.equal(readModelsConfig().capabilityModels.textToSpeech.models[0]!.defaults, undefined);
  assert.deepEqual(readModelsConfig().capabilityModels.imageGeneration.models[0]!.defaults, { size: "2K", aspectRatio: "16:9" });
});
