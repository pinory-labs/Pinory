import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import modelCapabilities, { requestImage, type ResolvedCapabilityModel } from "./index.ts";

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
  const tools: PromptTool[] = [];
  const pi = {
    on(name: string, handler: BeforeAgentStartHandler) {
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
    assert.equal(tools.some((tool) => tool.promptSnippet || tool.promptGuidelines), false);
    assert.equal(tools.every((tool) => JSON.stringify(tool.constrainedSampling) === JSON.stringify({ type: "json_schema", strict: "prefer" })), true);
    assert.equal(handlers.length, 1);

    const result = await handlers[0]?.({
      systemPrompt: "base",
      systemPromptOptions: { selectedTools: ["image_generate"] }
    }) as { systemPrompt?: string } | undefined;
    assert.equal(
      result?.systemPrompt,
      "base\n\nCapability tools:\n- Use `image_generate` to create or edit images; pass image-to-image references in `inputImagePaths`."
    );
  } finally {
    if (previousKinds === undefined) delete process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS;
    else process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS = previousKinds;
  }
});

test("OpenAI-compatible image requests use the endpoint required by their inputs", async (t) => {
  await t.test("reference images use multipart edits without a forced size", async () => {
    const resolved = createResolvedModel();
    await withFetch(async (input, init) => {
      assert.equal(String(input), "https://images.example.test/v1/images/edits");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key");
      assert.equal(new Headers(init?.headers).get("content-type"), null);
      assert.ok(init?.body instanceof FormData);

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
      imageResponseMode: "auto",
      videoCreateEndpointMode: "auto",
      speechFormatMode: "auto",
      transcriptionFormatMode: "auto",
      input: ["text", "image"],
      output: ["image"],
      dimensions: null,
      timeoutMs: null,
      maxInputImages: null,
      maxInputBytes: null,
      maxInputImageSide: null,
      maxInputImagePixels: null
    },
    baseUrl: "https://images.example.test/v1",
    apiKey: "test-key",
    timeoutMs: 5000
  };
}

function imageResponse(): Response {
  return Response.json({ data: [{ b64_json: onePixelPng.toString("base64") }] });
}

async function withFetch(
  mock: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}
