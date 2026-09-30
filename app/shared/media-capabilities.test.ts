import assert from "node:assert/strict";
import test from "node:test";
import { readCapabilityModelDetails, resolveMediaCapabilities, validateGenerationParameters } from "./media-capabilities.ts";

const model = (api: string, id = "custom-model") => ({ api, id, input: ["text", "image"] });

test("missing generation options remain missing on every protocol", () => {
  for (const api of ["openai-images", "agnes-images", "google-generative-ai", "openai-video-async", "openai-videos", "agnes-video-async"]) {
    assert.deepEqual(validateGenerationParameters(model(api), {}), {});
    assert.deepEqual(validateGenerationParameters(model(api), { size: " ", aspectRatio: "", durationSeconds: undefined }), {});
  }
});

test("known model capabilities narrow a protocol without model-name heuristics", () => {
  const flash = model("agnes-video-async", "agnes-video-2.5-flash");
  assert.equal(resolveMediaCapabilities(flash).maxInputImages, 5);
  assert.equal(resolveMediaCapabilities(model("agnes-video-async", "agnes-video-2.5")).maxInputImages, 8);
  assert.deepEqual(validateGenerationParameters(flash, { size: "1080P" }), { size: "720P" });
  assert.deepEqual(validateGenerationParameters(model("agnes-video-async", "custom-flash"), { size: "1080P" }), { size: "1080P" });
  assert.deepEqual(validateGenerationParameters(flash, { size: "720p", durationSeconds: 8 }), { size: "720P", durationSeconds: 8 });
});

test("explicit durations clamp to ranges or snap to nearest supported values using shared declarations", () => {
  const agnes = model("agnes-video-async");
  for (const [requested, actual] of [[3, 4], [13, 12], [5.8, 5], [0, 4]]) {
    assert.deepEqual(validateGenerationParameters(agnes, { durationSeconds: requested }), { durationSeconds: actual });
  }
  assert.deepEqual(validateGenerationParameters(model("openai-videos"), { durationSeconds: 10 }), { durationSeconds: 8 });
  const custom = { ...model("openai-video-async", "future-model"), capabilities: {
    parameters: { durationSeconds: { values: [3, 7, 11], minimum: 4, maximum: 10 } }
  } };
  assert.deepEqual(validateGenerationParameters(custom, { durationSeconds: 20 }), { durationSeconds: 7 });
  for (const value of [NaN, Infinity, "8", null]) {
    assert.throws(() => validateGenerationParameters(agnes, { durationSeconds: value as number }), /有限数值/);
  }
});

test("explicit resolution and ratio adapt across protocols; unsupported enums use upstream defaults", () => {
  const notes: string[] = [];
  assert.deepEqual(validateGenerationParameters(model("google-generative-ai"), { size: "3K", aspectRatio: "5:3", quality: "high" }, notes), {
    size: "2K", aspectRatio: "16:9"
  });
  assert.ok(notes.some(note => note.includes("size=3K 已适配为 2K")));
  assert.ok(notes.some(note => note.includes("quality=high") && note.includes("已省略")));
  assert.deepEqual(validateGenerationParameters(model("openai-images", "gpt-image-1"), { size: "1920x1080", format: "GIF", quality: "HD" }), { size: "1536x1024" });
  assert.deepEqual(validateGenerationParameters(model("agnes-video-async"), { size: "1K", aspectRatio: "16:9" }), { size: "1080P", aspectRatio: "16:9" });
  assert.deepEqual(validateGenerationParameters(model("agnes-video-async"), { size: "1280x720" }), { size: "720P" });
  assert.deepEqual(validateGenerationParameters(model("agnes-images"), { quality: "high", size: "nonsense" }), {});
  // Unknown IDs keep the generic protocol fields, without guessed model restrictions.
  assert.deepEqual(validateGenerationParameters(model("openai-images", "future-model"), { size: "custom", quality: "custom" }), { size: "custom", quality: "custom" });
});

test("native video orientation maps to size only when requested and adapts conflicting orientation", () => {
  const native = model("openai-videos");
  assert.deepEqual(validateGenerationParameters(native, { aspectRatio: "9:16", durationSeconds: 8 }), { size: "720x1280", durationSeconds: 8 });
  assert.deepEqual(validateGenerationParameters(native, { size: "1280x720", aspectRatio: "9:16" }), { size: "720x1280" });
  assert.deepEqual(validateGenerationParameters(native, { size: "1792x1024", aspectRatio: "9:16" }), { size: "1024x1792" });
});

