import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

export function installRuntimeProbe(project, id, server) {
  const root = join(project, ".pi", "extensions", id);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { [id]: { enabled: true } } } }));
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ id, mcp: { servers: { probe: server } } }));
  return root;
}

export function createBotRuntimeProbe(project, id, command) {
  const root = installRuntimeProbe(project, id, {
    transport: "streamable-http", protocolVersion: "2026-07-28", entry: "./server.mjs", handler: "serve",
  });
  writeFileSync(join(root, "server.mjs"), `
    import { join } from "node:path";
    import { Server, createMcpHandler } from "@modelcontextprotocol/server";
    export function serve(request, context) {
      return createMcpHandler(() => {
        const server = new Server({name: "probe", version: "1"}, {supportedProtocolVersions: ["2026-07-28"], capabilities: {tools: {}}});
        server.setRequestHandler("tools/list", () => ({tools: [{name: "read", inputSchema: {type: "object"}}]}));
        server.setRequestHandler("tools/call", async () => {
          const command = ${JSON.stringify(command)};
          const args = command.arguments.map(arg => arg.startsWith("./") ? join(context.packageDir, arg) : arg);
          const result = await context.pinory.security.runCommand({...command, arguments: args});
          if (result.code !== 0) throw new Error(result.stderr || "Probe failed");
          return {content: [{type: "text", text: result.stdout}]};
        });
        return server;
      }, {legacy: "reject"}).fetch(request);
    }`);
  return root;
}

const probeService = id => `mcp__plugin__${id.replaceAll("-", "_")}__probe`;

export async function runWithAgentMcpTools(project, agentDir, id, checkResult) {
  const [{ createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager },
    { createPinoryResourceOptions }] = await Promise.all([
    import("@earendil-works/pi-coding-agent"), import("../../app/core/resource-policy.ts"),
  ]);
  const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
  const resourceLoaderOptions = await createPinoryResourceOptions({ cwd: project, agentDir, settingsManager });
  const services = await createAgentSessionServices({ cwd: project, agentDir, settingsManager, resourceLoaderOptions });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(project) });
  try {
    await session.bindExtensions({});
    const search = session.getToolDefinition("pinory_search_tools");
    const server = probeService(id), toolName = `${server}__read`;
    assert.equal(session.getToolDefinition(toolName), undefined);
    assert.ok(search);
    const result = await search.execute("search", { query: "read", server }, undefined, undefined, {});
    assert.ok(result.details.matches.includes(toolName), JSON.stringify(result));
    const tool = session.getToolDefinition(toolName);
    assert.ok(tool);
    const output = await tool.execute("read", {}, undefined, undefined, {});
    checkResult(output.content[0].text);
  } finally {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
}

export async function runBotRuntimeProbe(project, id, checkResult) {
  const [{ executeBotAgent }, { IsolatedBotWorkspace }, { resolveBotLoadout }, { defaultAgentPreferences }] = await Promise.all([
    import("../../app/core/bots/agent-execution.ts"),
    import("../../app/core/bots/workspace.ts"),
    import("../../app/core/bots/capabilities.ts"),
    import("../../app/shared/agents.ts"),
  ]);
  const agent = { ...defaultAgentPreferences("Runtime probe", ""), id, projectId: "author", isDefault: true,
    instructions: "", extensions: { mode: "select", extensionIds: [`plugin:${id}`] } };
  const assets = await resolveBotLoadout(project, agent);
  const signal = AbortSignal.timeout(75_000);
  const model = fauxProvider().getModel();
  let step = 0;
  const prefix = probeService(id);
  const result = await executeBotAgent({ name: agent.name, description: "", instructions: "",
    model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "run the installed runtime probe" }, signal, {
    model, inputBudget: Infinity, assertSource() {},
    workspace: () => IsolatedBotWorkspace.open({ assets, signal, assertSource() {}, authorizeCommand: async () => {},
      attachments: [], references: [] }),
    complete: async context => {
      if (step++ === 0) return fauxAssistantMessage(fauxToolCall("pinory_search_tools", { query: "read", server: prefix }), { stopReason: "toolUse" });
      const last = context.messages.at(-1);
      assert.equal(last?.role, "toolResult");
      assert.equal(last.isError, false, JSON.stringify(last));
      if (step === 2) return fauxAssistantMessage(fauxToolCall("pinory_call_tool", { name: `${prefix}__read`, arguments: {} }), { stopReason: "toolUse" });
      checkResult(last.content[0].text);
      return fauxAssistantMessage("Runtime verified");
    },
  });
  assert.equal(result.text, "Runtime verified");
}
