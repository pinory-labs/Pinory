import assert from "node:assert/strict";
import { test } from "node:test";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { createAssistantMessageEventStream, normalizeContext, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { createCountCache, createInputBudgetStream, installInputBudgetPolicy } from "./input-budget.ts";
import type { AgentSessionLike } from "./pi-types.ts";
import { inputCountingStatuses } from "./input-counting-status.ts";
import { sdkHttpCount } from "./provider-input-count.ts";

const context = normalizeContext({ systemPrompt: "Keep this system instruction.", messages: [{ role: "user", content: "hello", timestamp: 1 }] });
function model(api = "openai-responses"): Model<string> {
  return { id: "fixture", provider: "budget-test", name: "Fixture", api, baseUrl: "https://counter.invalid/v1", reasoning: false,
    input: ["text", "image"], contextWindow: 1_000_000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}
async function mockNetwork<T>(counter: (body: Record<string, any>, url: string) => number | Response, run: (calls: Request[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push(request);
    const body = JSON.parse(await request.clone().text());
    if (/input_tokens|count_tokens|countTokens/.test(request.url)) {
      const count = counter(body, request.url);
      return count instanceof Response ? count : Response.json(/countTokens/.test(request.url) ? { totalTokens: count } : { input_tokens: count });
    }
    // Reaching generation is the assertion of these tests; no real model runs.
    return Response.json({ error: { message: "fixture generation end" } }, { status: 400 });
  };
  try { return await run(calls); } finally { globalThis.fetch = original; }
}
const generations = (calls: Request[]) => calls.filter(r => !/input_tokens|count_tokens|countTokens/.test(r.url));
const options = { apiKey: "fixture-key", maxTokens: 1024, maxRetries: 0, sessionId: "stable-session" };

test("temporary counting failures back off, recover, and stay isolated by endpoint", async () => {
  let now = 0, calls = 0, failed = true;
  const count = createCountCache(() => now);
  const request = (id = "first") => ({ model: { ...model(), id }, payload: { value: now }, countInputTokens: async () => {
    calls++; if (failed) throw Object.assign(new Error("timeout"), { status: 500 }); return 123;
  } });
  await assert.rejects(count(request()));
  await assert.rejects(count(request())); assert.equal(calls, 1);
  failed = false;
  assert.equal(await count(request("other")), 123); assert.equal(calls, 2);
  now = 5001; assert.equal(await count(request()), 123); assert.equal(calls, 3);
  assert.equal(await count(request()), 123); assert.equal(calls, 3);
  const abort = () => ({ ...request("cancelled"), countInputTokens: async () => { calls++; throw new DOMException("cancelled", "AbortError"); } });
  await assert.rejects(count(abort()), { name: "AbortError" });
  await assert.rejects(count(abort()), { name: "AbortError" }); assert.equal(calls, 5);
});

test("a blank budget bypasses counting even when the model has a context window", async () => {
  await mockNetwork(() => { assert.fail("no extra count for defaults"); }, async calls => {
    const session = { agent: { streamFunction: streamSimple } } as unknown as AgentSessionLike;
    installInputBudgetPolicy(session, {} as any);
    await (await session.agent.streamFunction(model(), context, options)).result();
    assert.equal(calls.length, 1);
  });
});

test("cache retention none on an ordinary request does not suppress budget recovery", async () => {
  let compacted = false;
  await mockNetwork(() => compacted ? 1000 : 272001, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
      compact: async () => { compacted = true; }, rebuild: () => normalizeContext({ messages: [{ role: 'user', content: 'After compaction', timestamp: 2 }] }) });
    await (await stream(model(), context, { ...options, cacheRetention: "none" })).result();
    assert.equal(compacted, true);
    assert.equal(generations(calls).length, 1);
  });
});

