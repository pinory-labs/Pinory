import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import test from "node:test";
import { requestImage, requestVideo, requestSpeech, requestTranscription, mediaToolGenerationParameters, type ResolvedCapabilityModel } from "./index.ts";
import { falVideos, falImages, speechParameterRules, adaptMediaInputParameters } from "../../../shared/provider-capabilities.ts";
import { fetchProviderModelCatalog } from "../../provider-model-catalog.ts";
import { validateGenerationParameters, resolveMediaCapabilities } from "../../../shared/media-capabilities.ts";
import { readCapabilityRequestDefaults, mergeCapabilityRequestDefaults } from "../../../shared/capability-request-defaults.ts";
import { MediaTaskRegistry } from "../../media-task-registry.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const reference = `data:image/png;base64,${png.toString("base64")}`;
function model(api: string, origin: string, id: string): ResolvedCapabilityModel {
  return { key: `fixture/${id}`, baseUrl: origin, apiKey: "fixture-key", timeoutMs: 3000,
    model: { id, name: id, api, provider: "fixture", baseUrl: "", apiKey: "", authHeader: true, dimensions: null, timeoutMs: null, input: ["text", "image"], output: ["image"] } };
}
function json(response: ServerResponse, value: unknown, status = 200) { response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value)); }
async function fixture(handler: (req: IncomingMessage, res: ServerResponse, body: Buffer, origin: string) => void, run: (origin: string) => Promise<void>) {
  const errors: unknown[] = [];
  const server = createServer(async (req, res) => { try { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); handler(req, res, Buffer.concat(chunks), origin); }
    catch (error) { errors.push(error); json(res, { error: String(error) }, 500); } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  try { await run(origin); assert.deepEqual(errors, []); } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

test("Image protocol contracts: JSON xAI edits, dedicated OpenRouter references and all chat outputs", async () => {
  const seen: Record<string, unknown>[] = [];
  await fixture((req, res, bytes) => {
    const body = JSON.parse(bytes.toString()); seen.push(body);
    if (req.url === "/chat/completions") json(res, { choices: [{ message: { images: [{ image_url: { url: reference } }, { image_url: { url: reference } }] } }] });
    else json(res, { data: [{ b64_json: png.toString("base64") }, { b64_json: png.toString("base64") }] });
  }, async origin => {
    const edited = await requestImage(model("xai-images", origin, "exact-edit-model"), { prompt: "edit", inputImages: [reference, reference] });
    assert.equal(edited.additionalAssets?.length, 1);
    assert.equal(seen[0]!.model, "exact-edit-model");
    assert.deepEqual(seen[0]!.images, [{ url: reference, type: "image_url" }, { url: reference, type: "image_url" }]);
    await requestImage(model("openrouter-images", origin, "openai/gpt-image-1-mini"), { prompt: "transparent", inputImages: [reference], background: "transparent", outputCompression: 0, count: 2, quality: "high", aspectRatio: "3:2", seed: 42 });
    assert.equal(seen[1]!.background, "transparent"); assert.equal(seen[1]!.output_compression, 0); assert.equal(seen[1]!.n, 2);
    assert.equal(seen[1]!.seed, undefined); assert.deepEqual(seen[1]!.input_references, [{ type: "image_url", image_url: { url: reference } }]);
    const chat = await requestImage(model("openrouter-image-chat", origin, "google/gemini-3-pro-image"), { prompt: "draw", inputImages: [reference], aspectRatio: "16:9" });
    assert.equal(chat.additionalAssets?.length, 1);
    assert.deepEqual(seen[2]!.modalities, ["image", "text"]); assert.deepEqual(seen[2]!.image_config, { aspect_ratio: "16:9" });
  });
});

test("all 25 FAL image entries submit their own edit endpoints and whitelisted defaults", async () => {
  let active: { id: string; edit: boolean };
  await fixture((req, res, bytes, origin) => {
    if (req.method === "POST") {
      const entry = falImages[active.id]!;
      assert.equal(req.headers.authorization, "Key fixture-key");
      assert.equal(req.url, "/" + (active.edit ? entry.edit_endpoint : active.id));
      const body = JSON.parse(bytes.toString()); const allowed = active.edit ? entry.edit_supports! : entry.supports;
      for (const key of Object.keys(body)) assert.ok(allowed.includes(key) || key === "prompt", `${active.id}: unexpected ${key}`);
      assert.equal(body.prompt, "draw"); assert.equal(body.secret_extra, undefined);
      if (active.edit) assert.deepEqual(body[entry.edit_image_param ?? "image_urls"], entry.edit_image_param ? reference : [reference]);
      json(res, { request_id: "job", status_url: `${origin}/status`, response_url: `${origin}/result` });
    } else if (req.url === "/status") json(res, { status: "COMPLETED" });
    else json(res, { images: [{ url: reference }] });
  }, async origin => {
    for (const [id, entry] of Object.entries(falImages)) {
      for (const edit of entry.edit_endpoint ? [false, true] : [false]) {
        active = { id, edit };
        const asset = await requestImage(model("fal-images", origin, id), { prompt: "draw", inputImages: edit ? [reference] : [], seed: 0,
          nativeParameters: { secret_extra: "omitted" } });
        assert.deepEqual(asset.bytes, png);
      }
    }
  });
});

test("all 20 FAL video families keep duration types, audio fields, required constants and image field differences", async () => {
  let active: { id: string; image: boolean };
  await fixture((req, res, bytes, origin) => {
    if (req.method === "POST") {
      const entry = falVideos[active.id]!;
      assert.equal(req.url, "/" + (active.image ? entry.image_endpoint : entry.text_endpoint));
      const body = JSON.parse(bytes.toString());
      if (entry.durations) assert.equal(typeof body.duration, entry.duration_int ? "number" : "string");
      else assert.equal(body.duration, undefined);
      if (entry.duration_suffix) assert.ok(String(body.duration).endsWith(entry.duration_suffix));
      assert.equal(body[entry.audio_param_key ?? "generate_audio"], entry.audio ? false : undefined);
      assert.equal(body.seed, entry.seed ? 0 : undefined);
      for (const [key, value] of Object.entries(entry.static_payload ?? {})) assert.equal(body[key], value);
      if (active.image) { assert.equal(body[entry.image_param_key ?? "image_url"], reference); for (const key of entry.image_drop_keys ?? []) assert.equal(body[key], undefined); }
      json(res, { status_url: `${origin}/status`, response_url: `${origin}/result` });
    } else if (req.url === "/status") json(res, { status: "COMPLETED" });
    else if (req.url === "/asset") res.writeHead(200, { "Content-Type": "video/mp4" }).end("video");
    else json(res, { video: { url: `${origin}/asset` } });
  }, async origin => {
    for (const id of Object.keys(falVideos)) for (const image of [false, true]) {
      active = { id, image };
      await requestVideo(model("fal-videos", origin, id), { prompt: "move", inputImages: [], ...(image ? { firstFrame: reference } : {}), durationSeconds: 9, size: "720p", aspectRatio: "16:9", audio: false, seed: 0, negativePrompt: "bad", timeoutMs: 3000 });
    }
  });
});

test("Krea polls jobs with object style refs and preserves seed zero", async () => {
  await fixture((req, res, bytes) => {
    if (req.method === "POST") { assert.equal(req.url, "/generate/image/krea/krea-2/medium"); const body = JSON.parse(bytes.toString());
      assert.deepEqual(body.image_style_references, [{ url: reference, strength: 0.6 }]); assert.equal(body.seed, 0); assert.equal(body.creativity, "raw");
      json(res, { job_id: "krea-job" }); }
    else { assert.equal(req.url, "/jobs/krea-job"); json(res, { status: "completed", result: { urls: [reference] } }); }
  }, async origin => { assert.deepEqual((await requestImage(model("krea-images", origin, "krea-2-medium"), { prompt: "draw", inputImages: [reference], seed: 0, creativity: "raw" })).bytes, png); });
});

test("OpenRouter live video limits and authenticated content route differ from xAI and DeepInfra bodies", async () => {
  const creates: Record<string, unknown>[] = [];
  await fixture((req, res, bytes) => {
    if (req.url === "/videos/models") json(res, { data: [{ id: "new-video", supported_durations: [4, 8], supported_resolutions: ["720p"], supported_aspect_ratios: ["16:9"], supported_frame_images: ["first_frame", "last_frame"], seed: true, generate_audio: true }] });
    else if (req.method === "POST") { creates.push(JSON.parse(bytes.toString())); json(res, { id: "job", request_id: "job" }); }
    else if (req.url?.endsWith("/content")) { assert.equal(req.headers.authorization, "Bearer fixture-key"); res.writeHead(200, { "Content-Type": "video/mp4" }).end("video"); }
    else json(res, { status: "completed" });
  }, async origin => {
    const resolved = model("openrouter-videos", origin, "new-video");
    const catalog = await fetchProviderModelCatalog(origin, "fixture-key", "openrouter-videos");
    resolved.model.catalog = catalog!.modelCapabilities["new-video"];
    await requestVideo(resolved, { prompt: "move", inputImages: [], firstFrame: reference, lastFrame: reference, durationSeconds: 7, size: "1080p", audio: false, seed: 0, timeoutMs: 3000 });
    assert.equal(creates[0]!.duration, 8); assert.equal(creates[0]!.resolution, "720p"); assert.equal(creates[0]!.generate_audio, false); assert.equal(creates[0]!.seed, 0);
    assert.deepEqual(creates[0]!.frame_images, [{ type: "image_url", image_url: { url: reference }, frame_type: "first_frame" }, { type: "image_url", image_url: { url: reference }, frame_type: "last_frame" }]);
    await requestVideo(model("openai-videos-json", origin, "deepinfra-video"), { prompt: "move", inputImages: [], firstFrame: reference, durationSeconds: 4, negativePrompt: "bad", seed: 0, timeoutMs: 3000 });
    assert.equal(creates[1]!.seconds, "4"); assert.equal(creates[1]!.image_url, reference); assert.equal(creates[1]!.negative_prompt, "bad");
  });
});

test("xAI video keeps the explicitly selected model, limits reference duration and polls the request ID", async () => {
  await fixture((req, res, bytes) => {
    if (req.method === "POST") { assert.equal(req.url, "/videos/generations"); const body = JSON.parse(bytes.toString()); assert.equal(body.duration, 10); assert.deepEqual(body.reference_images, [reference]); assert.equal(body.model, "grok-imagine-video"); json(res, { request_id: "xai-job" }); }
    else { assert.equal(req.url, "/videos/xai-job"); json(res, { status: "done", video: { url: reference } }); }
  }, async origin => {
    await requestVideo(model("xai-videos", origin, "grok-imagine-video"), { prompt: "move", inputImages: [reference], durationSeconds: 15, timeoutMs: 3000 });
    await assert.rejects(requestVideo(model("xai-videos", origin, "grok-imagine-video-1.5"), { prompt: "move", inputImages: [reference], timeoutMs: 3000 }), /显式选择/);
  });
});

test("Speech protocols preserve speed zero-free decimals, instructions, auth and distinct binary encodings", async () => {
  const seen: { route: string; body: Record<string, unknown>; headers: IncomingMessage["headers"] }[] = [];
  await fixture((req, res, bytes) => {
    const body = JSON.parse(bytes.toString()); seen.push({ route: req.url!, body, headers: req.headers });
    if (req.url?.includes("t2a_v2")) json(res, { base_resp: { status_code: 0 }, data: { audio: Buffer.from("audio").toString("hex") } });
    else if (req.url?.includes(":generateContent")) json(res, { candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from([1, 0, 2, 0]).toString("base64") } }] } }] });
    else if (body.voice_id && req.url === "/audio/speech") json(res, { audio_data: Buffer.from("audio").toString("base64") });
    else res.writeHead(200, { "Content-Type": "audio/mpeg" }).end("audio");
  }, async origin => {
    for (const api of ["openai-audio-speech", "elevenlabs-speech", "xai-speech", "minimax-speech", "minimax-speech-legacy", "mistral-speech", "google-speech"]) {
      const rules = speechParameterRules(api); const format = rules.format!.defaultValue!;
      const result = await requestSpeech(model(api, origin, "speech-model"), { text: "read", voice: rules.voice!.defaultValue!, format, requestedFormat: format,
        ...(api === "openai-audio-speech" ? { speed: 1.25, instructions: "soft" } : api === "xai-speech" ? { speed: 9, optimizeStreamingLatency: 2, textNormalization: false } : {}) });
      if (api === "google-speech") { assert.equal(result.subarray(0, 4).toString(), "RIFF"); assert.equal(result.readUInt32LE(24), 24000); }
      else assert.equal(result.toString(), "audio");
    }
    assert.equal(seen[0]!.body.speed, 1.25); assert.equal(seen[0]!.body.instructions, "soft");
    assert.equal(seen[1]!.headers["xi-api-key"], "fixture-key"); assert.equal(seen[1]!.headers.authorization, undefined);
    assert.equal(seen[2]!.route, "/tts"); assert.equal(seen[2]!.body.speed, 1.5); assert.equal(seen[2]!.body.text_normalization, false);
    assert.equal(seen[3]!.route, "/t2a_v2"); assert.equal((seen[3]!.body.voice_setting as Record<string, unknown>).speed, 1);
    assert.equal(seen[6]!.headers["x-goog-api-key"], "fixture-key"); assert.equal(seen[6]!.headers.authorization, undefined);
  });
});

