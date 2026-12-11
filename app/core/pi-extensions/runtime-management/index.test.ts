import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import runtimeManagement from "./index.ts";

test("runtime management exposes one stable allowlist-only tool", () => {
  const tools: Array<{ name: string; label: string; description: string; parameters: unknown }> = [];
  const pi = { registerTool(tool: (typeof tools)[number]) { tools.push(tool); } } as unknown as ExtensionAPI;
  runtimeManagement(pi);
  runtimeManagement(pi);
  assert.equal(tools.length, 2);
  assert.equal(
    JSON.stringify([tools[0]!.name, tools[0]!.label, tools[0]!.description, tools[0]!.parameters]),
    JSON.stringify([tools[1]!.name, tools[1]!.label, tools[1]!.description, tools[1]!.parameters])
  );
  assert.equal(tools[0]!.name, "manage_runtime");
  assert.equal(tools[0]!.label, "管理运行环境");
  assert.match(tools[0]!.description, /never supply URLs, host paths or target platforms/i);
});
