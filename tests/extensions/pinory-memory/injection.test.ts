import { identityFixture } from "./fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import memoryPlugin from "../../../resources/extensions/pinory-memory/index.ts";
import { writeFact } from "../../../resources/extensions/pinory-memory/store.ts";

test("frozen injection keeps its prefix, bounds update messages and refreshes on compaction", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-inject-"));
  const previous = globalThis.__pinoryExtensionHostApi;
  t.after(async () => { globalThis.__pinoryExtensionHostApi = previous; await rm(base, { recursive: true, force: true }); });
  const data = { global: join(base, "global"), project: join(base, "project") };
  const host = { ...identityFixture, data, ai: { capture: async () => {} }, extensions: { readConfigState: () => ({ effective: {} }) } };
  globalThis.__pinoryExtensionHostApi = { get: () => host } as any;
  const hooks = new Map<string, Function>(), tools = new Map<string, any>();
  memoryPlugin({ on: (event: string, callback: Function) => hooks.set(event, callback), registerTool: (tool: any) => tools.set(tool.name, tool), registerCommand: () => {} } as any);
  const ctx = { cwd: base, sessionManager: { getSessionId: () => "one", buildSessionProjection: () => ({ messages: [] }) } } as any;
  await mkdir(data.global, { recursive: true });
  await writeFile(join(data.global, "USER.md"), "Unwanted personal profile");
  await writeFact(data, "global", { action: "set", content: "- Shared environment fact" });
  await writeFact(data, "project", { action: "set", content: "- Original project fact" });
  await hooks.get("session_start")!({}, ctx);
  const start = async () => {
    const event = { systemPromptOptions: { sections: { host: "Original instructions from AGENTS.md" } } };
    const result = await hooks.get("before_agent_start")!(event, ctx);
    return { ...result, systemPrompt: Object.values(event.systemPromptOptions.sections).join("\n") };
  };
  const first = await start();
  assert.match(first.systemPrompt, /AGENTS\.md rules always take priority/);
  assert.doesNotMatch(first.systemPrompt, /Unwanted personal profile/);
  assert.equal(first.message, undefined);
  await writeFact(data, "project", { action: "set", content: "- Updated project fact" });
  const updated = await start();
  assert.equal(updated.systemPrompt, first.systemPrompt);
  assert.match(updated.message.content, /Updated project fact/);
  assert.equal((await start()).message, undefined);
  await writeFile(join(data.global, "MEMORY.md"), "- Complete environment fact\n" + "huge".repeat(50_000));
  const oversized = await start();
  assert.ok(oversized.message.content.length < 3000);
  assert.match(oversized.message.content, /"truncated":true/);
  assert.doesNotMatch(oversized.message.content, /huge/);
  await hooks.get("session_compact")!({}, ctx);
  const compacted = await start();
  assert.match(compacted.systemPrompt, /Updated project fact/);
  assert.doesNotMatch(compacted.systemPrompt, /Original project fact|huge/);
  assert.notEqual(compacted.systemPrompt, first.systemPrompt);
  assert.equal(compacted.message, undefined);
  const read = await tools.get("memory").execute("read", { action: "read", scope: "global" }, undefined, undefined, ctx);
  assert.ok(read.content[0].text.length < 2000);
  const parsed = JSON.parse(read.content[0].text);
  assert.deepEqual(Object.keys(parsed), ["global"]);
  assert.equal(parsed.global.truncated, true);
  assert.equal(parsed.global.overLimit, true);
  assert.doesNotMatch(JSON.stringify(tools.get("memory").parameters), /"const":"user"/);
});

test("resume and branch changes restore the injected snapshot and only append unseen memory updates", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-resume-"));
  const previous = globalThis.__pinoryExtensionHostApi;
  t.after(async () => { globalThis.__pinoryExtensionHostApi = previous; await rm(base, { recursive: true, force: true }); });
  const data = { global: join(base, "global"), project: join(base, "project") };
  globalThis.__pinoryExtensionHostApi = { get: () => ({ ...identityFixture, data, ai: { capture: async () => {} }, extensions: { readConfigState: () => ({ effective: {} }) } }) } as any;
  let messages: any[] = [];
  const ctx = { cwd: base, sessionManager: { getSessionId: () => "one", buildSessionProjection: () => ({ messages }) } } as any;
  const load = () => {
    const hooks = new Map<string, Function>();
    memoryPlugin({ on: (event: string, callback: Function) => hooks.set(event, callback), registerTool: () => {}, registerCommand: () => {} } as any);
    return hooks;
  };
  const start = async (hooks: Map<string, Function>) => {
    const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
    const result = await hooks.get("before_agent_start")!(event, ctx);
    return { sections: event.systemPromptOptions.sections, message: result.message };
  };
  await writeFact(data, "project", { action: "set", content: "Original fact" });
  let hooks = load(); await hooks.get("session_start")!({}, ctx);
  const first = await start(hooks);
  messages.push({ role: "system", content: "", sections: Object.fromEntries(
    Object.entries(first.sections).map(([name, content]) => [name, `<${name}>\n${content}\n</${name}>`])
  ) });
  await writeFact(data, "project", { action: "set", content: "Updated fact" });
  const update = await start(hooks);
  messages.push({ role: "custom", ...update.message });
  const updatedBranch = messages.slice();
  await hooks.get("session_shutdown")!({}, ctx);
  hooks = load(); await hooks.get("session_start")!({}, ctx);
  const resumed = await start(hooks);
  assert.deepEqual(resumed.sections, first.sections, "reload must not rewrite the original system snapshot");
  assert.equal(resumed.message, undefined, "an update already in the active branch must not be injected again");

  messages = messages.slice(0, 1);
  await hooks.get("session_tree")!({}, ctx);
  const branch = await start(hooks);
  assert.deepEqual(branch.sections, first.sections);
  assert.match(branch.message.content, /Updated fact/, "a branch without the update must receive current facts");
  messages = updatedBranch;
  await hooks.get("session_tree")!({}, ctx);
  assert.equal((await start(hooks)).message, undefined);

  await writeFact(data, "project", { action: "set", content: "Changed while closed" });
  hooks = load(); await hooks.get("session_start")!({}, ctx);
  const closed = await start(hooks);
  assert.deepEqual(closed.sections, first.sections);
  assert.match(closed.message.content, /Changed while closed/);
  assert.equal((await start(hooks)).message, undefined);
  await hooks.get("session_compact")!({}, ctx);
  const compacted = await start(hooks);
  assert.match(compacted.sections.pinory_memory_snapshot!, /Changed while closed/);
  assert.equal(compacted.message, undefined);
});
