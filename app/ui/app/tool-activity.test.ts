import assert from "node:assert/strict";
import test from "node:test";
import { assistantConversationPartCount, assistantFinalReplyBlocks, assistantFinalReplyIndex, buildAssistantTurnProcessLayout, displayToolActivityName, groupAssistantDisplayBlocks, liveToolPreview, shouldBoundToolActivities, shouldShowAssistantReplyDivider, toolActivityPreview, toolActivityStatus, type ToolActivityItem } from "./tool-activity.ts";
import type { ChatMessageBlock } from "./types.ts";
import { collaborationActivity } from "./tool-activity.ts";

test("delegation references come from the original tool call without copying worker history", () => {
  const block = { type: "toolCall" as const, toolName: "collaborate", toolCallId: "call", input: { action: "dispatch", assignments: [{ key: "a", agentId: "reviewer", instruction: "核对" }] } };
  const before = structuredClone(block);
  assert.deepEqual(collaborationActivity(block, '{"taskId":"task"}'), { callId: "call", taskId: "task", agentIds: ["reviewer"], keys: ["a"], instruction: "核对" });
  assert.deepEqual(block, before);
  assert.equal(collaborationActivity({ ...block, input: { action: "list" } }), undefined);
  assert.equal(collaborationActivity({ ...block, toolName: "other" }), undefined);
  assert.equal(collaborationActivity(block, "permission error")?.taskId, undefined);
});

test("extracts readable previews from structured tool arguments during execution", () => {
  assert.equal(toolActivityPreview({ arguments: { command: "git status" } }), "git status");
  assert.equal(toolActivityPreview({ command: { text: "ls -la" } }), "ls -la");
  assert.equal(toolActivityPreview({ files: [{ path: "app/main.ts" }, { path: "app/styles.css" }] }), "app/main.ts; app/styles.css");
  assert.equal(toolActivityPreview({ code: "const x = 1;\n return x;" }), "const x = 1; return x;");
  assert.equal(toolActivityPreview({ command: null, query: "search terms" }), "search terms");
});

test("keeps incomplete tool previews empty and bounds long arguments", () => {
  for (const input of [undefined, null, {}, { command: {} }, { count: 12, enabled: true }]) {
    assert.equal(toolActivityPreview(input), "");
  }
  assert.equal(toolActivityPreview({ command: "x".repeat(150) }), `${"x".repeat(120)}...`);
});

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
  assert.equal(toolActivityStatus("MCP client timed out after 30s", true), "Timed out");
  assert.equal(toolActivityStatus("MCP tool cancelled", true), "Cancelled");
  assert.equal(toolActivityStatus("command failed", true), "Failed");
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

test("uses default-language labels for common tools and preserves plugin names", () => {
  assert.equal(displayToolActivityName("read"), "Read files");
  assert.equal(displayToolActivityName("bash"), "Run command");
  assert.equal(displayToolActivityName("mcp__browser__inspect"), "mcp__browser__inspect");
});

test("marks only the first block after the last process item as the final reply", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "先说明正在处理" },
    { type: "thinking", thinking: "检查" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "text", text: "处理完成" },
    { type: "image", source: { type: "url", url: "/image.png" } }
  ]);

  assert.deepEqual(items.map((_, index) => shouldShowAssistantReplyDivider(items, index)), [false, false, true, false]);
});

test("prefers an explicit Responses phase when separating commentary from the final reply", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "先说明处理进度", phase: "commentary" },
    { type: "text", text: "正式结果", phase: "final_answer" },
    { type: "image", source: { type: "url", url: "/image.png" } }
  ]);

  assert.deepEqual(items.map((_, index) => shouldShowAssistantReplyDivider(items, index)), [false, true, false]);
});

test("finds one fold boundary without regrouping the existing process items", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "progress", phase: "commentary" },
    { type: "thinking", thinking: "inspect" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "text", text: "done", phase: "final_answer" }
  ]);
  const originalKeys = items.map((item) => item.key);

  assert.equal(assistantFinalReplyIndex(items), 2);
  assert.deepEqual(items.map((item) => item.key), originalKeys);
  assert.deepEqual(items.map((item) => item.kind), ["block", "processGroup", "block"]);
});

test("a summary-only group does not move a reply boundary or renumber a tool disclosure", () => {
  const summary = { type: "compaction" as const, message: { id: "compaction-1", role: "system" as const, text: "", compaction: {} } };
  const tool = { type: "toolCall" as const, toolCallId: "read", toolName: "read", input: {} };
  const answer = { type: "text" as const, text: "Done.", phase: "final_answer" as const };
  const trailing = groupAssistantDisplayBlocks([tool, answer, summary]);
  assert.equal(assistantFinalReplyIndex(trailing), 1);
  assert.deepEqual(assistantFinalReplyBlocks(trailing), [answer]);

  const intro = { type: "text" as const, text: "Before.", phase: "commentary" as const };
  const without = buildAssistantTurnProcessLayout([{ messageId: "row", items: groupAssistantDisplayBlocks([intro, tool, answer]) }]);
  const withSummary = buildAssistantTurnProcessLayout([{ messageId: "row", items: groupAssistantDisplayBlocks([summary, intro, tool, answer]) }]);
  assert.equal(without.disclosureKeysByMessageId.get("row")?.[1], withSummary.disclosureKeysByMessageId.get("row")?.[2]);
});

