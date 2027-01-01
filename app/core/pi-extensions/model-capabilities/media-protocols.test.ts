import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { writeProjectSecuritySettings } from "../../project-store.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { MediaTaskRegistry } from "../../media-task-registry.ts";
import {
  mediaToolGenerationParameters, mediaToolImageParameters, requestImage, requestTranscription, requestVideo,
  resolveImageInputValues, type ResolvedCapabilityModel
} from "./index.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
const video = Buffer.from("fixture video content");

function model(api: string, baseUrl: string, id = "arbitrary-model"): ResolvedCapabilityModel {
  return {
    key: `fixture/${id}`, baseUrl, apiKey: "fixture-key", timeoutMs: 10_000,
    model: {
      id, provider: "fixture", name: id, api, baseUrl: "", apiKey: "", authHeader: true,
      input: ["text", "image"], output: ["image"], timeoutMs: null, dimensions: null
    }
  };
}

async function fixture(handler: (request: IncomingMessage, response: ServerResponse, body: Buffer, origin: string) => void | Promise<void>, work: (origin: string) => Promise<void>) {
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      await handler(request, response, Buffer.concat(chunks), origin);
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end("fixture failed");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  try { await work(origin); assert.deepEqual(errors, []); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
}

function json(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

function temporaryDirectory(): string { return mkdtempSync(join(tmpdir(), "pi-media-protocol-")); }
function removeTemporaryDirectory(path: string) {
  assert.equal(dirname(path), tmpdir());
  assert.ok(basename(path).startsWith("pi-media-protocol-"));
  rmSync(path, { recursive: true, force: true });
}

test("real HTTP multipart includes model and image bytes for different model IDs", async () => {
  const seen: string[] = [];
  await fixture((request, response, body) => {
    assert.equal(request.url, "/v1/images/edits");
    assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data; boundary=/);
    assert.ok(body.includes(png));
    assert.match(body.toString("latin1"), /name="image"; filename="image-1.png"/);
    for (const id of ["model-a", "unrelated-new-model"]) if (body.includes(Buffer.from(id))) seen.push(id);
    json(response, { data: [{ b64_json: png.toString("base64") }] });
  }, async (origin) => {
    for (const id of ["model-a", "unrelated-new-model"]) {
      const result = await requestImage(model("openai-images", `${origin}/v1`, id), { prompt: "edit", size: "", quality: "", inputImages: [dataUrl] });
      assert.deepEqual(result.bytes, png);
    }
  });
  assert.deepEqual(seen, ["model-a", "unrelated-new-model"]);
});

test("transcription uses the same multipart runtime and sends audio bytes", async () => {
  const directory = temporaryDirectory();
  const audio = join(directory, "input.wav");
  writeFileSync(audio, Buffer.from("fixture audio"));
  try {
    await fixture((request, response, body) => {
      assert.equal(request.url, "/v1/audio/transcriptions");
      assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data; boundary=/);
      assert.ok(body.includes(Buffer.from("fixture audio")));
      assert.ok(body.includes(Buffer.from("arbitrary-model")));
      json(response, { text: "transcribed" });
    }, async (origin) => {
      assert.equal(await requestTranscription(model("openai-audio-transcriptions", `${origin}/v1`), { audioPath: audio, language: "", prompt: "" }), "transcribed");
    });
  } finally { removeTemporaryDirectory(directory); }
});

test("Agnes image protocol sends local references as extra_body.image JSON", async () => {
  await fixture((request, response, bytes) => {
    assert.equal(request.url, "/v1/images/generations");
    assert.equal(request.headers["content-type"], "application/json");
    const body = JSON.parse(bytes.toString());
    assert.equal(body.model, "future-image-model");
    assert.equal(body.size, "2K");
    assert.deepEqual(body.extra_body, { image: [dataUrl, dataUrl], response_format: "url" });
    assert.equal(body.response_format, undefined);
    json(response, { data: [{ b64_json: png.toString("base64") }] });
  }, async (origin) => {
    const resolved = model("agnes-images", `${origin}/v1`, "future-image-model");


    await requestImage(resolved, { prompt: "combine", size: "2K", quality: "", inputImages: [{ bytes: png, mimeType: "image/png" }, dataUrl] });
  });
});

