import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createServer } from "node:http";
import test, { after } from "node:test";
import { FormData as UndiciFormData } from "undici";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  ResolvedCapabilityModel
} from "./index.ts";

const testHome = mkdtempSync(join(tmpdir(), "pi-capability-tools-"));
process.env.PIAGENTUI_HOME = testHome;
after(() => {
  assert.equal(dirname(testHome), resolve(tmpdir()));
  assert.ok(basename(testHome).startsWith("pi-capability-tools-"));
  rmSync(testHome, { recursive: true, force: true });
});
const { default: modelCapabilities,
  CapabilityRequestTimeoutError,
  CapabilityRequestSetupError,
  CapabilityTransportError,
  deliverMediaTaskMessage,
  finishOrDetachMediaTask,
  mediaTaskActionToolResult,
  requestImage,
  resolveCapabilityTimeoutMs,
  setCapabilityFetchForTests,
} = await import("./index.ts");
import type { MediaTaskRecord, MediaTaskRegistry } from "../../media-task-registry.ts";

type BeforeAgentStartHandler = (event: {
  systemPrompt: string;
  systemPromptOptions: { selectedTools?: string[] };
}) => unknown | Promise<unknown>;

type PromptTool = {
  name: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  constrainedSampling?: unknown;
};

const onePixelPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

test("capability tools inject one compact active-tool prompt without duplicate metadata", async () => {
  const previousKinds = process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
  const handlers: BeforeAgentStartHandler[] = [];
  const eventNames: string[] = [];
  const tools: PromptTool[] = [];
  const pi = {
    on(name: string, handler: BeforeAgentStartHandler) {
      eventNames.push(name);
      if (name === "before_agent_start") handlers.push(handler);
    },
    registerTool(tool: PromptTool) {
      tools.push(tool);
    }
  } as unknown as ExtensionAPI;

  try {
    process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = "imageGeneration,videoGeneration,textToSpeech,speechToText";
    modelCapabilities(pi);

    assert.deepEqual(tools.map((tool) => tool.name), ["image_generate", "video_generate", "text_to_speech", "speech_to_text"]);
    assert.deepEqual(eventNames, ["session_start", "session_tree", "agent_settled", "before_agent_start"]);
    assert.equal(tools.some((tool) => tool.promptSnippet || tool.promptGuidelines), false);
    assert.equal(tools.every((tool) => JSON.stringify(tool.constrainedSampling) === JSON.stringify({ type: "json_schema", strict: "prefer" })), true);
    assert.equal(handlers.length, 1);

    const result = await handlers[0]?.({
      systemPrompt: "base",
      systemPromptOptions: { selectedTools: ["image_generate"] }
    }) as { systemPrompt?: string } | undefined;
    assert.equal(
      result?.systemPrompt,
      "base\n\nCapability tools:\n- Use `image_generate` to create or edit images; pass image-to-image references in `inputImagePaths`. A detached generation ends the current turn, then wakes the session once with its result so you can continue the original request. Never poll, cancel, or resubmit it unless the user explicitly asks in a later turn."
    );
  } finally {
    if (previousKinds === undefined) delete process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
    else process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = previousKinds;
  }
});

