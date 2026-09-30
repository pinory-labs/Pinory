import assert from "node:assert/strict";
import test from "node:test";
import { readCapabilityModelDetails, resolveMediaCapabilities, validateGenerationParameters } from "./media-capabilities.ts";

const model = (api: string, id = "custom-model") => ({ api, id, input: ["text", "image"] });

test("missing generation options remain missing on every protocol", () => {
  for (const api of ["openai-images", "agnes-images", "google-generative-ai", "openai-video-async", "openai-videos", "agnes-video-async"]) {
    assert.deepEqual(validateGenerationParameters(model(api), {}), {});
  }
});

test("known model capabilities narrow a protocol without model-name heuristics", () => {
  const flash = model("agnes-video-async", "agnes-video-2.5-flash");
  assert.equal(resolveMediaCapabilities(flash).maxInputImages, 5);
  assert.equal(resolveMediaCapabilities(model("agnes-video-async", "agnes-video-2.5")).maxInputImages, 8);
  assert.throws(() => validateGenerationParameters(flash, { size: "1080P" }), /允许值：720P/);
  assert.deepEqual(validateGenerationParameters(model("agnes-video-async", "custom-flash"), { size: "1080P" }), { size: "1080P" });
  assert.deepEqual(validateGenerationParameters(flash, { size: "720p", durationSeconds: 8 }), { size: "720P", durationSeconds: 8 });
});

test("explicit unsupported options and duration values are rejected instead of coerced", () => {
  const agnes = model("agnes-video-async");
  for (const durationSeconds of [3, 13, 5.8]) assert.throws(() => validateGenerationParameters(agnes, { durationSeconds }), /请求未发送/);
  assert.throws(() => validateGenerationParameters(model("agnes-images"), { quality: "high" }), /不支持参数 quality/);
  assert.throws(() => validateGenerationParameters(model("google-generative-ai"), { quality: "high" }), /不支持参数 quality/);
  assert.throws(() => validateGenerationParameters(model("openai-videos"), { durationSeconds: 10 }), /4 \/ 8 \/ 12/);
  assert.throws(() => validateGenerationParameters(agnes, { size: "1K", aspectRatio: "16:9" }), /固定为 1024x1024/);
});

test("native video orientation maps to size only when requested and rejects conflicts", () => {
  const native = model("openai-videos");
  assert.deepEqual(validateGenerationParameters(native, { aspectRatio: "9:16", durationSeconds: 8 }), { size: "720x1280", durationSeconds: 8 });
  assert.throws(() => validateGenerationParameters(native, { size: "1280x720", aspectRatio: "9:16" }), /尺寸与比例冲突/);
});

test("internal declarations cannot widen documented model limits or protocol fields", () => {
  const flash = { ...model("agnes-video-async", "agnes-video-2.5-flash"), capabilities: {
    maxInputImages: 20, parameters: { size: { values: ["720P", "1080P"] }, quality: {} }
  } };
  assert.equal(resolveMediaCapabilities(flash).maxInputImages, 5);
  assert.throws(() => validateGenerationParameters(flash, { size: "1080P" }), /允许值：720P/);
  assert.throws(() => validateGenerationParameters(flash, { quality: "high" }), /不支持参数 quality/);
});

test("metadata validation rejects malformed ranges and preserves disabled parameters", () => {
  assert.throws(() => readCapabilityModelDetails({ capabilities: { parameters: { durationSeconds: { minimum: 12, maximum: 4 } } } }), /范围倒置/);
  assert.throws(() => readCapabilityModelDetails({ capabilities: { maxInputImages: -1 } }), /正整数/);
  assert.throws(() => readCapabilityModelDetails({ transport: { referenceImageFormat: "base64" } }), /referenceImageFormat/);
  const details = readCapabilityModelDetails({ capabilities: { parameters: { size: false } } });
  assert.throws(() => validateGenerationParameters({ ...model("google-generative-ai"), ...details }, { size: "2K" }), /不支持参数 size/);
});