test("explicit image file format is sent and used for Base64 results without MIME metadata", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  await fixture((request, response, bytes) => {
    if (request.url === "/v1/images/generations") assert.equal(JSON.parse(bytes.toString()).output_format, "jpeg");
    else assert.match(bytes.toString(), /name="output_format"\r\n\r\njpeg/);
    json(response, { data: [{ b64_json: jpeg.toString("base64") }] });
  }, async origin => {
    for (const inputImages of [[], [dataUrl]]) {
      const asset = await requestImage(model("openai-images", `${origin}/v1`), { prompt: "p", inputImages, format: "jpeg" });
      assert.deepEqual(asset.bytes, jpeg);
      assert.equal(asset.mimeType, "image/jpeg");
      assert.equal(asset.extension, "jpeg");
    }
  });
});

test("image adapters map per-call parameters and keep protocol-required defaults separate", async () => {
  await fixture((request, response, bytes) => {
    const body = JSON.parse(bytes.toString());
    if (request.url?.includes("generateContent")) {
      assert.deepEqual(body.generationConfig.imageConfig, { imageSize: "2K", aspectRatio: "16:9" });
      assert.equal(body.quality, undefined);
      json(response, { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: png.toString("base64") } }] } }] });
    } else {
      assert.equal(body.size, "1K"); // Agnes requires size even when the user omits it.
      assert.equal(body.ratio, "16:9");
      assert.deepEqual(body.extra_body, { response_format: "url" });
      assert.equal(body.response_format, undefined);
      json(response, { data: [{ b64_json: png.toString("base64") }] });
    }
  }, async origin => {
    await requestImage(model("agnes-images", `${origin}/v1`), { prompt: "p", aspectRatio: "16:9", inputImages: [] });
    await requestImage(model("google-generative-ai", origin), { prompt: "p", size: "3K", aspectRatio: "5:3", inputImages: [] });
  });
});

test("video protocols omit optional parameters and forward explicit parameters using their own fields", async () => {
  const requests: { native: boolean; body: Record<string, unknown> | string }[] = [];
  await fixture((request, response, bytes, origin) => {
    if (request.method === "POST") {
      const native = request.headers["content-type"]?.startsWith("multipart/") ?? false;
      const body = native ? bytes.toString() : JSON.parse(bytes.toString());
      requests.push({ native, body });
      if (native) json(response, { id: "native" });
      else if (body.model === "agnes-video-2.5-flash") json(response, { video_id: "agnes" });
      else json(response, { url: `${origin}/result.mp4` });
    } else if (request.url?.includes("agnesapi")) json(response, { status: "completed", url: `${origin}/result.mp4` });
    else if (request.url === "/v1/videos/native") json(response, { status: "completed" });
    else response.writeHead(200, { "Content-Type": "video/mp4" }).end(video);
  }, async origin => {
    for (const api of ["openai-video-async", "agnes-video-async", "openai-videos"]) {
      const resolved = model(api, `${origin}/v1`, api === "agnes-video-async" ? "agnes-video-2.5-flash" : "custom-model");
      await requestVideo(resolved, { prompt: "p", inputImages: [], timeoutMs: 1000 });
      await requestVideo(resolved, { prompt: "p", inputImages: [], timeoutMs: 1000, durationSeconds: 8,
        size: api === "openai-videos" ? "1280x720" : "720P", ...(api === "agnes-video-async" ? { aspectRatio: "16:9" } : {}) });
    }
  });
  for (let index = 0; index < requests.length; index++) {
    const request = requests[index]!;
    const explicit = index % 2 === 1;
    if (request.native) {
      assert.equal(/name="size"/.test(String(request.body)), explicit);
      assert.equal(/name="seconds"/.test(String(request.body)), explicit);
      if (explicit) assert.match(String(request.body), /name="seconds"\r\n\r\n8/);
    } else {
      const body = request.body as Record<string, unknown>;
      assert.equal(body.seconds, explicit ? "8" : undefined);
      assert.equal(body.size, explicit ? "720P" : undefined);
      assert.equal(body.aspect_ratio, index === 3 ? "16:9" : undefined);
    }
  }
});

