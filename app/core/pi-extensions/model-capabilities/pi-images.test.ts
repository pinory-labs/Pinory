import assert from "node:assert/strict";
import test from "node:test";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { registerPiImageModel, requestPiImage } from "./pi-images.ts";
import type { ResolvedCapabilityModel } from "./index.ts";

const resolved: ResolvedCapabilityModel = { key: "fixture/image", baseUrl: "https://fixture.invalid/v1", apiKey: "fixture-key", timeoutMs: 5000,
  model: { id: "image", name: "Image", provider: "fixture", api: "openai-images", baseUrl: "", apiKey: "", authHeader: false,
    input: ["text", "image"], output: ["image"], dimensions: null, timeoutMs: null } };

test("native image catalog stays inert and direct ungoverned generation is refused", async () => {
  const registry = new ModelRegistry(await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false }));
  let calls = 0, auth = 0;
  const model = registerPiImageModel(registry, { key: resolved.key, id: "image", name: "Image", baseUrl: resolved.baseUrl, reference: true },
    () => { auth++; return resolved; }, async () => { calls++; return { bytes: Buffer.from("image"), mimeType: "image/png", extension: "png" }; });
  assert.equal(auth, 0); assert.equal(calls, 0);
  assert.ok(registry.getModelsOfType("image").some(item => item.provider === model.provider));
  const result = await registry.generateImages(model, { input: [{ type: "text", text: "unauthorized" }] });
  assert.equal(result.stopReason, "error"); assert.match(result.errorMessage ?? "", /governed image_generate/);
  assert.equal(calls, 0);
});

test("native image dispatch preserves URL references, multiple assets, usage and original errors", async () => {
  const registry = new ModelRegistry(await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false }));
  const url = "https://fixture.invalid/ref.png";
  const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110, pricing: "unknown" as const };
  const asset = await requestPiImage(registry, resolved, { prompt: "draw", inputImages: [url] }, async (model, options) => {
    assert.equal(model.apiKey, "fixture-key"); assert.deepEqual(options.inputImages, [url]);
    return { bytes: Buffer.from("one"), mimeType: "image/png", extension: "png", usage,
      sourceUrl: "https://fixture.invalid/one.png", additionalAssets: [{ bytes: Buffer.from("two"), mimeType: "image/webp", extension: "webp" }] };
  });
  assert.equal(asset.bytes.toString(), "one"); assert.deepEqual(asset.usage, usage);
  assert.equal(asset.additionalAssets?.[0]?.bytes.toString(), "two");
  assert.equal(asset.additionalAssets?.[0]?.usage, undefined);
  assert.equal(asset.sourceUrl, "https://fixture.invalid/one.png");
  const original = Object.assign(new Error("unknown upstream state"), { sentUpstream: true });
  await assert.rejects(requestPiImage(registry, resolved, { prompt: "fail", inputImages: [] }, async () => { throw original; }), error => error === original);
});
