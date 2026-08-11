import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeModelCost,
  normalizeDeveloperRoleMode,
  normalizeMaxTokensField,
  normalizeSessionAffinityFormat,
  normalizeThinkingCompatFormat,
  normalizeThinkingLevelMap,
  readUiModelCost,
  resolveModelStrictToolSupport
} from "./model-config.ts";

test("round-trips model token pricing and keeps unset pricing empty", () => {
  assert.deepEqual(readUiModelCost({
    input: 1.25,
    output: 5,
    cacheRead: 0.125,
    cacheWrite: 2,
    tiers: [{ inputTokensAbove: 272000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 3 }]
  }), {
    input: 1.25,
    output: 5,
    cacheRead: 0.125,
    cacheWrite: 2
  });
  assert.deepEqual(normalizeModelCost({ input: 1.25, output: 5, cacheRead: 0.125, cacheWrite: 2 }), {
    input: 1.25,
    output: 5,
    cacheRead: 0.125,
    cacheWrite: 2
  });
  assert.equal(normalizeModelCost({ input: null, output: null, cacheRead: null, cacheWrite: null }), undefined);
});

test("normalizes the current Pi model compatibility contract", () => {
  assert.equal(normalizeThinkingCompatFormat("chat-template"), "chat-template");
  assert.equal(normalizeThinkingCompatFormat("ant-ling"), "ant-ling");
  assert.equal(normalizeThinkingCompatFormat("unknown"), "");
  assert.equal(normalizeDeveloperRoleMode("unsupported"), "unsupported");
  assert.equal(normalizeDeveloperRoleMode("unknown"), "inherit");
  assert.equal(normalizeMaxTokensField("max_completion_tokens"), "max_completion_tokens");
  assert.equal(normalizeSessionAffinityFormat("openai-nosession"), "openai-nosession");
  assert.equal(normalizeSessionAffinityFormat("unknown"), "");
});

test("enables strict tools only through an explicit model or provider capability", () => {
  assert.equal(resolveModelStrictToolSupport("openai-responses", undefined, undefined), false);
  assert.equal(resolveModelStrictToolSupport("openai-completions", undefined, { supportsStrictMode: false }), false);
  assert.equal(resolveModelStrictToolSupport("google-generative-ai", undefined, { supportsStrictMode: true }), true);
  assert.equal(resolveModelStrictToolSupport("openai-responses", { supportsStrictMode: true }, { supportsStrictMode: false }), true);
  assert.equal(resolveModelStrictToolSupport("openai-responses", { supportsStrictMode: false }, { supportsStrictMode: true }), false);
  assert.equal(resolveModelStrictToolSupport("anthropic-messages", undefined, { supportsStrictTools: true }), true);
  assert.equal(resolveModelStrictToolSupport("anthropic-messages", { supportsStrictTools: false }, { supportsStrictTools: true }), false);
  assert.equal(resolveModelStrictToolSupport("anthropic-messages", { supportsStrictMode: true }, undefined), false);
});

test("keeps max as a distinct thinking map entry", () => {
  assert.deepEqual(normalizeThinkingLevelMap({
    high: "high",
    xhigh: "xhigh",
    max: "max",
    minimal: null,
    unknown: "ignored",
    medium: 3
  }), {
    high: "high",
    xhigh: "xhigh",
    max: "max",
    minimal: null
  });
});