test("272000 is checked against supplier input including cache; 272001 compacts before any generation", async () => {
  for (const tokens of [271999, 272000, 272001]) {
    let compactions = 0;
    let rebuilt = false;
    await mockNetwork(() => rebuilt ? 1000 : tokens, async calls => {
      const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
        compact: async () => { compactions++; if (tokens <= 272000) throw new Error("No older history"); rebuilt = true; },
        rebuild: () => normalizeContext({ messages: [{ role: "user", content: "compacted", timestamp: 2 }] }) });
      await (await stream(model(), context, options)).result();
      assert.equal(compactions, tokens > 272000 ? 1 : 0);
      assert.equal(generations(calls).length, 1);
      if (tokens > 272000) {
        const body = JSON.parse(await generations(calls)[0]!.clone().text());
        assert.match(JSON.stringify(body.input), /compacted/);
      }
    });
  }
});

test("a retained oversized tail escalates once and rechecks before generation", async () => {
  for (const recovered of [false, true]) {
    const phases: boolean[] = [];
    await mockNetwork(() => recovered && phases.length === 2 ? 1000 : 724983, async calls => {
      const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
        compact: async (_signal, _model, summarizeAll) => { phases.push(summarizeAll ?? false); },
        rebuild: () => normalizeContext({ messages: [{ role: "user", content: "checkpoint " + phases.length, timestamp: phases.length }] }) });
      if (recovered) await (await stream(model(), context, options)).result();
      else await assert.rejects(() => Promise.resolve(stream(model(), context, options)), /INPUT_BUDGET_EXCEEDED/);
      assert.deepEqual(phases, [false, true]);
      assert.equal(generations(calls).length, recovered ? 1 : 0);
    });
  }
});

test("failed, disabled or cancelled compaction cannot send an oversized generation", async () => {
  for (const reason of ["总结失败", "自动总结已关闭", "Compaction cancelled"]) {
    await mockNetwork(() => 272001, async calls => {
      const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
        compact: async () => { throw new Error(reason); }, rebuild: () => context });
      await assert.rejects(async () => stream(model(), context, options), new RegExp(reason));
      assert.equal(generations(calls).length, 0);
    });
  }
});

test("recovery and manual summaries bypass the chat price ceiling but respect physical limits", async () => {
  await mockNetwork(() => 724983, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
      compact: async () => { assert.fail("recursive compaction"); }, rebuild: () => context });
    await (await stream(model(), context, { ...options, requestPurpose: "summary" })).result();
    assert.equal(generations(calls).length, 1);
  });
  await mockNetwork(() => 1_000_001, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
      compact: async () => { assert.fail("recursive compaction"); }, rebuild: () => context });
    await assert.rejects(async () => stream(model(), context, { ...options, requestPurpose: "summary" }), /INPUT_BUDGET_EXCEEDED/);
    assert.equal(generations(calls).length, 0);
  });
  await mockNetwork(() => 19000, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 20000 }),
      compact: async () => { throw new Error("physical limit"); }, rebuild: () => context });
    await assert.rejects(async () => stream(model(), context, { ...options, maxTokens: 2048 }), /physical limit/);
    assert.equal(generations(calls).length, 0);
  });
});

test("physical budget uses max_completion_tokens from the final request", async () => {
  await mockNetwork(() => 11000, async () => {
    let compacted = false;
    const assistant: AssistantMessage = { role: "assistant", api: "openai-responses", provider: "fixture", model: "fixture", content: [{ type: "text", text: "ok" }],
      stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 1 };
    const stream = createInputBudgetStream(async (requestModel, _context, requestOptions) => {
      await requestOptions?.onPayload?.({ model: requestModel.id, input: [], max_completion_tokens: 512 }, requestModel);
      await requestOptions?.fetch?.("https://fixture.invalid/v1/responses", { method: "POST", headers: { authorization: "Bearer fixture-key", "content-type": "application/json" },
        body: JSON.stringify({ model: requestModel.id, input: [], max_completion_tokens: 512 }) });
      const result = createAssistantMessageEventStream();
      result.push({ type: "start", partial: assistant });
      result.push({ type: "done", reason: "stop", message: assistant });
      result.end();
      return result;
    }, { budget: () => ({ input: 272_000, physical: 12_000 }), compact: async () => { compacted = true; }, rebuild: () => context });
    await (await stream(model(), context, options)).result();
    assert.equal(compacted, false, "11,000 input + 512 output fits a 12,000-token context");
  });
});