test("tool schemas accept requested values and HTTP adapters submit only supported normalized parameters", async () => {
  const bodies: Record<string, unknown>[] = [];
  await fixture((request, response, bytes, origin) => {
    if (request.method === "POST") {
      const body = JSON.parse(bytes.toString());
      bodies.push(body);
      if (request.url?.includes("images")) json(response, { data: [{ b64_json: png.toString("base64") }] });
      else json(response, { video_id: "adapted" });
    } else if (request.url?.includes("agnesapi")) json(response, { status: "completed", url: `${origin}/result.mp4` });
    else response.writeHead(200, { "Content-Type": "video/mp4" }).end(video);
  }, async origin => {
    const flash = model("agnes-video-async", `${origin}/v1`, "agnes-video-2.5-flash");
    const schema = JSON.parse(JSON.stringify(mediaToolGenerationParameters("videoGeneration", flash.model)));
    assert.equal(schema.size.enum, undefined);
    assert.match(schema.size.description, /Supported output values: 720P/);
    assert.equal(schema.durationSeconds.type, "number");
    assert.equal(schema.durationSeconds.minimum, undefined);
    assert.equal(schema.durationSeconds.maximum, undefined);
    assert.match(schema.durationSeconds.description, /4–12/);
    assert.equal(schema.size.default, undefined);
    assert.equal(schema.quality, undefined);
    await requestVideo(flash, { prompt: "p", inputImages: [], timeoutMs: 1000, size: "1080P", durationSeconds: 13, aspectRatio: "5:3" });
    await requestImage(model("agnes-images", `${origin}/v1`), { prompt: "p", inputImages: [], quality: "high" });
    assert.throws(() => requestVideo(flash, { prompt: "p", inputImages: [], timeoutMs: 1000, durationSeconds: NaN }), /请求未发送/);
  });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]!.size, "720P");
  assert.equal(bodies[0]!.seconds, "12");
  assert.equal(bodies[0]!.aspect_ratio, "16:9");
  assert.equal(bodies[1]!.quality, undefined);
});

test("Agnes video modes map references and frames, and query video_id with configured model", async () => {
  const bodies: Record<string, unknown>[] = [];
  await fixture((request, response, bytes, origin) => {
    if (request.method === "POST") {
      const body = JSON.parse(bytes.toString());
      bodies.push(body);
      assert.equal(body.model, "future-video-model");
      assert.equal(body.size, "720P");
      assert.equal(body.image, undefined);
      json(response, { id: "wrong-task-id", task_id: "wrong-task-id", video_id: "video correct" });
    } else if (request.url?.startsWith("/agnesapi")) {
      const url = new URL(request.url, origin);
      assert.equal(url.searchParams.get("video_id"), "video correct");
      assert.equal(url.searchParams.get("model_name"), "future-video-model");
      json(response, { status: "completed", url: `${origin}/result.mp4` });
    } else { assert.equal(request.url, "/result.mp4"); response.writeHead(200, { "Content-Type": "video/mp4" }).end(video); }
  }, async (origin) => {
    const resolved = model("agnes-video-async", `${origin}/v1`, "future-video-model");
    resolved.model.transport = { referenceImageFormat: "data-url" };

    const base = { prompt: "animate", size: "720P", timeoutMs: 10_000 };
    for (const inputs of [{ inputImages: [] }, { inputImages: [dataUrl] }, { inputImages: [], firstFrame: dataUrl, lastFrame: dataUrl }]) {
      const asset = await requestVideo(resolved, { ...base, ...inputs });
      assert.deepEqual(asset.bytes, video);
    }
  });
  assert.deepEqual(bodies.map((body) => body.mode), ["text", "reference", "keyframe"]);
  assert.deepEqual(bodies[1]?.images, [dataUrl]);
  assert.equal(bodies[2]?.first_frame, dataUrl);
  assert.equal(bodies[2]?.last_frame, dataUrl);
});

