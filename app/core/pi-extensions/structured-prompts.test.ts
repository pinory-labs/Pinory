import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { projectSessionDir } from "../paths.ts";
import { addProject, deleteProject } from "../project-store.ts";
import { inProjectAgent } from "../project-agents.ts";
import { closeAgentStates } from "../agent-state.ts";
import turnPlan from "./turn-plan/index.ts";

test("all host prompt contributors preserve old messages as tools and memory change, including after compaction", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-structured-"));
  process.env.PINORY_HOME = root;
  const { installExtensionHostApi } = await import("../extension-host-api.ts"); installExtensionHostApi();
  const { default: capabilities } = await import("./model-capabilities/index.ts");
  const { default: memory } = await import("../../../resources/extensions/pinory-memory/index.ts");
  const { writeFact } = await import("../../../resources/extensions/pinory-memory/store.ts");
  const { getPinoryHostApi } = await import("../../../resources/extension-runtime/pinory-host.ts");
  const cwd = join(root, "project"), agentDir = join(root, ".pi"); mkdirSync(cwd); mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { enabled: true, config: { autoLearn: false, dream: false } } } } }));
  const project = addProject(cwd);
  await inProjectAgent(cwd, undefined, async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), refreshOnCreate: false });
  const faux = fauxProvider({ provider: "fixture", tokensPerSecond: 1000000 }); runtime.registerNativeProvider(faux.provider);
  const snapshots: any[][] = [];
  const settingsManager = SettingsManager.inMemory({ cacheWarming: "off", compaction: { enabled: false, keepRecentTokens: 1 } });
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
      extensionFactories: [turnPlan, pi => capabilities(pi, ["imageGeneration", "textToSpeech"]), memory] } });
  const manager = SessionManager.create(cwd, projectSessionDir(cwd));
  manager.appendMessage({ role: "user", content: "Seed test history.", timestamp: 1 });
  manager.appendMessage(fauxAssistantMessage("Seed acknowledged."));
  const api = getPinoryHostApi("pinory-memory", cwd);
  // This native-session fixture has no RPC registry. Capture registration is covered
  // by the real RPC harness; keep the actual memory hook/storage here.
  const registry = globalThis.__pinoryExtensionHostApi!;
  const originalGet = registry.get;
  registry.get = options => {
    const api = originalGet(options);
    return { ...api, ai: { ...api.ai, capture: async () => {} } };
  };
  await writeFact(api.data, "project", { action: "add", content: "Original durable fact." });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: faux.getModel() });
  try {
    const errors: unknown[] = [];
    await session.bindExtensions({ onError: error => { errors.push(error); } });
    const response = (context: any) => { snapshots.push(structuredClone(context.messages)); return fauxAssistantMessage("OK"); };
    faux.setResponses([response, response, response, fauxAssistantMessage("A concise summary of verified facts."), response]);
    session.setActiveToolsByName(["turn_plan", "memory", "image_generate"]);
    assert.ok(session.getActiveToolNames().includes("image_generate"));
    await session.prompt("First turn " + "Synthetic facts. ".repeat(200));
    session.setActiveToolsByName(["turn_plan", "memory", "text_to_speech"]);
    await session.prompt("Second turn.");
    assert.deepEqual(snapshots[1]!.slice(0, snapshots[0]!.length), snapshots[0]);
    await writeFact(api.data, "project", { action: "add", content: "New durable fact." });
    await session.prompt("Third turn.");
    assert.deepEqual(errors, []);
    assert.deepEqual(snapshots[2]!.slice(0, snapshots[1]!.length), snapshots[1]);
    const systems = snapshots[2]!.filter(message => message.role === "system");
    assert.ok(systems.length >= 2);
    assert.ok(JSON.stringify(snapshots[2]).includes("New durable fact"));
    const compaction = await session.compact();
    assert.ok(compaction.summary);
    await session.prompt("After summary.");
    assert.ok(JSON.stringify(snapshots.at(-1)).includes("New durable fact"));
    assert.ok(!session.systemPrompt.includes("forceSystemPrompt"));
  } finally { registry.get = originalGet; session.dispose(); closeAgentStates(); deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
});