test("xAI and ElevenLabs transcription use their own multipart fields and omit unsupported prompt", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-provider-stt-")); const audioPath = join(root, "audio.wav"); writeFileSync(audioPath, "audio");
  try {
    await fixture((req, res, bytes) => { const body = bytes.toString();
      assert.match(body, /name="file"/); assert.doesNotMatch(body, /name="prompt"/);
      if (req.url === "/speech-to-text") { assert.match(body, /name="model_id"/); assert.match(body, /name="tag_audio_events"/); assert.equal(req.headers["xi-api-key"], "fixture-key"); }
      else { assert.equal(req.url, "/stt"); assert.doesNotMatch(body, /name="model"/); assert.match(body, /name="format"/); }
      json(res, { text: "transcript" });
    }, async origin => { for (const api of ["xai-transcriptions", "elevenlabs-transcriptions"]) assert.equal(await requestTranscription(model(api, origin, "scribe_v2"), { audioPath, language: "zh", prompt: "ignored", diarize: false, tagAudioEvents: true }), "transcript"); });
  } finally { assert.equal(dirname(root), tmpdir()); assert.ok(basename(root).startsWith("pi-provider-stt-")); rmSync(root, { recursive: true, force: true }); }
});

test("saved defaults preserve false, zero, decimals and native precedence; every setting also enters the tool schema", () => {
  const defaults = readCapabilityRequestDefaults({ count: 2, seed: 0, outputCompression: 0, upscale: false, nativeParameters: { guidance_scale: 3 } }, "imageGeneration")!;
  assert.deepEqual(mergeCapabilityRequestDefaults(defaults, { count: 1, seed: 42, nativeParameters: { guidance_scale: 4 } }), { ...defaults, count: 1, seed: 42, nativeParameters: { guidance_scale: 4 } });
  const resolved = model("fal-images", "http://localhost", "fal-ai/flux-2-pro");
  const schema = mediaToolGenerationParameters("imageGeneration", resolved.model) as unknown as Record<string, { type: string }>;
  assert.equal(schema.seed!.type, "number"); assert.equal(schema.upscale!.type, "boolean"); assert.equal(schema.nativeParameters!.type, "object");
  assert.equal(resolveMediaCapabilities(model("xai-images", "http://localhost", "model").model).parameters.audio, undefined);
  assert.deepEqual(validateGenerationParameters(resolved.model, defaults).nativeParameters, { guidance_scale: 3 });
  assert.equal(validateGenerationParameters(model("fal-videos", "http://localhost", "minimax-h3").model, { size: "1080p" }).size, "2K");
  assert.equal(validateGenerationParameters(model("fal-videos", "http://localhost", "ltx-2.5").model, { size: "4k", durationSeconds: 18 }).durationSeconds, 10);
  const notes: string[] = [];
  assert.deepEqual(adaptMediaInputParameters("fal-images", "fal-ai/gpt-image-1.5", { size: "1024x1024", background: "transparent", format: "png" }, true, notes), { size: "1024x1024", format: "png" });
  assert.match(notes[0]!, /background.*已省略/);
});