test("keeps an early final phase inside the process when later tool work continues", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "premature result", phase: "final_answer" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "text", text: "actual result" }
  ]);

  assert.equal(assistantFinalReplyIndex(items), 2);
});

test("finds one process boundary across all assistant messages in a turn", () => {
  const firstItems = groupAssistantDisplayBlocks([
    { type: "text", text: "planning", phase: "commentary" },
    { type: "thinking", thinking: "inspect" }
  ]);
  const secondItems = groupAssistantDisplayBlocks([
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "text", text: "still working", phase: "commentary" }
  ]);
  const finalItems = groupAssistantDisplayBlocks([
    { type: "text", text: "finished", phase: "final_answer" },
    { type: "image", source: { type: "url", url: "/result.png" } }
  ]);
  const layout = buildAssistantTurnProcessLayout([
    { messageId: "assistant-1", items: firstItems },
    { messageId: "assistant-2", items: secondItems },
    { messageId: "assistant-3", items: finalItems }
  ]);

  assert.equal(layout.firstMessageId, "assistant-1");
  assert.equal(layout.finalIndex, firstItems.length + secondItems.length);
  assert.deepEqual(layout.itemIndexesByMessageId.get("assistant-1"), [0, 1]);
  assert.deepEqual(layout.itemIndexesByMessageId.get("assistant-2"), [2, 3]);
  assert.deepEqual(layout.itemIndexesByMessageId.get("assistant-3"), [4, 5]);
  assert.deepEqual(layout.latestTool, { messageId: "assistant-2", itemKey: "process:tools:call-1", entryKey: "tools:call-1" });
});

test("the newest tool group replaces the preview without reopening earlier process groups", () => {
  const tool = (id: string, name = "read") => ({ type: "toolCall" as const, toolCallId: id, toolName: name, input: {} });
  const entries = [{ messageId: "assistant-1", items: groupAssistantDisplayBlocks([tool("older"),
    { type: "thinking", thinking: "continue" }, tool("latest"), { type: "thinking", thinking: "wait" }]) }];
  assert.deepEqual(buildAssistantTurnProcessLayout(entries).latestTool,
    { messageId: "assistant-1", itemKey: "process:tools:older", entryKey: "tools:latest" });
  entries.push({ messageId: "assistant-2", items: groupAssistantDisplayBlocks([tool("standalone", "ask_user")]) });
  assert.deepEqual(buildAssistantTurnProcessLayout(entries).latestTool,
    { messageId: "assistant-2", itemKey: "tools:standalone", entryKey: null });
});

test("the collapsed process shows running tools or the latest result, not a growing history", () => {
  const item = (id: string, state: ToolActivityItem["state"]): ToolActivityItem => ({
    id, state, title: "Read", preview: id, status: state, input: "{}", result: "", hasResult: false,
    resultEmpty: false, expanded: false
  });
  const done = item("first", "completed"), running = item("second", "running"), parallel = item("third", "running");
  const queued = item("fourth", "waiting"), failed = item("fourth", "failed");
  assert.deepEqual(liveToolPreview([done, running, parallel, queued]), [running, parallel]);
  assert.deepEqual(liveToolPreview([done, failed]), [failed]);
  assert.deepEqual(liveToolPreview([]), []);
});

test("copies the complete final answer across all visible blocks and excludes process details", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "Checking now", phase: "commentary" },
    { type: "thinking", thinking: "private reasoning" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
    { type: "text", text: "Final answer, part one", phase: "final_answer" },
    { type: "code", code: "const answer = 42;", language: "ts" },
    { type: "text", text: "Final answer, part two" }
  ]);

  assert.deepEqual(assistantFinalReplyBlocks(items), [
    { type: "text", text: "Final answer, part one", phase: "final_answer" },
    { type: "code", code: "const answer = 42;", language: "ts" },
    { type: "text", text: "Final answer, part two" }
  ]);
  assert.equal(assistantConversationPartCount(items), 5);
});

test("counts a folded run of many tool calls as one visible conversation part", () => {
  const items = groupAssistantDisplayBlocks([
    ...Array.from({ length: 50 }, (_, index) => ({
      type: "toolCall" as const,
      toolCallId: `call-${index}`,
      toolName: "read",
      input: { path: `file-${index}.ts` }
    })),
    { type: "text", text: "Done" }
  ]);

  assert.equal(items[0]?.kind, "processGroup");
  assert.equal(assistantConversationPartCount(items), 2);
});

test("copies multiple ordinary answer paragraphs when no tool process exists", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "First paragraph" },
    { type: "text", text: "Second paragraph" }
  ]);

  assert.deepEqual(assistantFinalReplyBlocks(items), [
    { type: "text", text: "First paragraph" },
    { type: "text", text: "Second paragraph" }
  ]);
});

test("skips tagged progress text when the final answer has no explicit phase", () => {
  const items = groupAssistantDisplayBlocks([
    { type: "text", text: "Checking the result", phase: "commentary" },
    { type: "text", text: "Here is the complete answer." }
  ]);

  assert.deepEqual(assistantFinalReplyBlocks(items), [
    { type: "text", text: "Here is the complete answer." }
  ]);
});
