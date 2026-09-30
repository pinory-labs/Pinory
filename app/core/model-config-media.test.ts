import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

test("media configuration round-trips protocols, sizes, encodings and restricted operations", () => {
  const groups = readModelsConfig().capabilityModels;
  const base = { provider: "fixture", name: "fixture", baseUrl: "https://example.test/v1", apiKey: "fixture-key", authHeader: true,
    imageResponseMode: "auto", videoCreateEndpointMode: "auto", speechFormatMode: "auto", transcriptionFormatMode: "auto",
    input: ["text", "image"], output: ["image"], timeoutMs: null, dimensions: null,
    maxInputImages: null, maxInputBytes: null, maxInputImageSide: null, maxInputImagePixels: null };
  groups.imageGeneration.models = [{ ...base, id: "image", api: "agnes-images", defaultImageSize: " 2K ", referenceImageFormat: "data-url", mediaOperations: ["reference"] }];
  groups.videoGeneration.models = [{ ...base, id: "video", api: "agnes-video-async", defaultVideoSize: "720P", maxInputImages: 5, referenceImageFormat: "url", mediaOperations: ["text", "keyframe"] }];
  saveCapabilityModelsConfig({ capabilityModels: groups });
  const stored = JSON.parse(readFileSync(modelsFile, "utf8")).piagentui.capabilityModels;
  assert.equal(stored.imageGeneration.models[0].defaultImageSize, "2K");
  assert.deepEqual(stored.imageGeneration.models[0].mediaOperations, ["reference"]);
  assert.equal(stored.videoGeneration.models[0].defaultVideoSize, "720P");
  const reloaded = readModelsConfig().capabilityModels;
  assert.equal(reloaded.imageGeneration.models[0].referenceImageFormat, "data-url");
  assert.equal(reloaded.videoGeneration.models[0].api, "agnes-video-async");
  assert.equal(reloaded.videoGeneration.models[0].maxInputImages, 5);
  assert.equal(reloaded.videoGeneration.models[0].referenceImageFormat, "url");
  assert.deepEqual(reloaded.videoGeneration.models[0].mediaOperations, ["text", "keyframe"]);
  reloaded.videoGeneration.models[0].referenceImageFormat = "auto";
  reloaded.videoGeneration.models[0].mediaOperations = [];
  saveCapabilityModelsConfig({ capabilityModels: reloaded });
  const defaults = readModelsConfig().capabilityModels.videoGeneration.models[0];
  assert.equal(defaults.referenceImageFormat, "auto");
  assert.deepEqual(defaults.mediaOperations, []);
});