test("generation tool returns adaptation notes and actual parameters to the agent", async () => {
  const { readModelsConfig, saveCapabilityModelsConfig } = await import("../../model-config.ts");
  const { writeProjectRuntimeSettings } = await import("../../project-settings.ts");
  const projectDir = join(testHome, "project");
  writeProjectRuntimeSettings(projectDir, { disabledCapabilityTools: [] });
  const groups = readModelsConfig().capabilityModels;
  groups.imageGeneration = { defaultModel: "fixture/gpt-image-1", models: [createResolvedModel().model] };
  Object.assign(groups.imageGeneration.models[0]!, { id: "gpt-image-1", provider: "fixture", baseUrl: "https://fixture.example/v1", apiKey: "fixture-key" });
  saveCapabilityModelsConfig({ capabilityModels: groups });
  const previousKinds = process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
  type GenerationTool = { name: string; description: string; execute: (
    id: string, params: Record<string, unknown>, signal: undefined, update: undefined, ctx: ExtensionContext
  ) => Promise<{ content: { text: string }[]; details: { generationParameters?: unknown; parameterNotes?: string[] } }> };
  let tool: GenerationTool | undefined;
  const pi = { on() {}, registerTool(value: GenerationTool) { if (value.name === "image_generate") tool = value; } } as unknown as ExtensionAPI;
  try {
    process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = "imageGeneration";
    modelCapabilities(pi);
    assert.ok(tool);
    assert.match(tool.description, /preserving their requested values/);
    await withFetch(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.size, "1536x1024");
      assert.equal(body.output_format, undefined);
      assert.equal(body.quality, undefined);
      return imageResponse();
    }, async () => {
      const result = await tool!.execute("adaptation-test", { prompt: "p", size: "1920x1080", format: "GIF" }, undefined, undefined, {
        cwd: projectDir, modelRegistry: new ModelRegistry(await ModelRuntime.create({ modelsPath: null, authPath: join(testHome, "auth.json"), refreshOnCreate: false })),
        sessionManager: { getSessionId: () => "adaptation-session", getLeafId: () => null }
      } as unknown as ExtensionContext);
      assert.deepEqual(result.details.generationParameters, { size: "1536x1024" });
      assert.ok(result.details.parameterNotes?.some(note => note.includes("format=GIF") && note.includes("已省略")));
      assert.match(result.content.map(item => item.text).join("\n"), /参数适配：[\s\S]*size=1920x1080 已适配为 1536x1024/);
    });
  } finally {
    if (previousKinds === undefined) delete process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
    else process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = previousKinds;
  }
});

test("saved defaults reach outgoing requests, call overrides win, and clearing settings restores upstream defaults", async () => {
  const { readModelsConfig, saveCapabilityModelsConfig } = await import("../../model-config.ts");
  const { writeProjectRuntimeSettings } = await import("../../project-settings.ts");
  const projectDir = join(testHome, "defaults-project");
  writeProjectRuntimeSettings(projectDir, { disabledCapabilityTools: [] });
  writeFileSync(join(projectDir, "input.wav"), Buffer.from("fixture audio"));
  const groups = readModelsConfig().capabilityModels;
  const base = { ...createResolvedModel().model, provider: "fixture", baseUrl: "https://fixture.example/v1", apiKey: "fixture-key" };
  groups.imageGeneration = { defaultModel: "fixture/gpt-image-1", models: [{ ...base, id: "gpt-image-1",
    defaults: { size: "1024x1024", quality: "low", format: "png" } }] };
  groups.videoGeneration = { defaultModel: "fixture/video", models: [{ ...base, id: "video", api: "openai-videos",
    defaults: { aspectRatio: "16:9", durationSeconds: 8 } }] };
  groups.textToSpeech = { defaultModel: "fixture/speech", models: [{ ...base, id: "speech", api: "openai-audio-speech",
    defaults: { voice: "custom-voice", format: "wav" } }] };
  groups.speechToText = { defaultModel: "fixture/transcribe", models: [{ ...base, id: "transcribe", api: "openai-audio-transcriptions",
    defaults: { language: "zh", prompt: "project terms" } }] };
  saveCapabilityModelsConfig({ capabilityModels: groups });
  type Tool = { name: string; execute: (id: string, params: Record<string, unknown>, signal: undefined, update: undefined, ctx: ExtensionContext) => Promise<unknown> };
  const tools = new Map<string, Tool>();
  const previousKinds = process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
  const ctx = { cwd: projectDir, modelRegistry: new ModelRegistry(await ModelRuntime.create({ modelsPath: null, authPath: join(testHome, "auth.json"), refreshOnCreate: false })),
    sessionManager: { getSessionId: () => "defaults-session", getLeafId: () => null } } as unknown as ExtensionContext;
  const images: Record<string, unknown>[] = [], speech: Record<string, unknown>[] = [], transcripts: Record<string, unknown>[] = [];
  let video: Record<string, unknown> | undefined;
  try {
    process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = "imageGeneration,videoGeneration,textToSpeech,speechToText";
    modelCapabilities({ on() {}, registerTool(tool: Tool) { tools.set(tool.name, tool); } } as unknown as ExtensionAPI);
    const run = (name: string, params: Record<string, unknown>) => tools.get(name)!.execute("defaults-test", params, undefined, undefined, ctx);
    await withFetch(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/images/generations")) {
        images.push(JSON.parse(String(init?.body)));
        return imageResponse();
      }
      if (url.endsWith("/audio/speech")) {
        speech.push(JSON.parse(String(init?.body)));
        return new Response(new Uint8Array(Buffer.from("fixture audio")), { headers: { "content-type": "audio/wav" } });
      }
      const form = init?.body as unknown as UndiciFormData;
      if (url.endsWith("/audio/transcriptions")) {
        transcripts.push({ language: form.get("language"), prompt: form.get("prompt") });
        return new Response(JSON.stringify({ text: "transcribed" }), { headers: { "content-type": "application/json" } });
      }
      assert.ok(url.endsWith("/videos"));
      video = { size: form.get("size"), seconds: form.get("seconds") };
      return new Response("fixture rejection after inspecting payload", { status: 400 });
    }, async () => {
      await run("image_generate", { prompt: "configured" });
      await run("image_generate", { prompt: "override", size: "1536x1024", quality: "high", format: "webp" });
      groups.imageGeneration.models[0]!.defaults = undefined;
      saveCapabilityModelsConfig({ capabilityModels: groups });
      await run("image_generate", { prompt: "upstream defaults" });
      await run("text_to_speech", { text: "configured" });
      await run("text_to_speech", { text: "override", voice: "another-voice", format: "mp3" });
      await run("speech_to_text", { audioPath: "input.wav" });
      await run("speech_to_text", { audioPath: "input.wav", language: "en", prompt: "other terms" });
      await assert.rejects(run("video_generate", { prompt: "portrait override", aspectRatio: "9:16" }), /fixture rejection after inspecting payload/);
    });
    assert.deepEqual(images.map(body => [body.size, body.quality, body.output_format]), [
      ["1024x1024", "low", "png"], ["1536x1024", "high", "webp"], [undefined, undefined, undefined]
    ]);
    assert.deepEqual(speech.map(body => [body.voice, body.response_format]), [["custom-voice", "wav"], ["another-voice", "mp3"]]);
    assert.deepEqual(transcripts, [{ language: "zh", prompt: "project terms" }, { language: "en", prompt: "other terms" }]);
    assert.deepEqual(video, { size: "720x1280", seconds: "8" });
  } finally {
    if (previousKinds === undefined) delete process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
    else process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = previousKinds;
  }
});