test("OpenAI counts the transformed full payload with the generation client's headers, without changing cache keys", async () => {
  await mockNetwork((body) => {
    assert.match(JSON.stringify(body), /Extra instruction/);
    assert.ok(body.input);
    assert.equal(body.max_output_tokens, undefined);
    assert.equal(body.prompt_cache_key, undefined);
    return 1000;
  }, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    const requestOptions = { ...options, headers: { "x-counter-test": "same" }, onPayload: (p: unknown) => ({ ...(p as object), instructions: "Extra instruction", prompt_cache_key: "unchanged-cache-key" }) };
    await (await stream(model(), context, requestOptions)).result();
    await (await stream(model(), context, requestOptions)).result();
    assert.equal(calls.filter(r => /input_tokens/.test(r.url)).length, 1);
    for (const request of calls) {
      assert.equal(request.headers.get("authorization"), "Bearer fixture-key");
      assert.equal(request.headers.get("x-counter-test"), "same");
    }
    for (const request of generations(calls)) assert.equal(JSON.parse(await request.clone().text()).prompt_cache_key, "unchanged-cache-key");
  });
});

test("four consecutive turns preserve vanilla Pi generation bytes and cache routing", async () => {
  await mockNetwork(() => 1000, async calls => {
    const guarded = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }),
      compact: async () => { assert.fail("these inputs fit"); }, rebuild: () => context });
    for (const stream of [streamSimple, guarded]) {
      for (let turn = 1; turn <= 4; turn++) {
        const transcript = normalizeContext({ systemPrompt: "Stable system instruction ".repeat(100),
          messages: Array.from({ length: turn }, (_, index) => ({ role: "user" as const, content: `Question ${index}`, timestamp: index + 1 })) });
        await (await stream(model(), transcript, options)).result();
      }
    }
    const requests = generations(calls);
    assert.equal(requests.length, 8);
    assert.equal(calls.length - requests.length, 4, "only the four distinct counts are added");
    for (let turn = 0; turn < 4; turn++) {
      assert.equal(requests[turn + 4]!.url, requests[turn]!.url);
      assert.equal(await requests[turn + 4]!.clone().text(), await requests[turn]!.clone().text());
      for (const header of ["authorization", "session_id", "x-session-id", "x-client-request-id"])
        assert.equal(requests[turn + 4]!.headers.get(header), requests[turn]!.headers.get(header));
    }
  });
});

test("Claude uses its own SDK count endpoint with system and tools", async () => {
  const claudeContext = normalizeContext({ systemPrompt: "System detail", tools: [{ name: "lookup", description: "look up", parameters: { type: "object", properties: {} } }],
    messages: [{ role: "user", content: "hello", timestamp: 1 }] });
  await mockNetwork(body => {
    assert.ok(body.system);
    assert.equal(body.tools[0].name, "lookup");
    assert.equal(body.stream, undefined);
    assert.equal(body.max_tokens, undefined);
    return 1234;
  }, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    await (await stream(model("anthropic-messages"), claudeContext, {
      ...options, headers: { "anthropic-beta": "fixture-feature-2026-10-26" }
    })).result();
    assert.ok(calls[0]!.url.includes("messages/count_tokens"));
    assert.equal(calls[0]!.headers.get("x-api-key"), "fixture-key");
    assert.equal(new URL(calls[0]!.url).pathname, new URL(generations(calls)[0]!.url).pathname + "/count_tokens");
    assert.ok(calls[0]!.headers.get("anthropic-beta")?.split(",").includes("fixture-feature-2026-10-26"));
    assert.equal(generations(calls).length, 1);
  });
});

test("SDK counters preserve proxy prefixes, query routing and header-owned auth", async () => {
  for (const api of ["openai-responses", "anthropic-messages"]) {
    await mockNetwork(() => 123, async calls => {
      const path = api === "openai-responses" ? "/proxy/v1/responses" : "/proxy/v1/messages";
      const body = { model: "fixture", input: [], messages: [] };
      const request = new Request(`https://counter.invalid${path}?route=fixture`, { method: "POST", body: JSON.stringify(body),
        headers: { authorization: "Bearer fixture-header-token", "content-type": "application/json", "content-length": "999999" } });
      assert.equal(await sdkHttpCount(request, body, model(api), globalThis.fetch), 123);
      assert.equal(calls.length, 1);
      assert.equal(new URL(calls[0]!.url).pathname, path + (api === "openai-responses" ? "/input_tokens" : "/count_tokens"));
      assert.equal(new URL(calls[0]!.url).searchParams.get("route"), "fixture");
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer fixture-header-token");
      assert.notEqual(calls[0]!.headers.get("content-length"), "999999");
    });
  }
});