test("standard OpenAI video uses input_reference multipart and authenticated content download", async () => {
  const routes: string[] = [];
  await fixture((request, response, bytes) => {
    routes.push(`${request.method} ${request.url}`);
    assert.equal(request.headers.authorization, "Bearer fixture-key");
    if (request.method === "POST") {
      assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data; boundary=/);
      assert.match(bytes.toString("latin1"), /name="input_reference"/);
      assert.match(bytes.toString("latin1"), /name="size"\r\n\r\n1280x720/);
      assert.ok(bytes.includes(png));
      json(response, { id: "native-video" });
    } else if (request.url?.endsWith("/content")) response.writeHead(200, { "Content-Type": "video/mp4" }).end(video);
    else json(response, { status: "completed", url: "https://unused.example.test/preview" });
  }, async (origin) => {
    const resolved = model("openai-videos", `${origin}/v1`);

    const result = await requestVideo(resolved, { prompt: "animate", size: "720x1280", aspectRatio: "16:9", inputImages: [], firstFrame: { bytes: png, mimeType: "image/png" }, timeoutMs: 10_000 });
    assert.deepEqual(result.bytes, video);
  });
  assert.deepEqual(routes, ["POST /v1/videos", "GET /v1/videos/native-video", "GET /v1/videos/native-video/content"]);
});

test("preflight rejects unsupported roles, mixed inputs and URL-only local images before HTTP", async () => {
  const native = model("openai-videos", "http://127.0.0.1:1/v1");
  const base = { prompt: "p", timeoutMs: 1000 };
  assert.throws(() => requestVideo(native, { ...base, inputImages: [dataUrl] }), /reference/);
  assert.throws(() => requestVideo(native, { ...base, inputImages: [], lastFrame: dataUrl }), /尾帧/);
  const agnes = model("agnes-video-async", native.baseUrl);
  agnes.model.capabilities = { maxInputImages: 5 };
  assert.throws(() => requestVideo(agnes, { ...base, inputImages: Array(6).fill(dataUrl) }), /最多支持 5/);
  const schema = JSON.parse(JSON.stringify(mediaToolImageParameters("videoGeneration", agnes.model)));
  assert.equal(schema.inputImagePaths.maxItems, 5);
  assert.throws(() => requestVideo(agnes, { ...base, inputImages: [dataUrl], firstFrame: dataUrl }), /不能混用/);
  await assert.rejects(requestVideo(agnes, { ...base, inputImages: [{ bytes: png, mimeType: "image/png" }] }), /请求未发送/);
  agnes.model.capabilities = { operations: ["text"] };
  assert.throws(() => requestVideo(agnes, { ...base, inputImages: [dataUrl] }), /未声明支持/);
  assert.deepEqual(Object.keys(mediaToolImageParameters("videoGeneration", agnes.model)), []);
  assert.deepEqual(Object.keys(mediaToolImageParameters("videoGeneration", native.model)), ["firstFrameImagePath"]);
});

test("upstream HTTP 400 does not resubmit or try another creation endpoint", async () => {
  let calls = 0;
  await fixture((_request, response) => { calls++; json(response, { error: { message: "mode rejected" } }, 400); }, async (origin) => {
    await assert.rejects(requestVideo(model("agnes-video-async", `${origin}/v1`), { prompt: "p", inputImages: [], timeoutMs: 1000 }), /400.*mode rejected/);
  });
  assert.equal(calls, 1);
});

test("explicit Data URI mode downloads URL references before sending JSON", async () => {
  const routes: string[] = [];
  await fixture((request, response, bytes) => {
    routes.push(request.url!);
    if (request.url === "/reference.png") {
      assert.equal(request.headers.authorization, undefined);
      response.writeHead(200, { "Content-Type": "image/png" }).end(png);
    } else {
      assert.equal(request.url, "/v1/images/generations");
      assert.deepEqual(JSON.parse(bytes.toString()).extra_body.image, [dataUrl]);
      json(response, { data: [{ b64_json: png.toString("base64") }] });
    }
  }, async (origin) => {
    const resolved = model("agnes-images", `${origin}/v1`);
    resolved.model.transport = { referenceImageFormat: "data-url" };
    await requestImage(resolved, { prompt: "p", size: "", quality: "", inputImages: [{ sourceUrl: `${origin}/reference.png` }] });
  });
  assert.deepEqual(routes, ["/reference.png", "/v1/images/generations"]);
});