test("media tool completion stays synchronous only for quick results", async (t) => {
  await t.test("quick upstream errors are returned by the original tool call", async () => {
    const record = createMediaTaskRecord({
      status: "failed",
      phase: "upstream_rejected",
      upstreamState: "rejected",
      error: "upstream rejected the request"
    });
    let consumed = "";
    const registry = {
      consumeTerminal(taskId: string) {
        consumed = taskId;
        return record;
      },
      releaseDelivery() {
        assert.fail("quick results must not be released for asynchronous delivery");
      }
    } as unknown as MediaTaskRegistry;

    await assert.rejects(
      finishOrDetachMediaTask(registry, {
        record,
        duplicate: false,
        completion: Promise.resolve(record)
      }, "image", 5),
      /upstream rejected the request/
    );
    assert.equal(consumed, record.id);
  });

  await t.test("slow results detach and release exactly one completion delivery", async () => {
    const record = createMediaTaskRecord();
    let releases = 0;
    const registry = {
      releaseDelivery(taskId: string) {
        assert.equal(taskId, record.id);
        releases += 1;
      }
    } as unknown as MediaTaskRegistry;
    const completion = new Promise<MediaTaskRecord>(() => undefined);

    const result = await finishOrDetachMediaTask(registry, {
      record,
      duplicate: false,
      completion
    }, "image", 5) as { details: { async: boolean; duplicate: boolean }; terminate?: boolean };
    assert.equal(result.details.async, true);
    assert.equal(result.details.duplicate, false);
    assert.equal(result.terminate, true);
    assert.equal(releases, 1);
  });

  await t.test("a concurrent duplicate cannot release the primary quick-result hold", async () => {
    const record = createMediaTaskRecord();
    let releases = 0;
    const registry = {
      releaseDelivery() {
        releases += 1;
      }
    } as unknown as MediaTaskRegistry;

    const result = await finishOrDetachMediaTask(registry, {
      record,
      duplicate: true
    }, "image", 0) as { details: { async: boolean; duplicate: boolean }; terminate?: boolean };
    assert.equal(result.details.duplicate, true);
    assert.equal(result.terminate, true);
    assert.equal(releases, 0);
  });
});

