import assert from "node:assert/strict";
import test from "node:test";
import { testProviderModel, type TestProviderModelInput } from "./model-config.ts";

test("model test uses the selected Chat Completions API and probes strict tools", async () => {
  let requestUrl = "";
  let requestBody: Record<string, unknown> = {};

  await withFetch(async (input, init) => {
    const request = new Request(input, init);
    requestUrl = request.url;
    requestBody = await request.json() as Record<string, unknown>;
    return new Response(chatCompletionStream(), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" }
    });
  }, async () => {
    const result = await testProviderModel(createInput({ strictTools: true }));
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.match(result.message, /严格工具请求/);
  });

  assert.equal(requestUrl, "https://models.example.test/v1/chat/completions");
  assert.equal(requestBody.model, "test-model");
  assert.equal(requestBody.stream, true);
  const tools = requestBody.tools as Array<{ function?: { name?: string; strict?: boolean } }>;
  assert.equal(tools[0]?.function?.name, "piagentui_model_test");
  assert.equal(tools[0]?.function?.strict, true);
});

test("model test sends Responses models to the Responses endpoint", async () => {
  let requestUrl = "";
  await withFetch(async (input, init) => {
    requestUrl = new Request(input, init).url;
    return Response.json({ error: { message: "responses test rejected" } }, { status: 400 });
  }, async () => {
    const result = await testProviderModel(createInput({ api: "openai-responses" }));
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.match(result.message, /responses test rejected/);
  });
  assert.equal(requestUrl, "https://models.example.test/v1/responses");
});

test("model test uses the selected Anthropic and Google adapters", async (t) => {
  await t.test("Anthropic Messages", async () => {
    let request: Request | undefined;
    await withFetch(async (input, init) => {
      request = new Request(input, init);
      return Response.json({ error: { message: "anthropic test rejected" } }, { status: 400 });
    }, async () => {
      const result = await testProviderModel(createInput({
        api: "anthropic-messages",
        baseUrl: "https://models.example.test"
      }));
      assert.equal(result.ok, false);
      assert.equal(result.status, 400, JSON.stringify(result));
    });
    assert.equal(request?.url, "https://models.example.test/v1/messages");
    assert.equal(request?.headers.get("x-api-key"), "test-key");
  });

  await t.test("Google Generative AI", async () => {
    let request: Request | undefined;
    await withFetch(async (input, init) => {
      request = new Request(input, init);
      return Response.json({
        error: { code: 400, status: "INVALID_ARGUMENT", message: "google test rejected" }
      }, { status: 400 });
    }, async () => {
      const result = await testProviderModel(createInput({ api: "google-generative-ai" }));
      assert.equal(result.ok, false);
      assert.equal(result.status, 400, JSON.stringify(result));
    });
    assert.match(request?.url ?? "", /\/v1\/models\/test-model:streamGenerateContent/);
    assert.equal(request?.headers.get("x-goog-api-key"), "test-key");
  });
});

function createInput(overrides: Partial<TestProviderModelInput> = {}): TestProviderModelInput {
  return {
    provider: "test-provider",
    baseUrl: "https://models.example.test/v1",
    apiKey: "test-key",
    modelId: "test-model",
    api: "openai-completions",
    authHeader: false,
    strictTools: false,
    developerRoleMode: "inherit",
    maxTokensField: "",
    sessionAffinityFormat: "",
    ...overrides
  };
}

async function withFetch(
  handler: typeof fetch,
  run: () => Promise<void>
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function chatCompletionStream(): string {
  return [
    'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}',
    "",
    'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
    "",
    "data: [DONE]",
    "",
    ""
  ].join("\n");
}
