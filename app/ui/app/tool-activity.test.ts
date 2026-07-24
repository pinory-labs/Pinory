import assert from "node:assert/strict";
import test from "node:test";
import { displayToolActivityName, groupAssistantDisplayBlocks, shouldBoundToolActivities, toolActivityStatus } from "./tool-activity.ts";
import type { ChatMessageBlock } from "./types.ts";

test("groups only adjacent tool calls and keeps stable group keys", () => {
  const blocks: ChatMessageBlock[] = [
    { type: "text", text: "before" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "toolCall", toolCallId: "call-2", toolName: "write", input: {} },
    { type: "text", text: "after" },
    { type: "toolCall", toolCallId: "call-3", toolName: "bash", input: {} }
  ];

  const items = groupAssistantDisplayBlocks(blocks);
  assert.deepEqual(items.map((item) => [item.kind, item.key]), [
    ["block", "text:0"],
    ["toolGroup", "tools:call-1"],
    ["block", "text:3"],
    ["toolGroup", "tools:call-3"]
  ]);
});

test("bounds three or more collapsed tool rows", () => {
  assert.equal(shouldBoundToolActivities(2, false), false);
  assert.equal(shouldBoundToolActivities(3, false), true);
  assert.equal(shouldBoundToolActivities(8, true), false);
});

test("keeps successful tools visually quiet while preserving exceptional states", () => {
  assert.equal(toolActivityStatus("ok", false), "");
  assert.equal(toolActivityStatus("MCP client timed out after 30s", true), "超时");
  assert.equal(toolActivityStatus("MCP tool cancelled", true), "已取消");
  assert.equal(toolActivityStatus("command failed", true), "失败");
});

test("groups adjacent thinking chunks without moving them across tools", () => {
  const blocks: ChatMessageBlock[] = [
    { type: "thinking", thinking: "first" },
    { type: "thinking", thinking: "second" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "thinking", thinking: "third" }
  ];

  const items = groupAssistantDisplayBlocks(blocks);
  assert.deepEqual(items.map((item) => item.kind), ["thinkingGroup", "toolGroup", "thinkingGroup"]);
  assert.deepEqual(items[0]?.kind === "thinkingGroup" ? items[0].blocks.map((block) => block.thinking) : [], [
    "first",
    "second"
  ]);
});

test("keeps interactive and generated media tools outside bounded runs", () => {
  const blocks: ChatMessageBlock[] = [
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "toolCall", toolCallId: "call-2", toolName: "image_generate", input: {} },
    { type: "toolCall", toolCallId: "call-3", toolName: "write", input: {} }
  ];

  const groups = groupAssistantDisplayBlocks(blocks);
  assert.deepEqual(groups.map((item) => item.kind === "toolGroup" ? item.blocks.map((block) => block.toolCallId) : []), [
    ["call-1"],
    ["call-2"],
    ["call-3"]
  ]);
});

test("uses concise Chinese labels for common tools and preserves plugin names", () => {
  assert.equal(displayToolActivityName("read"), "读取文件");
  assert.equal(displayToolActivityName("bash"), "执行命令");
  assert.equal(displayToolActivityName("mcp__browser__inspect"), "mcp__browser__inspect");
});