test("media completion is confirmed on its originating branch and wakes one continuation", () => {
  const record = createMediaTaskRecord({
    anchorEntryId: "branch-anchor",
    status: "succeeded",
    phase: "completed",
    upstreamState: "completed",
    output: {
      filePath: "C:/test/Attachments/result.png",
      projectPath: "Attachments/result.png",
      mimeType: "image/png"
    }
  });
  const entries: Array<Record<string, unknown>> = [];
  const sends: Array<{ display?: boolean; options?: { triggerTurn?: boolean } }> = [];
  const pi = {
    sendMessage(message: { customType: string; display?: boolean; details?: unknown }, options?: { triggerTurn?: boolean }) {
      sends.push({ display: message.display, options });
      entries.push({
        id: `custom-${sends.length}`,
        type: "custom_message",
        customType: message.customType,
        details: message.details
      });
    }
  } as unknown as ExtensionAPI;
  const ctx = {
    isIdle: () => true,
    sessionManager: {
      getSessionId: () => record.sessionId,
      getEntries: () => entries,
      getBranch: () => entries
    }
  } as unknown as Parameters<typeof deliverMediaTaskMessage>[1];

  assert.equal(deliverMediaTaskMessage(pi, ctx, record), false);
  assert.equal(sends.length, 0);

  entries.push({ id: "branch-anchor", type: "message" });
  assert.equal(deliverMediaTaskMessage(pi, ctx, record), true);
  assert.deepEqual(sends, [
    { display: true, options: { triggerTurn: false } },
    { display: false, options: { triggerTurn: true } }
  ]);
  assert.equal(deliverMediaTaskMessage(pi, ctx, record), true);
  assert.equal(sends.length, 2);

  const unconfirmedPi = { sendMessage() {} } as unknown as ExtensionAPI;
  const secondRecord = { ...record, id: "media-unconfirmed" };
  assert.equal(deliverMediaTaskMessage(unconfirmedPi, ctx, secondRecord), false);
});

test("media status ends only while work is still running", () => {
  const running = mediaTaskActionToolResult(createMediaTaskRecord(), "status") as { terminate?: boolean };
  assert.equal(running.terminate, true);

  const succeeded = mediaTaskActionToolResult(createMediaTaskRecord({
    status: "succeeded",
    phase: "completed",
    upstreamState: "completed",
    output: {
      filePath: "C:/test/Attachments/result.png",
      projectPath: "Attachments/result.png",
      mimeType: "image/png"
    }
  }), "status") as { content: Array<{ text: string }>; terminate?: boolean };
  assert.equal(succeeded.terminate, undefined);
  assert.match(succeeded.content[0]?.text ?? "", /Attachments\/result\.png/);

  const cancelled = mediaTaskActionToolResult(createMediaTaskRecord({
    status: "cancelled",
    phase: "cancelled"
  }), "cancel") as { terminate?: boolean };
  assert.equal(cancelled.terminate, true);
});

