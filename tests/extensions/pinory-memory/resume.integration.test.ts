import { identityFixture } from "./fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import memoryPlugin from "../../../resources/extensions/pinory-memory/index.ts";
import { writeFact } from "../../../resources/extensions/pinory-memory/store.ts";

test("real Pi replay preserves the default Responses prefix without repeating memory updates", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-memory-replay-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent"), sessionDir = join(root, "sessions");
  mkdirSync(cwd); mkdirSync(agentDir); mkdirSync(sessionDir);
  const data = { global: join(root, "global-data"), project: join(root, "project-data") };
  const previousHost = globalThis.__pinoryExtensionHostApi, previousFetch = globalThis.fetch;
  globalThis.__pinoryExtensionHostApi = { get: () => ({ ...identityFixture, data, ai: { capture: async () => {} },
    extensions: { readConfigState: () => ({ effective: { autoLearn: false, dream: false } }) } }) } as any;
  const requests: any[] = [], errors: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.url, "https://fixture.invalid/v1/responses");
    requests.push(await request.json());
    const id = `fixture-${requests.length}`, text = "OK";
    const events = [
      { type: "response.output_item.added", output_index: 0, item: { type: "message", id, role: "assistant", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
      { type: "response.completed", response: { id, model: "fixture", status: "completed",
        output: [{ type: "message", id, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
        usage: { input_tokens: 100, output_tokens: 1, total_tokens: 101, input_tokens_details: { cached_tokens: 0 } } } },
    ];
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } });
  };
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  try {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
    runtime.registerProvider("fixture", { api: "openai-responses", apiKey: "fixture", baseUrl: "https://fixture.invalid/v1",
      models: [{ id: "fixture", name: "Fixture", api: "openai-responses", reasoning: false, input: ["text"],
        contextWindow: 128000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
    const create = async (manager: SessionManager) => {
      const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime,
        settingsManager: SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false } }),
        resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
          extensionFactories: [memoryPlugin] } });
      const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("fixture", "fixture"), tools: [] });
      await session.bindExtensions({ onError: error => { errors.push(error); } }); return session;
    };
    const manager = SessionManager.create(cwd, sessionDir);
    await writeFact(data, "project", { action: "set", content: "Original fact" });
    session = await create(manager);
    const run = async (label: string, updates: number) => {
      const before = requests.length;
      await session!.prompt(label);
      assert.equal(requests.length, before + 1, "exactly one generation per round");
      assert.equal(session!.messages.at(-1)?.role, "assistant");
      assert.equal(JSON.stringify(requests.at(-1).input).split("Long-term facts changed.").length - 1, updates);
      assert.deepEqual(errors, []);
    };
    await run("Initial round", 0);
    await writeFact(data, "project", { action: "set", content: "Updated fact" });
    await run("Memory changed", 1);
    const file = manager.getSessionFile(); assert.ok(file);
    const reopen = async () => {
      await session!.dispose(); session = undefined;
      session = await create(SessionManager.open(file, sessionDir));
    };
    await reopen(); await run("Reopened after update", 1);
    await session.dispose(); session = undefined;
    await writeFact(data, "project", { action: "set", content: "Changed while closed" });
    session = await create(SessionManager.open(file, sessionDir));
    await run("Reopened with unseen memory", 2);
    await run("No further update", 2);
    await reopen(); await run("Reopened again", 2);
    for (let i = 1; i < requests.length; i++) {
      const before = requests[i - 1], after = requests[i];
      assert.deepEqual(after.input.slice(0, before.input.length), before.input, "saved history must remain an identical outbound prefix");
      assert.deepEqual(after.tools, before.tools);
      assert.equal(after.prompt_cache_key, before.prompt_cache_key);
    }
    assert.match(JSON.stringify(requests.at(-1).input), /Changed while closed/);
    assert.equal(JSON.stringify(requests.at(-1).input).split("<pinory_memory_snapshot>").length - 1, 1,
      "restoring the raw section must not add nested wrappers");
  } finally {
    await session?.dispose(); globalThis.fetch = previousFetch; globalThis.__pinoryExtensionHostApi = previousHost;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
