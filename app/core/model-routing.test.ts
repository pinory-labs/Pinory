import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRuntime, VirtualModelDefinition } from "@earendil-works/pi-coding-agent";
import { registerConfiguredVirtualModels } from "./model-routing.ts";

test("routing uses tokens and actual tool records, pins continuations, and only classifies unmatched user turns", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-routing-"));
  try {
    mkdirSync(join(root, ".pi"));
    writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({ pinory: { modelRouting: { enabled: true,
      virtualModels: [{ provider: "fixture", id: "auto", name: "Auto", default: { provider: "fixture", modelId: "small" }, rules: [
        { when: "has_tools", provider: "fixture", modelId: "large" }, { when: "long_context", minTokens: 1000, provider: "fixture", modelId: "large" } ] }],
      classifier: { enabled: true, provider: "fixture", modelId: "classifier", trueTarget: { provider: "fixture", modelId: "large" }, falseTarget: { provider: "fixture", modelId: "small" } }
    } } }));
    let route!: VirtualModelDefinition["route"], classifications = 0;
    const signal = new AbortController().signal;
    const getModel = (provider: string, id: string) => ({ provider, id, api: "openai-completions" });
    const runtime = { getModel, registerVirtualModel(definition: VirtualModelDefinition) { route = definition.route; },
      getModelOfType: () => ({}), classify: async (_model: unknown, _context: unknown, options: { signal: AbortSignal }) => {
        assert.equal(options.signal, signal); classifications++;
        return { stopReason: "stop", answers: { route: { type: "bool", probability: .1 } }, usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: .01 } } };
      } } as unknown as ModelRuntime;
    registerConfiguredVirtualModels(runtime, root);
    const base: any = { model: getModel("fixture", "auto"), thinkingLevel: "off", reason: "user", signal };
    assert.equal((await route({ ...base, messages: [{ role: "user", content: "x".repeat(8000), timestamp: 1 }] })).model.id, "large");
    assert.equal((await route({ ...base, messages: [{ role: "toolResult", toolName: "read", toolCallId: "id", content: [], timestamp: 1 }] })).model.id, "large");
    assert.equal(classifications, 0);
    const selected = await route({ ...base, messages: Array.from({ length: 20 }, () => ({ role: "user", content: "x", timestamp: 1 })) });
    assert.equal(selected.model.id, "small"); assert.equal(classifications, 1);
    for (const reason of ["continuation", "retry", "direct"]) {
      const next = await route({ ...base, messages: [], reason, state: selected.state, previous: { model: getModel("fixture", "large") } });
      assert.equal(next.model.id, "large");
    }
    assert.equal(classifications, 1);
    assert.equal((selected.state as any).classifierUsage.input, 10);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
