import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelRuntime, SettingsManager, SessionManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import { encodePngRgba, readImageMetadataFromHeader } from "rastermill";
import { isolatedEnvironment } from "../../../../tests/verification/context.mjs";
import media from "./index.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

test("Pi preserves the request prefix across tool use and a cold reopen without copying images", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-pi-media-")), agentDir = join(cwd, "agent"), sessionDir = join(cwd, "sessions");
  mkdirSync(agentDir); mkdirSync(sessionDir); mkdirSync(join(cwd, "Attachments"));
  Object.assign(process.env, isolatedEnvironment(cwd));
  const { createProjectFilesystemTools } = await import("../../security/project-files.ts");
  const { writeProjectRuntimeSettings } = await import("../../project-settings.ts");
  const { installPreparedPromptImagePolicy, prepareProjectPromptImages, sendWithPreparedPromptImages } = await import("../../prompt-image-input.ts");
  const { clearSecurityRuntime } = await import("../../security/runtime.ts");
  const { flushSecurityAuditLogs } = await import("../../security/audit.ts");
  const { closeControlPlane } = await import("../../control-plane/index.ts");
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const requests: any[] = [], originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    const tool = requests.length === 1;
    const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: "read-fixture", type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "Attachments/original.png" }) } }] }
      : { role: "assistant", content: "OK" };
    return new Response("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 1, total_tokens: 101 } }) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("media-fixture", { api: "openai-completions", apiKey: "fixture", models: [{ id: "fixture", name: "Fixture",
    api: "openai-completions", reasoning: false, input: ["text", "image"], contextWindow: 100000, maxTokens: 1024,
    inputLimits: { images: { resize: { maxWidth: 1500, maxHeight: 1400 } } },
    baseUrl: "https://fixture.invalid/v1", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  const create = async (manager: SessionManager) => {
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: "off" });
    installPreparedPromptImagePolicy(settingsManager);
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime,
      settingsManager,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [media] } });
    const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("media-fixture", "fixture"), thinkingLevel: "off",
      tools: ["read"], customTools: createProjectFilesystemTools({ projectDir: cwd, sessionId: manager.getSessionId() }).filter(tool => tool.name === "read") });
    await session.bindExtensions({}); return session;
  };
  const manager = SessionManager.create(cwd, sessionDir);
  let session: Awaited<ReturnType<typeof create>> | undefined;
  try {
    const large = encodePngRgba(Buffer.alloc(1600 * 1000 * 4, 255), 1600, 1000);
    writeFileSync(join(cwd, "Attachments", "large.png"), large);
    writeFileSync(join(cwd, "Attachments", "original.png"), Buffer.from(png, "base64"));
    const prompt = 'Compare these two files, then call read.\n<file name="Attachments/large.png">参考图</file>\n<file name="Attachments/original.png">参考图</file>';
    session = await create(manager);
    const automatic = await prepareProjectPromptImages(cwd, prompt, session.model);
    assert.equal(readImageMetadataFromHeader(Buffer.from(automatic.images[0]!.data, "base64"))?.width, 1500);
    assert.equal(automatic.images[1]!.data, png, "automatic keeps the original when it fits the model");
    const active = session;
    await sendWithPreparedPromptImages(session.settingsManager, automatic, options => active.prompt(prompt, options));
    await session.prompt("Reply OK again.");
    const file = manager.getSessionFile(); assert.ok(file);
    await session.dispose(); session = undefined;
    session = await create(SessionManager.open(file, sessionDir));
    await session.prompt("Reopened; reply OK.");
    assert.equal(requests.length, 4);
    const userContent = (request: any) => request.messages.find((m: any) => m.role === "user").content;
    for (const request of requests) assert.deepEqual(userContent(request), userContent(requests[0]));
    const images = (content: any[]) => content.filter(block => block.type === "image_url").map(block => String(block.image_url.url));
    const urls = images(userContent(requests[0]));
    assert.equal(urls.length, 2);
    assert.ok(urls[1]!.endsWith(png), "an image already within model limits is unchanged");
    assert.ok(urls[0]!.endsWith(automatic.images[0]!.data), "the model received the resized image byte for byte");
    assert.doesNotMatch(JSON.stringify(userContent(requests[0])), /图片见原文件|pinoryImage|临时图片/);
    for (const request of requests) {
      const allImages = request.messages.flatMap((message: any) => Array.isArray(message.content) ? images(message.content) : []);
      assert.deepEqual(allImages, urls, "reading an image already in the prefix does not send it again");
    }
    const toolPrefix = (request: any) => request.messages.slice(0, request.messages.findIndex((m: any, i: number) => i > 1 && m.role === "assistant" && !m.tool_calls));
    for (const request of requests.slice(2)) assert.deepEqual(toolPrefix(request), toolPrefix(requests[2]));
    const recorded = readFileSync(file, "utf8");
    assert.match(recorded, /"recipe":\{"originalDigest"/);
    assert.match(recorded, /"role":"toolResult".*"pinoryImage":\{.*"source":\{"path":"Attachments\/original.png"/);
    assert.equal(recorded.includes(png), false);
    assert.equal(existsSync(join(cwd, ".pi", "media-cache")), false);
    assert.equal(existsSync(join(cwd, ".pi", "tmp")), false);
  } finally {
    await session?.dispose(); globalThis.fetch = originalFetch;
    clearSecurityRuntime(cwd);
    await flushSecurityAuditLogs();
    closeControlPlane();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});