test("OpenAI-compatible image requests use the endpoint required by their inputs", async (t) => {
  await t.test("reference images use multipart edits without a forced size", async () => {
    const resolved = createResolvedModel();
    await withFetch(async (input, init) => {
      assert.equal(String(input), "https://images.example.test/v1/images/edits");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key");
      assert.equal(new Headers(init?.headers).get("content-type"), null);
      assert.ok(init?.body instanceof UndiciFormData);

      const form = init.body;
      assert.equal(form.get("model"), "image-model");
      assert.equal(form.get("prompt"), "edit this image");
      assert.equal(form.get("n"), null);
      assert.equal(form.get("size"), null);
      assert.equal(form.getAll("image[]").length, 0);

      const image = form.get("image");
      assert.ok(image instanceof Blob);
      assert.equal(image.type, "image/png");
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), onePixelPng);
      return imageResponse();
    }, async () => {
      const result = await requestImage(resolved, {
        prompt: "edit this image",
        size: "",
        quality: "",
        inputImages: [`data:image/png;base64,${onePixelPng.toString("base64")}`]
      });
      assert.deepEqual(result.bytes, onePixelPng);
      assert.equal(result.mimeType, "image/png");
    });
  });

  await t.test("text-only prompts keep using the JSON generations endpoint", async () => {
    const resolved = createResolvedModel();
    await withFetch(async (input, init) => {
      assert.equal(String(input), "https://images.example.test/v1/images/generations");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.deepEqual(body, {
        model: "image-model",
        prompt: "create an image"
      });
      return imageResponse();
    }, async () => {
      const result = await requestImage(resolved, {
        prompt: "create an image",
        size: "",
        quality: "",
        inputImages: []
      });
      assert.deepEqual(result.bytes, onePixelPng);
    });
  });

  await t.test("explicit optional parameters are forwarded without adding other defaults", async () => {
    const resolved = createResolvedModel();
    await withFetch(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.deepEqual(body, {
        model: "image-model",
        prompt: "create a wide image",
        size: "1536x1024",
        quality: "high"
      });
      return imageResponse();
    }, async () => {
      await requestImage(resolved, {
        prompt: "create a wide image",
        size: "1536x1024",
        quality: "high",
        inputImages: []
      });
    });
  });

  await t.test("reference images require a model capability declaration", async () => {
    const resolved = createResolvedModel();
    resolved.model.input = ["text"];
    await assert.rejects(
      requestImage(resolved, {
        prompt: "edit this image",
        size: "",
        quality: "",
        inputImages: [`data:image/png;base64,${onePixelPng.toString("base64")}`]
      }),
      /当前模型未声明支持图片输入/
    );
  });
});

test("capability models use bounded defaults while preserving positive model overrides", () => {
  assert.equal(resolveCapabilityTimeoutMs("imageGeneration", null), 15 * 60_000);
  assert.equal(resolveCapabilityTimeoutMs("videoGeneration", undefined), 30 * 60_000);
  assert.equal(resolveCapabilityTimeoutMs("textToSpeech", null), 2 * 60_000);
  assert.equal(resolveCapabilityTimeoutMs("speechToText", null), 5 * 60_000);
  assert.equal(resolveCapabilityTimeoutMs("imageGeneration", 1_234_567), 1_234_567);
  assert.equal(resolveCapabilityTimeoutMs("imageGeneration", 0), 15 * 60_000);
});

test("capability requests bypass Undici's shorter built-in response timers", async () => {
  const resolved = createResolvedModel();
  let dispatcher: unknown;

  await withFetch(async (_input, init) => {
    dispatcher = (init as RequestInit & { dispatcher?: unknown } | undefined)?.dispatcher;
    return Response.json({ data: [{ b64_json: onePixelPng.toString("base64") }] });
  }, async () => {
    await requestImage(resolved, {
      prompt: "slow but valid image",
      size: "",
      quality: "",
      inputImages: []
    });
  });

  assert.ok(dispatcher);
});

test("capability HTTP runtime pairs a compatible fetch and dispatcher", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ data: [{ b64_json: onePixelPng.toString("base64") }] }));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const resolved = createResolvedModel();
    resolved.baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const result = await requestImage(resolved, {
      prompt: "local transport compatibility",
      size: "",
      quality: "",
      inputImages: []
    });
    assert.deepEqual(result.bytes, onePixelPng);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose());
    });
  }
});

test("image request timeout is explicit and never retries a paid generation", async () => {
  const resolved = createResolvedModel();
  resolved.timeoutMs = 20;
  let calls = 0;

  await withFetch(async (_input, init) => {
    calls += 1;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    });
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "slow image",
        size: "",
        quality: "",
        inputImages: []
      }),
      (error: unknown) => {
        assert.ok(error instanceof CapabilityRequestTimeoutError);
        assert.equal(error.code, "PIAGENTUI_CAPABILITY_REQUEST_TIMEOUT");
        assert.match(error.message, /上游任务可能仍在运行或计费/);
        return true;
      }
    );
  });

  assert.equal(calls, 1);
});

test("the explicit timeout remains active while the response body is streaming", async () => {
  const resolved = createResolvedModel();
  resolved.timeoutMs = 20;
  let calls = 0;

  await withFetch(async (_input, init) => {
    calls += 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const abort = () => controller.error(new DOMException("body read aborted", "AbortError"));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener("abort", abort, { once: true });
      }
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } });
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "slow response body",
        size: "",
        quality: "",
        inputImages: []
      }),
      (error: unknown) => {
        assert.ok(error instanceof CapabilityRequestTimeoutError);
        assert.match(error.message, /上游任务可能仍在运行或计费/);
        return true;
      }
    );
  });

  assert.equal(calls, 1);
});