test("failed reference preparation never submits a generation", async () => {
  let creates = 0;
  await fixture((request, response) => {
    if (request.method === "POST") creates++;
    json(response, { error: { message: "missing image" } }, 404);
  }, async (origin) => {
    const resolved = model("agnes-images", `${origin}/v1`);
    resolved.model.transport = { referenceImageFormat: "data-url" };
    await assert.rejects(requestImage(resolved, { prompt: "p", size: "", quality: "", inputImages: [`${origin}/missing.png`] }), /请求未发送.*missing image/);
  });
  assert.equal(creates, 0);
});

test("pending create and query previews are never downloaded as final videos", async () => {
  let creates = 0;
  let queries = 0;
  let downloads = 0;
  await fixture((request, response, _bytes, origin) => {
    if (request.method === "POST") { creates++; json(response, { status: "processing", id: "pending-task", url: `${origin}/preview.mp4` }); }
    else if (request.url === "/v1/videos/pending-task") {
      queries++;
      json(response, queries === 1 ? { status: "processing", url: `${origin}/preview.mp4` } : { status: "completed", url: `${origin}/final.mp4` });
    } else { assert.equal(request.url, "/final.mp4"); downloads++; response.writeHead(200, { "Content-Type": "video/mp4" }).end(video); }
  }, async (origin) => {
    const asset = await requestVideo(model("openai-video-async", `${origin}/v1`), { prompt: "p", inputImages: [], timeoutMs: 5000 });
    assert.deepEqual(asset.bytes, video);
  });
  assert.equal(creates, 1);
  assert.equal(queries, 2);
  assert.equal(downloads, 1);
});

test("video terminal failures and nonretryable query errors stop immediately", async () => {
  for (const failure of [{ status: "canceled" }, { status: "failed", error: { message: "reference rejected" } }, { httpStatus: 401 }, { httpStatus: 400 }]) {
    let creates = 0;
    let queries = 0;
    await fixture((request, response) => {
      if (request.method === "POST") { creates++; json(response, { video_id: "video" }); }
      else { queries++; json(response, failure, "httpStatus" in failure ? failure.httpStatus : 200); }
    }, async (origin) => {
      await assert.rejects(requestVideo(model("agnes-video-async", `${origin}/v1`), { prompt: "p", inputImages: [], timeoutMs: 10000 }), /视频生成失败|HTTP 401|HTTP 400/);
    });
    assert.equal(creates, 1);
    assert.equal(queries, 1);
  }
});

test("Agnes task_id alone is rejected instead of being used for polling", async () => {
  let calls = 0;
  await fixture((_request, response) => { calls++; json(response, { task_id: "wrong-id" }); }, async (origin) => {
    await assert.rejects(requestVideo(model("agnes-video-async", `${origin}/v1`), { prompt: "p", inputImages: [], timeoutMs: 1000 }), /缺少 video_id/);
  });
  assert.equal(calls, 1);
});

test("query authentication failure keeps accepted generation state unknown in the task ledger", async () => {
  const directory = temporaryDirectory();
  try {
    await fixture((request, response) => {
      json(response, request.method === "POST" ? { video_id: "accepted-video" } : { error: { message: "query forbidden" } }, request.method === "POST" ? 200 : 403);
    }, async (origin) => {
      const registry = new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") });
      const submitted = registry.submit({ kind: "video", sessionId: "query", cwd: directory, requestHash: "query", model: "video", timeoutMs: 2000, deliver: () => false,
        run: async (signal, updatePhase) => {
          updatePhase("waiting_upstream");
          await requestVideo(model("agnes-video-async", `${origin}/v1`), { prompt: "p", inputImages: [], timeoutMs: 2000, signal });
          throw new Error("unexpected success");
        } });
      const record = await submitted.completion;
      assert.ok(record);
      assert.equal(record.phase, "query_failed");
      assert.equal(record.upstreamState, "unknown");
      assert.match(record.error ?? "", /403.*query forbidden/);
    });
  } finally { removeTemporaryDirectory(directory); }
});

