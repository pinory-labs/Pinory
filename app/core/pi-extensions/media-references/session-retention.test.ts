import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelRuntime, SettingsManager, SessionManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import media from "./index.ts";

test("real Pi retains an image prefix over four requests including closing and reopening the session", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-pi-media-")), agentDir = join(cwd, "agent"), sessionDir = join(cwd, "sessions");
  mkdirSync(agentDir); mkdirSync(sessionDir);
  const requests: any[] = [], originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    return new Response("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 1, total_tokens: 101 } }) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("media-fixture", { api: "openai-completions", apiKey: "fixture", models: [{ id: "fixture", name: "Fixture",
    api: "openai-completions", reasoning: false, input: ["text", "image"], contextWindow: 100000, maxTokens: 1024,
    baseUrl: "https://fixture.invalid/v1", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  const create = async (manager: SessionManager) => {
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime,
      settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: "off" }),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [media] } });
    const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("media-fixture", "fixture"), thinkingLevel: "off", tools: [] });
    await session.bindExtensions({}); return session;
  };
  const manager = SessionManager.create(cwd, sessionDir);
  let session: Awaited<ReturnType<typeof create>> | undefined;
  try {
    session = await create(manager);
    // Valid PNG, checked by Pi's native image processor before extension hooks.
    await session.prompt("Look at this image; reply OK.", { images: [{ type: "image", mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC" }] });
    await session.prompt("Reply OK again.");
    const file = manager.getSessionFile(); assert.ok(file);
    await session.dispose(); session = undefined;
    session = await create(SessionManager.open(file, sessionDir));
    await session.prompt("Reopened; reply OK."); await session.prompt("Last round; reply OK.");
    assert.equal(requests.length, 4);
    const first = JSON.stringify(requests[0].messages.find((m: any) => m.role === "user"));
    for (const request of requests) {
      const user = request.messages.find((m: any) => m.role === "user");
      assert.equal(user.content.filter((b: any) => b.type === "image_url").length, 1);
      assert.equal(JSON.stringify(user), first);
    }
  } finally { await session?.dispose(); globalThis.fetch = originalFetch; rmSync(cwd, { recursive: true, force: true }); }
});
