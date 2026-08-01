import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeDeveloperRoleMode,
  normalizeMaxTokensField,
  normalizeSessionAffinityFormat,
  normalizeThinkingCompatFormat,
  normalizeThinkingLevelMap
} from "./model-config.ts";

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