test("internal declarations cannot widen documented model limits or protocol fields", () => {
  const flash = { ...model("agnes-video-async", "agnes-video-2.5-flash"), capabilities: {
    maxInputImages: 20, parameters: { size: { values: ["720P", "1080P"] }, quality: {} }
  } };
  assert.equal(resolveMediaCapabilities(flash).maxInputImages, 5);
  assert.deepEqual(validateGenerationParameters(flash, { size: "1080P", quality: "high" }), { size: "720P" });
  const empty = { ...model("openai-videos"), capabilities: { parameters: { durationSeconds: { values: [5] } } } };
  assert.equal(resolveMediaCapabilities(empty).parameters.durationSeconds, false);
  assert.deepEqual(validateGenerationParameters(empty, { durationSeconds: 5 }), {});
  const disjoint = { ...model("agnes-video-async"), capabilities: { parameters: { durationSeconds: { minimum: 20, maximum: 30 } } } };
  assert.equal(resolveMediaCapabilities(disjoint).parameters.durationSeconds, false);
  assert.deepEqual(validateGenerationParameters(disjoint, { durationSeconds: 25 }), {});
});

test("custom model combination constraints use the common adapter and cannot widen protocol constraints", () => {
  const custom = { ...model("google-generative-ai", "any-new-model"), capabilities: { parameters: {
    size: { values: ["1K", "2K"], aspectRatios: { "1K": ["1:1"] } }, aspectRatio: { values: ["1:1", "16:9"] }
  } } };
  assert.deepEqual(validateGenerationParameters(custom, { size: "1K", aspectRatio: "16:9" }), { size: "2K", aspectRatio: "16:9" });
  const agnes = { ...model("agnes-video-async"), capabilities: { parameters: { size: { aspectRatios: { "1K": ["1:1", "16:9"] } } } } };
  assert.deepEqual(validateGenerationParameters(agnes, { size: "1K", aspectRatio: "16:9" }), { size: "1080P", aspectRatio: "16:9" });
});

test("conflicting combination constraints never introduce an unsupported aspect ratio", () => {
  const constrained = { ...model("google-generative-ai", "custom-model"), capabilities: { parameters: {
    size: { values: ["1K"], aspectRatios: { "1K": ["1:1"] } }, aspectRatio: { values: ["16:9"] }
  } } };
  const notes: string[] = [];
  const actual = validateGenerationParameters(constrained, { size: "1K", aspectRatio: "16:9" }, notes);
  assert.deepEqual(actual, { size: "1K" });
  assert.ok(notes.some(note => note.includes("aspectRatio=16:9") && note.includes("已省略")));
  assert.deepEqual(validateGenerationParameters(constrained, actual), actual);
});

test("metadata validation rejects malformed ranges and omits disabled parameters", () => {
  assert.throws(() => readCapabilityModelDetails({ capabilities: { parameters: { durationSeconds: { minimum: 12, maximum: 4 } } } }), /范围倒置/);
  assert.throws(() => readCapabilityModelDetails({ capabilities: { maxInputImages: -1 } }), /正整数/);
  assert.throws(() => readCapabilityModelDetails({ transport: { referenceImageFormat: "base64" } }), /referenceImageFormat/);
  const details = readCapabilityModelDetails({ capabilities: { parameters: { size: false } } });
  assert.deepEqual(validateGenerationParameters({ ...model("google-generative-ai"), ...details }, { size: "2K" }), {});
  assert.throws(() => readCapabilityModelDetails({ capabilities: { parameters: { size: { numericValues: { custom: 0 } } } } }), /数值映射/);
  assert.throws(() => readCapabilityModelDetails({ capabilities: { parameters: { size: { aspectRatios: { "1K": ["1:0"] } } } } }), /比例约束/);
  assert.throws(() => validateGenerationParameters(model("openai-images"), { size: 10 as unknown as string }), /必须是字符串/);
});

test("catalog frame declarations, aliases and duration caps reject malformed values", () => {
  for (const capabilities of [
    { frameImages: ["unknown"] }, { frameImages: "first_frame" },
    { resolutionAliases: { "4k": 2160 } }, { resolutionAliases: [] },
    { durationMaxBySize: { "4k": -1 } }, { durationMaxBySize: { "4k": 2.5 } }
  ]) assert.throws(() => readCapabilityModelDetails({ catalog: capabilities }));
  assert.doesNotThrow(() => readCapabilityModelDetails({ catalog: { frameImages: ["first_frame"], resolutionAliases: { "4k": "2160p" }, durationMaxBySize: { "2160p": 10 } } }));
});