test("Gemini uses its SDK count endpoint when the full input can be represented", async () => {
  const plain = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });
  await mockNetwork(() => 100, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => plain });
    await (await stream(model("google-generative-ai"), plain, options)).result();
    assert.ok(calls[0]!.url.includes("countTokens"));
    assert.equal(generations(calls).length, 1);
    assert.equal(inputCountingStatuses()["budget-test\0fixture"]?.source, "sdk");
  });
});

test("Gemini system/tool inputs fall back when this SDK cannot count them completely", async () => {
  await mockNetwork(() => { assert.fail("must not request an incomplete count"); }, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    await (await stream(model("google-generative-ai"), context, options)).result();
    assert.equal(calls.length, 1);
    assert.equal(inputCountingStatuses()["budget-test\0fixture"]?.source, "estimate");
  });
});

test("unsupported counting falls back without a foreground error and is visible in settings", async () => {
  await mockNetwork(() => Response.json({ error: { message: "not found" } }, { status: 404 }), async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    await (await stream(model(), context, options)).result();
    await (await stream(model(), context, options)).result();
    assert.equal(calls.filter(r => /input_tokens/.test(r.url)).length, 1);
    assert.equal(generations(calls).length, 2);
    assert.equal(inputCountingStatuses()["budget-test\0fixture"]?.source, "estimate");
  });
});

test("fallback uses Pi's image estimate instead of counting Base64 transport as text", async () => {
  const imageContext = normalizeContext({ messages: [{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "a".repeat(100000) }], timestamp: 1 }] });
  for (const api of ["openai-responses", "anthropic-messages"]) {
    await mockNetwork(() => Response.json({ error: { message: "not found" } }, { status: 404 }), async calls => {
      const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 10000, physical: 128000 }),
        compact: async () => { assert.fail("image transport bytes are not text tokens"); }, rebuild: () => imageContext });
      await (await stream(model(api), imageContext, options)).result();
      assert.equal(generations(calls).length, 1);
    });
  }
});

test("chat completions use default estimation when the SDK has no count API", async () => {
  await mockNetwork(() => { assert.fail("no invented count endpoint"); }, async calls => {
    const stream = createInputBudgetStream(streamSimple, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    await (await stream(model("openai-completions"), context, options)).result();
    assert.equal(calls.length, 1);
    assert.equal(inputCountingStatuses()["budget-test\0fixture"]?.source, "estimate");
  });
});

test("counting returns the stream before generation has completed", { timeout: 5000 }, async () => {
  await mockNetwork(() => 10, async () => {
    const upstream = createAssistantMessageEventStream();
    const message: AssistantMessage = { role: "assistant", api: "openai-responses", provider: "fixture", model: "fixture", content: [{ type: "text", text: "first" }], stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 1 };
    const stream = createInputBudgetStream(async (requestModel, _ctx, opts) => {
      await opts?.onPayload?.({ model: requestModel.id, input: [], max_output_tokens: 100 }, requestModel);
      await opts?.fetch?.("https://fixture.invalid/v1/responses", { method: "POST", headers: { authorization: "Bearer fixture-key", "content-type": "application/json" },
        body: JSON.stringify({ model: requestModel.id, input: [], max_output_tokens: 100 }) });
      upstream.push({ type: "text_delta", contentIndex: 0, delta: "first", partial: message });
      return upstream;
    }, { budget: () => ({ input: 272000, physical: 1_000_000 }), compact: async () => {}, rebuild: () => context });
    const result = await stream(model(), context, options);
    let done = false;
    void result.result().then(() => { done = true; });
    const first = await result[Symbol.asyncIterator]().next();
    assert.equal(first.value?.type, "text_delta");
    assert.equal(done, false);
    upstream.push({ type: "done", reason: "stop", message });
    await result.result();
  });
});
