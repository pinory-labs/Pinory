import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseTurnPlanResult } from "../../../shared/turn-plan.ts";
import turnPlanExtension, { normalizeTurnPlanItems, projectTurnPlanContext } from "./index.ts";

type Handler = (event: Record<string, unknown>) => unknown | Promise<unknown>;
type RegisteredTool = {
  name: string;
  promptGuidelines?: string[];
  constrainedSampling?: unknown;
  execute: (id: string, params: { items?: unknown[] }) => Promise<unknown>;
};

test("normalizes the current-turn plan without allowing multiple active steps", () => {
  const items = normalizeTurnPlanItems([
    { id: "inspect", title: " Inspect the code ", status: "in_progress" },
    { id: "inspect", title: "Change the code", status: "in_progress" },
    { title: "Verify", status: "completed" },
    ...Array.from({ length: 8 }, (_, index) => ({ title: `Extra ${index}` }))
  ]);

  assert.equal(items.length, 8);
  assert.equal(items.filter((item) => item.status === "in_progress").length, 1);
  assert.equal(items[0]?.title, "Inspect the code");
  assert.equal(items[1]?.id, "inspect-2");
  assert.equal(items[1]?.status, "pending");
});

test("keeps a session-local plan through low-level runs and clears it when the request settles", async () => {
  const handlers = new Map<string, Handler[]>();
  const tools: RegisteredTool[] = [];
  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerTool(tool: RegisteredTool) {
      tools.push(tool);
    }
  } as unknown as ExtensionAPI;
  turnPlanExtension(pi);

  const tool = tools.find((item) => item.name === "turn_plan");
  assert.ok(tool);
  assert.equal(tool.promptGuidelines, undefined);
  assert.deepEqual(tool.constrainedSampling, { type: "json_schema", strict: "prefer" });
  const prompt = await handlers.get("before_agent_start")?.[0]?.({
    type: "before_agent_start",
    systemPrompt: "base",
    systemPromptOptions: { selectedTools: ["turn_plan"] }
  }) as { systemPrompt?: string } | undefined;
  assert.match(prompt?.systemPrompt ?? "", /^base\n\nUse `turn_plan` only when requested or work has 3\+ meaningful steps;/);
  const updated = await tool.execute("plan-1", {
    items: [
      { id: "inspect", title: "Inspect", status: "in_progress" },
      { id: "verify", title: "Verify", status: "pending" }
    ]
  });
  assert.deepEqual(parseTurnPlanResult(updated)?.items.map((item) => item.id), ["inspect", "verify"]);

  await emit(handlers, "agent_start");
  const retained = await tool.execute("plan-retry", {});
  assert.deepEqual(parseTurnPlanResult(retained)?.items.map((item) => item.id), ["inspect", "verify"]);

  await emit(handlers, "agent_settled");
  const reset = await tool.execute("plan-2", {});
  assert.deepEqual(parseTurnPlanResult(reset)?.items, []);
});

test("keeps only the latest active plan pair in model context", () => {
  const messages = [
    assistantPlanCall("old"),
    planResult("old"),
    assistantPlanCall("latest"),
    planResult("latest"),
    { role: "assistant", content: [{ type: "text", text: "continue" }] }
  ];

  const active = projectTurnPlanContext(messages, true);
  assert.deepEqual(active.map(messageKey), ["call:latest", "result:latest", "text"]);
  const inactive = projectTurnPlanContext(messages, false);
  assert.deepEqual(inactive.map(messageKey), ["text"]);
});

function assistantPlanCall(id: string) {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "turn_plan", arguments: {} }]
  };
}

function planResult(id: string) {
  return { role: "toolResult", toolName: "turn_plan", toolCallId: id, content: [] };
}

function messageKey(message: Record<string, unknown>): string {
  if (message.role === "toolResult") return `result:${message.toolCallId}`;
  const content = Array.isArray(message.content) ? message.content[0] : undefined;
  if (isRecord(content) && content.type === "toolCall") return `call:${content.id}`;
  return "text";
}

async function emit(handlers: Map<string, Handler[]>, name: string): Promise<void> {
  for (const handler of handlers.get(name) ?? []) await handler({ type: name });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