test("multi-image task outputs survive registry reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-provider-ledger-"));
  try { const storeFile = join(root, "tasks.json"); const ledger = new MediaTaskRegistry({ storeFile });
    const first = { filePath: join(root, "1.png"), projectPath: "Attachments/1.png", mimeType: "image/png" }; const second = { ...first, filePath: join(root, "2.png"), projectPath: "Attachments/2.png" };
    const task = ledger.submit({ kind: "image", sessionId: "session", cwd: root, model: "fixture", requestHash: "multi", timeoutMs: 3000, deliver: () => true, run: async () => ({ ...first, additionalFiles: [second] }) });
    await task.completion;
    assert.deepEqual(new MediaTaskRegistry({ storeFile }).list("session")[0]!.output?.additionalFiles, [second]);
  } finally { assert.equal(dirname(root), tmpdir()); assert.ok(basename(root).startsWith("pi-provider-ledger-")); rmSync(root, { recursive: true, force: true }); }
});

test("Generation job failures and total timeouts never resubmit a paid request", async () => {
  let submits = 0;
  await fixture((req, res) => { if (req.method === "POST") { submits++; json(res, { job_id: "job" }); } else json(res, { status: "failed", result: { error: "original failure" } }); }, async origin => {
    await assert.rejects(requestImage(model("krea-images", origin, "krea-2-medium"), { prompt: "draw", inputImages: [] }), /original failure/); assert.equal(submits, 1);
  });
  submits = 0;
  await fixture((req, res) => { if (req.method === "POST") { submits++; json(res, { job_id: "job" }); } else json(res, { status: "running" }); }, async origin => {
    const resolved = model("krea-images", origin, "krea-2-medium"); resolved.timeoutMs = 500;
    await assert.rejects(requestImage(resolved, { prompt: "draw", inputImages: [] }), /等待超过/); assert.equal(submits, 1);
  });
});

test("a failed optional Krea enhancement preserves the already generated image and reports the original error", async () => {
  let submits = 0;
  await fixture((req, res) => {
    if (req.url === "/generate/enhance/krea/enhance") { submits++; json(res, { error: { message: "enhance rejected" } }, 400); }
    else if (req.method === "POST") { submits++; json(res, { job_id: "job" }); }
    else json(res, { status: "completed", result: { urls: [reference] } });
  }, async origin => {
    const asset = await requestImage(model("krea-images", origin, "krea-2-medium"), { prompt: "draw", inputImages: [], upscale: true });
    assert.deepEqual(asset.bytes, png); assert.match(asset.warnings![0]!, /enhance rejected/); assert.equal(submits, 2);
  });
});
