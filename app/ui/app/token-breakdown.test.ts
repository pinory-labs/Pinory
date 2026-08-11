import assert from "node:assert/strict";
import test from "node:test";
import { estimateTokenBreakdown } from "./token-breakdown.ts";
import type { ChatMessage } from "./types.ts";

const message = (role: ChatMessage["role"], extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: role,
  role,
  text: "",
  ...extra
});

test("keeps local token categories mutually exclusive", () => {
  const result = estimateTokenBreakdown({
    systemPrompt: "system prompt",
    tools: [{ name: "read", description: "read files", active: true, schemaTokens: 12 }],
    messages: [
      message("user", { text: "<skill name=\"browser\">Use browser_launch.</skill>Continue this task." }),
      message("assistant", {
        blocks: [
          { type: "thinking", thinking: "inspect" },
          { type: "toolCall", toolCallId: "call-1", toolName: "read", input: { path: "a.txt" } },
          { type: "text", text: "done" }
        ]
      }),
      message("tool", { text: "file contents" })
    ]
  });

  assert.ok(result.systemPrompt > 0);
  assert.equal(result.toolSchemas, 12);
  assert.ok(result.skills > 0);
  assert.ok(result.thinking > 0);
  assert.ok(result.recentHistory > 0);
  assert.ok(result.toolResults > 0);
  assert.equal(result.total, result.systemPrompt + result.skills + result.toolSchemas + result.recentHistory + result.toolResults + result.thinking + result.attachments);
});

test("does not count inactive schemas and counts attachment content separately", () => {
  const result = estimateTokenBreakdown({
    tools: [
      { name: "active", description: "", active: true, schemaTokens: 8 },
      { name: "inactive", description: "", active: false, schemaTokens: 400 }
    ],
    messages: [message("user", {
      blocks: [{ type: "attachment", name: "report.md", path: "Attachments/report.md" }]
    })],
    attachments: [{ id: "a", name: "draft.txt", path: "Attachments/draft.txt", mimeType: "text/plain", textContent: "hello" }]
  });

  assert.equal(result.toolSchemas, 8);
  assert.ok(result.attachments > 0);
  assert.equal(result.recentHistory, 0);
});
