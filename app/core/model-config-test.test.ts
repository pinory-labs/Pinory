import assert from "node:assert/strict";
import test from "node:test";
import { testProviderModel, type TestProviderModelInput } from "./model-connection-probe.ts";

test("model test uses the selected Chat Completions API and probes strict tools", async () => {
  let requestUrl = "";
  let requestBody: Record<string, unknown> = {};

  await withFetch(async (input, init) => {
    const request = new Request(input, init);
    requestUrl = request.url;
    requestBody = await request.json() as Record<string, unknown>;
    return new Response(chatCompletionStream(true), {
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
  assert.equal(requestBody.max_tokens ?? requestBody.max_completion_tokens, 512);
  const tools = requestBody.tools as Array<{ function?: { name?: string; strict?: boolean } }>;
  assert.equal(tools[0]?.function?.name, "pinory_model_test");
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
    assert.equal(request?.url, "https://models.example.test/v1/messages?beta=true");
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

test('an accepted request without a valid tool call does not pass a tool test', async () => {
  await withFetch(async () => new Response(chatCompletionStream(), { headers: { 'content-type': 'text/event-stream' } }), async () => {
    const result = await testProviderModel(createInput({ testKind: 'tools' }));
    assert.equal(result.ok, false);
    assert.equal(result.testKind, 'tools');
    assert.match(result.message, /没有返回符合测试要求/);
  });
});

test('Google tool probes allow reasoning before the call and distinguish truncation from missing arguments', async () => {
  let requests = 0;
  await withFetch(async (input, init) => {
    requests++;
    const body = await new Request(input, init).json();
    assert.equal(body.generationConfig.maxOutputTokens, 512);
    assert.equal(body.tools[0].functionDeclarations[0].name, 'pinory_model_test');
    const chunk = { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'MAX_TOKENS' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }, async () => {
    const result = await testProviderModel(createInput({ api: 'google-generative-ai', testKind: 'tools' }));
    assert.equal(result.ok, false);
    assert.match(result.message, /截断.*512.*无法判断/);
    assert.equal(requests, 1);
  });
});

test('generation testing remains separate from strict tool configuration', async () => {
  let body: Record<string, unknown> = {};
  await withFetch(async (input, init) => {
    body = await new Request(input, init).json();
    return new Response(chatCompletionStream(), { headers: { 'content-type': 'text/event-stream' } });
  }, async () => {
    const result = await testProviderModel(createInput({ strictTools: true, testKind: 'generation' }));
    assert.equal(result.ok, true);
    assert.equal(result.testKind, 'generation');
    assert.equal(body.tools, undefined);
    assert.equal(body.max_tokens ?? body.max_completion_tokens, 8);
  });
});

function chatCompletionStream(toolCall = false): string {
  return [
    'data: ' + JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0,
      delta: toolCall ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-fixture', type: 'function', function: { name: 'pinory_model_test', arguments: '{"value":"ok"}' } }] } : { role: 'assistant', content: 'ok' }, finish_reason: null }] }),
    "",
    'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
    "",
    "data: [DONE]",
    "",
    ""
  ].join("\n");
}