test("only per-call size applies to compatible image JSON and multipart", async () => {
  await fixture((request, response, bytes) => {
    if (request.url === "/v1/images/generations") assert.equal(JSON.parse(bytes.toString()).size, "1024x1024");
    else assert.match(bytes.toString(), /name="size"\r\n\r\n1024x1024/);
    json(response, { data: [{ b64_json: png.toString("base64") }] });
  }, async (origin) => {
    const resolved = model("openai-images", `${origin}/v1`);
    for (const inputImages of [[], [dataUrl]]) await requestImage(resolved, { prompt: "p", size: "1024x1024", quality: "", inputImages });
  });
});

test("generated URLs requiring provider authentication are not reusable public references", async () => {
  let downloads = 0;
  await fixture((request, response, _bytes, origin) => {
    if (request.method === "POST") json(response, { data: [{ url: `${origin}/v1/private.png` }] });
    else {
      downloads++;
      if (!request.headers.authorization) json(response, { error: { message: "authentication required" } }, 401);
      else { assert.equal(request.headers.authorization, "Bearer fixture-key"); response.writeHead(200, { "Content-Type": "image/png" }).end(png); }
    }
  }, async (origin) => {
    const result = await requestImage(model("agnes-images", `${origin}/v1`), { prompt: "p", inputImages: [], size: "", quality: "" });
    assert.deepEqual(result.bytes, png);
    assert.equal(result.sourceUrl, undefined);
  });
  assert.equal(downloads, 2);
});

test("generated asset URLs outside the connection path never receive its key", async () => {
  await fixture((request, response, _bytes, origin) => {
    if (request.method === "POST") json(response, { data: [{ url: `${origin}/another-connection/private.png` }] });
    else {
      assert.equal(request.headers.authorization, undefined);
      json(response, { error: { message: "authentication required" } }, 401);
    }
  }, async origin => {
    await assert.rejects(() => requestImage(model("agnes-images", `${origin}/v1`), { prompt: "p", inputImages: [] }),
      /does not match its configured connection/);
  });
});

