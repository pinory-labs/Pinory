import assert from "node:assert/strict";
import test from "node:test";
import { displayToolActivityName, groupAssistantDisplayBlocks, shouldBoundToolActivities, toolActivityStatus } from "./tool-activity.ts";
import type { ChatMessageBlock } from "./types.ts";

test("groups an alternating thinking and tool run into one chronological process", () => {
  const blocks: ChatMessageBlock[] = [
    { type: "text", text: "before" },
    { type: "thinking", thinking: "inspect" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "toolCall", toolCallId: "call-2", toolName: "write", input: {} },
    { type: "thinking", thinking: "verify" },
    { type: "toolCall", toolCallId: "call-3", toolName: "bash", input: {} },
    { type: "text", text: "after" },
    { type: "thinking", thinking: "finish" }
  ];

  const items = groupAssistantDisplayBlocks(blocks);
  assert.deepEqual(items.map((item) => [item.kind, item.key]), [
    ["block", "text:0"],
    ["processGroup", "process:thinking:1"],
    ["block", "text:6"],
    ["processGroup", "process:thinking:7"]
  ]);
  const process = items[1];
  assert.equal(process?.kind, "processGroup");
  assert.deepEqual(process?.kind === "processGroup" ? process.entries.map((entry) => entry.kind) : [], [
    "thinkingGroup",
    "toolGroup",
    "thinkingGroup",
    "toolGroup"
  ]);
  assert.deepEqual(
    process?.kind === "processGroup" && process.entries[1]?.kind === "toolGroup"
      ? process.entries[1].blocks.map((block) => block.toolCallId)
      : [],
    ["call-1", "call-2"]
  );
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

test("groups adjacent thinking chunks inside the process without moving them across tools", () => {
  const blocks: ChatMessageBlock[] = [
    { type: "thinking", thinking: "first" },
    { type: "thinking", thinking: "second" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "thinking", thinking: "third" }
  ];

  const items = groupAssistantDisplayBlocks(blocks);
  assert.deepEqual(items.map((item) => item.kind), ["processGroup"]);
  const entries = items[0]?.kind === "processGroup" ? items[0].entries : [];
  assert.deepEqual(entries.map((entry) => entry.kind), ["thinkingGroup", "toolGroup", "thinkingGroup"]);
  assert.deepEqual(entries[0]?.kind === "thinkingGroup" ? entries[0].blocks.map((block) => block.thinking) : [], [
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
  assert.deepEqual(groups.map((item) => {
    if (item.kind === "toolGroup") return item.blocks.map((block) => block.toolCallId);
    if (item.kind === "processGroup") {
      return item.entries.flatMap((entry) => entry.kind === "toolGroup" ? entry.blocks.map((block) => block.toolCallId) : []);
    }
    return [];
  }), [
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