test("user cancellation remains an abort instead of being reported as a local timeout", async () => {
  const resolved = createResolvedModel();
  const controller = new AbortController();
  controller.abort();

  await withFetch(async (_input, init) => {
    assert.equal(init?.signal?.aborted, true);
    throw new DOMException("This operation was aborted", "AbortError");
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "cancelled image",
        size: "",
        quality: "",
        inputImages: [],
        signal: controller.signal
      }),
      (error: unknown) => {
        assert.equal(error instanceof CapabilityRequestTimeoutError, false);
        assert.equal(error instanceof DOMException ? error.name : "", "AbortError");
        return true;
      }
    );
  });
});

test("transport failures expose the underlying cause and unknown upstream state", async () => {
  const resolved = createResolvedModel();
  const cause = Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });

  await withFetch(async () => {
    throw new TypeError("fetch failed", { cause });
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "ambiguous image",
        size: "",
        quality: "",
        inputImages: []
      }),
      (error: unknown) => {
        assert.ok(error instanceof CapabilityTransportError);
        assert.match(error.message, /Headers Timeout Error \(UND_ERR_HEADERS_TIMEOUT\)/);
        assert.match(error.message, /可能仍在运行或计费/);
        assert.match(error.message, /请勿自动重试/);
        return true;
      }
    );
  });
});

test("local request validation failures state that nothing was sent upstream", async () => {
  const resolved = createResolvedModel();
  const cause = Object.assign(new Error("invalid onRequestStart method"), { code: "UND_ERR_INVALID_ARG" });

  await withFetch(async () => {
    throw new TypeError("fetch failed", { cause });
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "invalid local transport",
        size: "",
        quality: "",
        inputImages: []
      }),
      (error: unknown) => {
        assert.ok(error instanceof CapabilityRequestSetupError);
        assert.match(error.message, /请求未发送/);
        assert.match(error.message, /上游未收到/);
        assert.match(error.message, /UND_ERR_INVALID_ARG/);
        return true;
      }
    );
  });
});

test("upstream image errors keep their original HTTP details", async () => {
  const resolved = createResolvedModel();
  let calls = 0;

  await withFetch(async () => {
    calls += 1;
    return Response.json({
      error: {
        message: "4K pixel count exceeds the upstream limit",
        type: "invalid_request_error",
        code: "invalid_size"
      }
    }, { status: 400 });
  }, async () => {
    await assert.rejects(
      requestImage(resolved, {
        prompt: "oversized image",
        size: "4096x2048",
        quality: "",
        inputImages: []
      }),
      /HTTP 400.*invalid_request_error.*invalid_size.*4K pixel count exceeds the upstream limit/
    );
  });

  assert.equal(calls, 1);
});

function createResolvedModel(): ResolvedCapabilityModel {
  return {
    key: "test/image-model",
    model: {
      id: "image-model",
      name: "Image Model",
      provider: "test",
      api: "openai-images",
      baseUrl: "",
      apiKey: "",
      authHeader: false,
      input: ["text", "image"],
      output: ["image"],
      dimensions: null,
      timeoutMs: null
    },
    baseUrl: "https://images.example.test/v1",
    apiKey: "test-key",
    timeoutMs: 5000
  };
}

function createMediaTaskRecord(overrides: Partial<MediaTaskRecord> = {}): MediaTaskRecord {
  const now = new Date().toISOString();
  return {
    id: "media-test",
    kind: "image",
    sessionId: "session-test",
    cwd: "C:/test",
    requestHash: "hash",
    model: "provider/image",
    status: "running",
    phase: "waiting_upstream",
    timeoutMs: 60_000,
    createdAt: now,
    startedAt: now,
    updatedAt: now,
    upstreamState: "unknown",
    delivery: "held",
    ...overrides
  };
}

function imageResponse(): Response {
  return Response.json({ data: [{ b64_json: onePixelPng.toString("base64") }] });
}

async function withFetch(
  mock: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>
): Promise<void> {
  setCapabilityFetchForTests(mock as typeof fetch);
  try {
    await run();
  } finally {
    setCapabilityFetchForTests(null);
  }
}