test("a generated local image feeds a URL-only video through its original source", async () => {
  const directory = temporaryDirectory();
  const previous = globalThis.__pinoryMediaTaskRegistries;
  try {
    await fixture((request, response, bytes, origin) => {
      if (request.url === "/v1/images/generations") json(response, { data: [{ url: `${origin}/generated.png` }], expires_at: "2099-01-01T00:00:00Z" });
      else if (request.url === "/generated.png") response.writeHead(200, { "Content-Type": "image/png" }).end(png);
      else if (request.url === "/v1/videos") { assert.deepEqual(JSON.parse(bytes.toString()).images, [`${origin}/generated.png`]); json(response, { video_id: "chain-video" }); }
      else if (request.url?.startsWith("/agnesapi")) json(response, { status: "completed", url: `${origin}/final.mp4` });
      else { assert.equal(request.url, "/final.mp4"); response.writeHead(200, { "Content-Type": "video/mp4" }).end(video); }
    }, async (origin) => {
      const image = await requestImage(model("agnes-images", `${origin}/v1`), { prompt: "p", inputImages: [], size: "", quality: "" });
      const filePath = join(directory, "generated.png");
      writeFileSync(filePath, image.bytes);
      const registry = new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") });
      const submitted = registry.submit({ kind: "image", sessionId: "chain", cwd: directory, requestHash: "chain", model: "image", timeoutMs: 1000, deliver: () => false,
        run: async () => ({ filePath, projectPath: "generated.png", mimeType: image.mimeType, sourceUrl: image.sourceUrl, sourceUrlExpiresAt: image.sourceUrlExpiresAt, contentHash: createHash("sha256").update(image.bytes).digest("hex") }) });
      await submitted.completion;
      globalThis.__pinoryMediaTaskRegistries = new Map([[process.platform === "win32" ? resolve(directory).toLowerCase() : resolve(directory), new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") })]]);
      const resolved = model("agnes-video-async", `${origin}/v1`);
      const inputImages = await resolveImageInputValues(resolved, "videoGeneration", directory, ["generated.png"], "reference", "chain");
      const asset = await requestVideo(resolved, { prompt: "p", inputImages, timeoutMs: 5000 });
      assert.deepEqual(asset.bytes, video);
    });
  } finally { globalThis.__pinoryMediaTaskRegistries = previous; removeTemporaryDirectory(directory); }
});

test("isolated media accepts project execution paths but cannot follow external directories", async () => {
  const directory = temporaryDirectory(), outside = temporaryDirectory();
  try {
    writeProjectSecuritySettings(directory, { executionMode: "project-isolated" });
    writeFileSync(join(directory, "image.png"), png);
    writeFileSync(join(outside, "other.png"), png);
    symlinkSync(outside, join(directory, "link"), "junction");
    const resolved = model("agnes-video-async", "https://video.example.test/v1");
    const load = (path: string) => resolveImageInputValues(resolved, "videoGeneration", directory, [path], "reference");
    assert.deepEqual(await load("/workspace/image.png"), await load("image.png"));
    for (const path of ["/workspace/link/other.png", "../other.png", "/etc/other.png", join(outside, "other.png")])
      await assert.rejects(load(path), /只能读取当前项目/);
  } finally {
    for (const path of [directory, outside]) rmSync(path, { recursive: true, force: true });
  }
});

test("generated image URL survives persistence and is reused only for unchanged, unexpired local content", async () => {
  const directory = temporaryDirectory();
  const previous = globalThis.__pinoryMediaTaskRegistries;
  try {
    const filePath = join(directory, "image.png");
    writeFileSync(filePath, png);
    const registry = new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") });
    const submitted = registry.submit({ kind: "image", sessionId: "fixture", cwd: directory, requestHash: "hash", model: "image", timeoutMs: 1000,
      deliver: () => false,
      run: async () => ({ filePath, projectPath: "image.png", mimeType: "image/png", sourceUrl: "https://assets.example.test/image.png",
        sourceUrlExpiresAt: "2099-01-01T00:00:00Z", contentHash: createHash("sha256").update(png).digest("hex") }) });
    await submitted.completion;
    globalThis.__pinoryMediaTaskRegistries = new Map([[process.platform === "win32" ? resolve(directory).toLowerCase() : resolve(directory), new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") })]]);
    const resolved = model("agnes-video-async", "https://video.example.test/v1");
    const input = await resolveImageInputValues(resolved, "videoGeneration", directory, ["image.png"], "reference", "fixture");
    assert.equal(typeof input[0] === "object" ? input[0].sourceUrl : "", "https://assets.example.test/image.png");
    writeFileSync(filePath, Buffer.concat([png, Buffer.from([0])]));
    const changed = await resolveImageInputValues(resolved, "videoGeneration", directory, ["image.png"], "reference", "fixture");
    assert.equal(typeof changed[0] === "object" ? changed[0].sourceUrl : "", undefined);
    const state = JSON.parse(readFileSync(join(directory, "tasks.json"), "utf8"));
    state.tasks[0].output.sourceUrlExpiresAt = "2000-01-01T00:00:00Z";
    writeFileSync(filePath, png);
    writeFileSync(join(directory, "tasks.json"), JSON.stringify(state));
    globalThis.__pinoryMediaTaskRegistries = new Map([[process.platform === "win32" ? resolve(directory).toLowerCase() : resolve(directory), new MediaTaskRegistry({ storeFile: join(directory, "tasks.json") })]]);
    const expired = await resolveImageInputValues(resolved, "videoGeneration", directory, ["image.png"], "reference", "fixture");
    assert.equal(typeof expired[0] === "object" ? expired[0].sourceUrl : "", undefined);
  } finally { globalThis.__pinoryMediaTaskRegistries = previous; removeTemporaryDirectory(directory); }
});
