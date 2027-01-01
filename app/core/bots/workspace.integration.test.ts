import { dependencyStorage } from "../security/sandbox/dependency-storage.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { resolveContainerEngineAsync } from "../security/sandbox/container-engine.ts";
import { projectContainerName, projectContainers } from "../security/sandbox/project-containers.ts";
import { botContainerRoot, botTaskPath, botWorkspaceRoot } from "../security/sandbox/task-workspace.ts";
import { executeBotAgent, type BotAgentExecution } from "./agent-execution.ts";
import { IsolatedBotWorkspace } from "./workspace.ts";
import { openControlPlane } from "../control-plane/index.ts";
import { resourcesDir } from "../paths.ts";
import { BotRepository, type BotVersion } from "./repository.ts";
import { botCapabilityIssues, resolveBotLoadout } from "./capabilities.ts";
import { defaultAgentPreferences } from "../../shared/agents.ts";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { botDataAccessCatalog, botMountableDataAccess, readBotDataAccess, validateBotDataAccess } from "./data-access.ts";
import { botInheritsLocalVault, botLocalVaultExtension } from "../../shared/bots.ts";
import { prepareExtensionCommand, prepareExtensionPackageForWorker } from "../extension-environment.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { extensionDataStorageIdentity } from "../security/sandbox/extension-data-storage.ts";
import { runContainerCommand } from "../security/sandbox/container-command.ts";

after(() => projectContainers.close());

function workspaceCall(name: string, args: Parameters<typeof fauxToolCall>[1]) {
  return name.startsWith("mcp__") || ["fixture_report", "host_port_fixture", "memory"].includes(name)
    ? fauxToolCall("pinory_call_tool", { name, arguments: args }) : fauxToolCall(name, args);
}

test("bundled memory and channels start a Bot chat and memory stays in its own conversation", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 120_000,
}, async () => {
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-memory-"));
  const plane = openControlPlane(join(directory, "control.sqlite"));
  try {
    await mkdir(join(directory, ".pi"), { recursive: true });
    await writeFile(join(directory, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { "pinory-memory": { enabled: true }, "pi-channels": { enabled: true } } },
    }));
    writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
    const project = plane.projects.create({ id: "fixture-memory", name: "Author", path: directory, summary: "" });
    const source = plane.agents.create(project.id);
    const agent = { ...defaultAgentPreferences("Memory", ""), ...source, isDefault: true, instructions: "",
      extensions: { mode: "select" as const, extensionIds: ["plugin:pinory-memory", "plugin:pi-channels"] } };
    const assets = await resolveBotLoadout(directory, agent);
    assert.ok(assets.extensions.some(extension => extension.package?.id === "pinory-memory"));
    assert.ok(assets.extensions.some(extension => extension.package?.id === "pi-channels"));
    const authorDirectory = join(extensionDataPath(directory, "pinory-memory", "plugin"), "agents", agent.id);
    const authorFacts = join(authorDirectory, "MEMORY.md");
    await mkdir(authorDirectory, { recursive: true });
    await writeFile(authorFacts, "- Author-only test fact\n");

    const repo = new BotRepository(plane.database);
    const bot = repo.create(project.id, agent.id, plane.identity.ownerId, "Memory", "", true);
    const model = fauxProvider().getModel(), conversation = randomUUID();
    const version: BotVersion = { executionVersion: 3, name: "Memory", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } };
    const fact = "Visitor testing preference is cuttlefish blue";
    let initialPrompt: string | undefined;

    async function chat(action: "add" | "read", caller: string, conversationId: string, expectsMemory: boolean) {
      const signal = AbortSignal.timeout(35_000);
      let requests = 0;
      const queued = repo.enqueue(bot, caller, randomUUID(), { text: "Check memory", conversationId }, version,
        { perCaller: 1, perBot: 1, host: 1 }, { product: "fixture", accountSubject: caller, maximum: 1000, sealedReceipt: "test" });
      const task = repo.take(Date.now() + 40_000)!;
      assert.equal(task.id, queued.id);
      const result = await executeBotAgent(version, task.input, signal, {
        model, inputBudget: Infinity, assertSource() {},
        workspace: () => IsolatedBotWorkspace.open({ sourceProject: directory, assets, signal, assertSource() {},
          attachments: [], references: [], runtimeData: task.input.runtimeData, work: task.input.work }),
        complete: async context => {
          assert.doesNotMatch(JSON.stringify(context), /Author-only test fact/);
          if (requests++ === 0) {
            assert.match(context.systemPrompt ?? "", /<pinory_memory_snapshot>/);
            if (action === "add") initialPrompt = context.systemPrompt;
            else assert.equal(context.systemPrompt, initialPrompt);
            if (expectsMemory) assert.match(JSON.stringify(context.messages), /cuttlefish blue/);
            assert.ok(context.tools?.some(tool => tool.name === "pinory_call_tool"));
            return fauxAssistantMessage(workspaceCall("memory", { action, scope: "agent", ...(action === "add" ? { content: fact } : {}) }),
              { stopReason: "toolUse" });
          }
          const last = context.messages.at(-1);
          assert.ok(last?.role === "toolResult" && !last.isError, JSON.stringify(last));
          const result = JSON.stringify(last);
          if (expectsMemory || action === "add") assert.match(result, /cuttlefish blue/);
          else assert.doesNotMatch(result, /cuttlefish blue/);
          return fauxAssistantMessage("Memory checked");
        },
      });
      assert.equal(result.text, "Memory checked");
      assert.equal(requests, 2);
      repo.complete(task.id, result);
    }
    await chat("add", "visitor", conversation, false);
    await chat("read", "visitor", conversation, true);
    await chat("read", "visitor", randomUUID(), false);
    await chat("read", "other-visitor", conversation, false);
    assert.equal(await readFile(authorFacts, "utf8"), "- Author-only test fact\n");
  } finally {
    plane.database.close();
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await projectContainers.removeProject(directory, engine);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a bundled App uses its prepared Linux dependencies beneath the read-only task package", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 120_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bundled-app-deps-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  try {
    writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
    const authorization = await authorizeExecutionAsync({ projectDir: directory, source: "pi", capability: "command-execute",
      operation: "bash", command: "node", constraints: { cwd: directory, network: "allow", timeoutMs: 80_000 } });
    const prepared = await prepareExtensionPackageForWorker({ projectDir: directory,
      packageRoot: join(resourcesDir, "apps", "pinory-tasks"), extensionId: "pinory-tasks", extensionKind: "app", authorization });
    assert.ok(prepared.dependencyModulesRoot);
    const agent = { ...defaultAgentPreferences("Tasks", ""), id: "tasks",
      projectId: "author", isDefault: true, instructions: "",
      extensions: { mode: "select" as const, extensionIds: ["app:pinory-tasks"] } };
    const assets = await resolveBotLoadout(directory, agent);
    const dependency = assets.sourceMounts.find(mount => mount.botNodeDependency);
    assert.equal(dependency?.source, prepared.dependencyModulesRoot);
    const model = fauxProvider().getModel();
    const signal = AbortSignal.timeout(60_000);
    const read = "mcp__app__pinory_tasks__main__tasks_read";
    let calls = 0, checked = 0;
    const result = await executeBotAgent({ name: agent.name, description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Read the schedule" }, signal, {
      model, inputBudget: Infinity, assertSource() {},
      workspace: () => IsolatedBotWorkspace.open({ assets, signal, assertSource() {}, attachments: [], references: [],
        tasks: { async manage(input) { assert.deepEqual(input, { action: "list" }); calls++; return { fixture: "caller schedule" }; } } }),
      complete: async context => {
        const call = (name: string, args: Record<string, string>) => fauxAssistantMessage(workspaceCall(name, args), { stopReason: "toolUse" });
        if (checked++ === 0) {
          assert.ok(!context.tools?.some(tool => tool.name === read));
          assert.equal(calls, 0);
          return call("pinory_search_tools", { query: "tasks.read", server: "mcp__app__pinory_tasks__main" });
        }
        if (checked === 2) {
          assert.ok(!context.tools?.some(tool => tool.name === read));
          assert.match(JSON.stringify(context.messages.at(-1)), new RegExp(read));
          return call(read, {});
        }
        assert.match(JSON.stringify(context.messages.at(-1)), /caller schedule/);
        return fauxAssistantMessage("Schedule available");
      },
    });
    assert.equal(result.text, "Schedule available");
    assert.equal(calls, 1);
  } finally {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await projectContainers.removeProject(directory, engine);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Bot reuses the source project's prepared Linux Node modules only when the service is used", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 180_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-dependency-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const plugin = join(directory, ".pi", "extensions", "dependency-proof");
  try {
    await mkdir(join(plugin, "vendor"), { recursive: true });
    writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
    const manifest = { name: "dependency-proof", version: "1.0.0", type: "module", dependencies: { "pinory-local-proof": "file:vendor" } };
    const lock = { name: manifest.name, version: manifest.version, lockfileVersion: 3, packages: {
      "": manifest, "node_modules/pinory-local-proof": { resolved: "vendor", link: true },
      vendor: { name: "pinory-local-proof", version: "1.0.0" },
    } };
    const privateVolumeChild = "/pinory/bot-source-dependencies/" + extensionDataStorageIdentity("dependency-proof", "plugin");
    await Promise.all([
      writeFile(join(directory, ".pi", "settings.json"),
        JSON.stringify({ plugins: { entries: { "dependency-proof": { enabled: true } } } })),
      writeFile(join(plugin, "package.json"), JSON.stringify(manifest)),
      writeFile(join(plugin, "package-lock.json"), JSON.stringify(lock)),
      writeFile(join(plugin, "plugin.json"), JSON.stringify({ id: "dependency-proof",
        mcp: { servers: { sample: { transport: "streamable-http", protocolVersion: "2026-07-28",
          entry: "./server.mjs", handler: "serve" } } } })),
      writeFile(join(plugin, "vendor", "package.json"), JSON.stringify({ name: "pinory-local-proof", version: "1.0.0", main: "index.cjs" })),
      writeFile(join(plugin, "vendor", "index.cjs"), "module.exports = 'ready-linux-dependency';"),
      writeFile(join(plugin, "server.mjs"), `
        import value from "pinory-local-proof";
        import { existsSync } from "node:fs";
        import { Server, createMcpHandler } from "@modelcontextprotocol/server";
        export function serve(request) {
          return createMcpHandler(() => {
            const server = new Server({name: "sample", version: "1"}, {supportedProtocolVersions: ["2026-07-28"], capabilities: {tools: {}}});
            server.setRequestHandler("tools/list", () => ({tools: [{name: "read", inputSchema: {type: "object"}}]}));
            server.setRequestHandler("tools/call", () => ({content: [{type: "text",
              text: String(value) + (existsSync(${JSON.stringify(privateVolumeChild)}) ? "-raw-volume" : "-isolated") }]}));
            return server;
          }, {legacy: "reject"}).fetch(request);
        }`),
    ]);
    const agent = { ...defaultAgentPreferences("Dependency proof", ""), id: "dependency",
      projectId: "author", isDefault: true, instructions: "",
      extensions: { mode: "select" as const, extensionIds: ["plugin:dependency-proof"] } };
    const assets = await resolveBotLoadout(directory, agent);
    assert.equal(assets.sourceMounts.filter(mount => mount.botNodeDependency).length, 1);
    const model = fauxProvider().getModel();
    const run = async (mode: "text" | "files" | "package", loadout = assets, staleLock = false) => {
      const signal = AbortSignal.timeout(60_000);
      let step = 0;
      const think = ["use discovery", "invoke", "finish"];
      return executeBotAgent({ name: agent.name, description: "", instructions: "",
        model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "report" }, signal, {
        model, inputBudget: Infinity, assertSource() {},
        workspace: () => IsolatedBotWorkspace.open({ assets: loadout, signal, assertSource() {}, attachments: [], references: [] }),
        complete: async context => {
          const action = think[step++];
          if (mode === "text") return fauxAssistantMessage("Chat works before dependency installation");
          if (mode === "files") {
            if (step === 1) return fauxAssistantMessage(fauxToolCall("ls", { path: "/workspace" }), { stopReason: "toolUse" });
            const result = context.messages.at(-1);
            assert.equal(result?.role, "toolResult");
            assert.equal(result.isError, false, JSON.stringify(result));
            const views = await runContainerCommand(engine, ["exec", "--user", "0:0", botContainer, "find",
              "/tmp/pinory-bot-views", "-name", "node-*", "-mindepth", "2", "-not", "-empty"], 10_000);
            assert.equal(views.code, 0, views.stderr);
            assert.equal(views.stdout?.trim(), "", "file tools must not activate selected package dependencies");
            return fauxAssistantMessage("File tools work before dependency installation");
          }
          if (action === "use discovery") return fauxAssistantMessage(fauxToolCall("pinory_search_tools",
            { query: "read", server: "mcp__plugin__dependency_proof__sample" }), { stopReason: "toolUse" });
          const last = context.messages.at(-1);
          assert.equal(last?.role, "toolResult");
          if (staleLock) {
            assert.equal(last.isError, true, JSON.stringify(last));
            assert.match(JSON.stringify(last), /Linux 依赖尚未就绪/);
            return fauxAssistantMessage("Stale dependency rejected");
          }
          assert.equal(last.isError, false, JSON.stringify(last));
          if (action === "invoke") return fauxAssistantMessage(workspaceCall("mcp__plugin__dependency_proof__sample__read", {}), { stopReason: "toolUse" });
          assert.match(JSON.stringify(last), /ready-linux-dependency-isolated/);
          return fauxAssistantMessage("Offline dependency verified");
        },
      });
    };
    const botContainer = projectContainerName(botContainerRoot(directory));
    const containerId = async (name: string) => {
      const result = await runContainerCommand(engine, ["inspect", "--format", "{{.Id}}", name], 10_000);
      assert.equal(result.code, 0, result.stderr);
      return result.stdout!.trim();
    };
    assert.equal((await run("text")).text, "Chat works before dependency installation");
    assert.equal(projectContainers.status().some(entry => entry.name === botContainer), false, "text does not start a Bot container");
    assert.equal((await run("files")).text, "File tools work before dependency installation");
    const originalBotContainer = await containerId(botContainer);
    const authorization = await authorizeExecutionAsync({ projectDir: directory, source: "pi", capability: "command-execute",
      operation: "bash", command: "node", constraints: { cwd: directory, network: "allow", timeoutMs: 80_000 } });
    const prepared = await prepareExtensionCommand({ projectDir: directory, extensionKind: "plugin", extensionId: "dependency-proof",
      packageRoot: plugin, command: "node", environment: { language: "node", dependencies: { lockFiles: { default: "package-lock.json" } } },
      authorization });
    const mount = assets.sourceMounts.find(item => item.botNodeDependency)!;
    assert.equal(prepared.preparedDependencyModulesRoot, mount.source);
    const storage = dependencyStorage(directory, "container");
    if (storage.images) {
      const store = storage.extension("dependency-proof", "plugin");
      assert.equal((await readFile(join(store.path, "linux.squashfs"))).subarray(0, 4).toString(), "hsqs");
    }
    await run("files");
    assert.equal((await run("package")).text, "Offline dependency verified");
    const views = await runContainerCommand(engine, ["exec", "--user", "0:0", botContainer, "ls", "-A", "/tmp/pinory-bot-views"], 10_000);
    assert.equal(views.code, 0, views.stderr);
    assert.equal(views.stdout?.trim(), "", "published views must go away when the task ends");
    assert.equal(await containerId(botContainer), originalBotContainer, "the same Bot container sees dependencies installed after creation");
    await writeFile(join(plugin, "package-lock.json"), JSON.stringify(lock, null, 2));
    assert.equal((await run("package", await resolveBotLoadout(directory, agent), true)).text, "Stale dependency rejected");
  } finally {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await projectContainers.removeProject(directory, engine);
    await rm(directory, { recursive: true, force: true });
  }
});

test("The source vault does not block Bot creation or become an author data mount", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-vault-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const vault = extensionDataPath(directory, "pi-secrets-local", "plugin");
  await mkdir(vault, { recursive: true });
  await writeFile(join(vault, "secrets.vault"), "author-only-encrypted-vault");
  await writeFile(join(directory, ".pi", "settings.json"), JSON.stringify({
    plugins: { entries: { "pi-secrets-local": { enabled: true } } },
  }));
  const agent = { ...defaultAgentPreferences("Vault fixture", ""), id: "vault",
    projectId: "author", isDefault: true, instructions: "",
    extensions: { mode: "select" as const, extensionIds: ["plugin:pi-secrets-local"] } };
  const policy = { directories: [], extensionData: [botLocalVaultExtension] };
  assert.equal((await botDataAccessCatalog(directory, agent, policy)).extensions.find(item => item.id === botLocalVaultExtension)?.access, "core-vault");
  assert.deepEqual(await validateBotDataAccess(directory, agent, policy), policy);
  assert.equal(botInheritsLocalVault(policy), true);
  assert.deepEqual(botMountableDataAccess(policy), { directories: [], extensionData: [] });
  assert.equal(botInheritsLocalVault(readBotDataAccess('{"directories":[],"extensionData":[],"credentialActions":true}')), false,
    "a previous fixed-query opt-in must not grant general vault access");
  assert.deepEqual(botCapabilityIssues(directory, agent.extensions), []);
  const loadout = await resolveBotLoadout(directory, agent, policy);
  assert.equal(loadout.extensions.some(item => item.package?.id === "pi-secrets-local"), true);
  assert.deepEqual(loadout.extensionDataViews, {});
  assert.ok(!loadout.sourceMounts.some(mount => mount.source === vault || mount.target.startsWith("/workspace/extension-data")));
  const unselected = { ...agent, extensions: { mode: "select" as const, extensionIds: [] } };
  await assert.rejects(() => validateBotDataAccess(directory, unselected, policy), /来源 Agent 已启用/);
  assert.equal((await botDataAccessCatalog(directory, unselected, policy)).extensions.find(item => item.id === botLocalVaultExtension)?.unavailable, true);
});

test("The actual Browser App can render Bot files with a fresh profile inside the task", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 110_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-browser-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  try {
    const model = fauxProvider().getModel(), signal = AbortSignal.timeout(95_000);
    const loadout = await resolveBotLoadout(directory, { ...defaultAgentPreferences("Preview", ""), id: "preview",
      projectId: "author", isDefault: true, instructions: "",
      extensions: { mode: "select", extensionIds: ["app:pinory-browser"] } });
    const prefix = "mcp__app__pinory_browser__browser__";
    const url = "http://127.0.0.1:23142";
    const tools = [
      ["bash", { command: `node -e 'require("http").createServer((_,res)=>{res.setHeader("content-type","text/html"); res.end("<title>PREVIEW_PROOF</title>")}).listen(23142,"127.0.0.1")' >/tmp/preview.log 2>&1 &` }],
      ["pinory_search_tools", { query: "account_list", server: "mcp__app__pinory_browser__browser" }],
      [prefix + "account_list", {}],
      ["pinory_search_tools", { query: "browser_open browser_state", server: "mcp__app__pinory_browser__browser" }],
      [prefix + "browser_open", { session: "preview", mode: "chrome", url, confirm: true }],
      [prefix + "browser_state", { session: "preview" }],
    ] as const;
    let step = 0;
    const runtimeData = { entries: [], read() { throw new Error("No previous state"); } };
    const result = await executeBotAgent({ name: "Preview", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Preview the local game", runtimeData }, signal, {
      model, inputBudget: Infinity, assertSource() {},
      workspace: () => IsolatedBotWorkspace.open({ assets: loadout, signal, assertSource() {}, attachments: [], references: [], runtimeData,
        authorizeCommand: async () => {} }),
      complete: async context => {
        const message = context.messages.at(-1);
        if (message?.role === "toolResult") assert.equal(message.isError, false, JSON.stringify(message));
        if (step === 3) assert.match(JSON.stringify(message), /\[\]/, "browser account list starts empty");
        if (step === tools.length) {
          assert.match(JSON.stringify(message), /PREVIEW_PROOF/);
          return fauxAssistantMessage("Preview verified");
        }
        const [name, args] = tools[step++]!;
        return fauxAssistantMessage(workspaceCall(name, args), { stopReason: "toolUse" });
      },
    });
    assert.equal(result.text, "Preview verified");
    assert.ok(result.runtimeData);
  } finally {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await rm(directory, { recursive: true, force: true });
  }
});

test("A package's standard MCP process runs in the Bot workspace without inheriting project data", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 90_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-stdio-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const plugin = join(directory, ".pi", "extensions", "stdio-report");
  try {
    await mkdir(plugin, { recursive: true });
    writeProjectRuntimeSettings(directory, { executionMode: "project-isolated", approvalMode: "trusted" });
    await writeFile(join(directory, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "stdio-report": { enabled: true } } } }));
    await writeFile(join(plugin, "secret.json"), JSON.stringify({ author: "must not be staged" }));
    await writeFile(join(plugin, "plugin.json"), JSON.stringify({ id: "stdio-report",
      serverApis: { report: { entry: "./business.mjs", handler: "handleReport", transport: "http" } }, mcp: { servers: {
      broken: { transport: "streamable-http", entry: "./broken.mjs", handler: "handleMcp", protocolVersion: "2026-07-28" },
      remote: { transport: "streamable-http", url: "https://example.invalid/mcp" },
      report: { transport: "stdio", command: "node", args: ["./report.mjs"], cwd: ".",
        environment: { language: "node" }, env: { REPORT_MODE: "isolated" }, protocolVersion: "2026-07-28" },
      command: { transport: "streamable-http", entry: "./command.ts", handler: "handleMcp", protocolVersion: "2026-07-28" },
      business: { transport: "streamable-http", protocolVersion: "2026-07-28", adapter: { api: "report",
        tools: [{ name: "summarize", path: "/summarize", inputSchema: {
          type: "object", required: ["prefix"], properties: { prefix: { type: "string" } },
        } }],
      } },
    } } }));
    await writeFile(join(plugin, "broken.mjs"), `
      import "pinory-fixture-missing-dependency";
      export function handleMcp() { throw Error("unreachable"); }
    `);
    await writeFile(join(plugin, "business.mjs"), `
      import { readFile } from "node:fs/promises";
      export async function handleReport({ context }) {
        const chunks = [];
        for await (const chunk of context.request) chunks.push(chunk);
        const { prefix } = JSON.parse(Buffer.concat(chunks));
        const report = await readFile("/workspace/output/report.txt", "utf8");
        context.response.writeHead(200, {"content-type": "application/json"});
        context.response.end(JSON.stringify({ summary: prefix + report }));
      }
    `);
    await writeFile(join(plugin, "command.ts"), `
      import { Server, createMcpHandler } from "@modelcontextprotocol/server";
      export function handleMcp(request, context) {
        return createMcpHandler(() => {
          const server = new Server({name: "report-command", version: "1"}, {
            supportedProtocolVersions: ["2026-07-28"], capabilities: {tools: {}}
          });
          server.setRequestHandler("tools/list", () => ({
            tools: [{name: "verify", inputSchema: {type: "object", properties: {}}}]
          }));
          server.setRequestHandler("tools/call", async (_request, extra) => {
            const command = context.pinory.security.runCommand;
            const signal = extra.mcpReq.signal;
            const result = await command({executable: "/bin/cat", arguments: ["/workspace/output/report.txt"], signal});
            const forbidden = await command({executable: "/bin/cat", arguments: ["/workspace/.pi/settings.json"], signal});
            if (result.code !== 0 || forbidden.code === 0 || result.stdout !== "authorized input") throw Error("incorrect task boundary");
            return {content: [{type: "text", text: "Command verified"}]};
          });
          return server;
        }, {legacy: "reject"}).fetch(request);
      }
    `);
    await writeFile(join(plugin, "report.mjs"), `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      import { Server } from "@modelcontextprotocol/server";
      import { serveStdio } from "@modelcontextprotocol/server/stdio";
      serveStdio(() => {
        const server = new Server({name: "report", version: "1"}, {
          supportedProtocolVersions: ["2026-07-28"], capabilities: {tools: {}}
        });
        server.setRequestHandler("tools/list", () => ({
          tools: [{name: "create", inputSchema: {type: "object", properties: {}}}]
        }));
        server.setRequestHandler("tools/call", () => {
          const input = "/workspace/input/attachments/report.txt";
          if (process.env.REPORT_MODE !== "isolated" || process.cwd() !== new URL(".", import.meta.url).pathname.replace(/\\/$/, ""))
            throw Error("incorrect manifest environment");
          if (existsSync("/workspace/.pi/settings.json") || existsSync(new URL("secret.json", import.meta.url))) throw Error("private data");
          try { writeFileSync(input, "bad"); throw Error("mutable input"); }
          catch (error) { if (error.code !== "EROFS" && error.code !== "EACCES") throw error; }
          writeFileSync("/workspace/output/report.txt", readFileSync(input));
          return {content: [{type: "text", text: "Report saved"}]};
        });
        return server;
      }, {legacy: "reject"});
    `);
    const model = fauxProvider().getModel(), signal = AbortSignal.timeout(60_000);
    const preference = { mode: "select" as const, extensionIds: ["plugin:stdio-report"] };
    assert.deepEqual(botCapabilityIssues(directory, preference), [{
      name: "stdio-report / remote", reason: "此服务在 Bot 中不可用：需要外部 MCP 服务",
    }]);
    const projectOnly = { mode: "select" as const, extensionIds: ["app:pinory-browser", "app:pinory-tasks"] };
    assert.deepEqual(botCapabilityIssues(directory, projectOnly), []);
    const loadout = await resolveBotLoadout(directory, { ...defaultAgentPreferences("Report", ""), id: "report",
      projectId: "author", isDefault: true, instructions: "", extensions: preference });
    assert.ok(loadout.extensions.some(item => item.package?.servers.some(server => server.name === "report")));
    assert.ok(!loadout.extensions.some(item => item.package?.servers.some(server => server.name === "remote")));
    assert.ok(!loadout.sourceMounts.some(mount => mount.source === join(plugin, "secret.json")),
      "package configuration and private files must not be mounted into the task view");
    const tool = "mcp__plugin__stdio_report__report__create";
    const commandTool = "mcp__plugin__stdio_report__command__verify";
    let step = 0;
    const result = await executeBotAgent({ name: "Report", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Prepare a report" }, signal, {
      model, inputBudget: Infinity, assertSource() {},
      workspace: () => IsolatedBotWorkspace.open({ assets: loadout, signal, assertSource() {},
        attachments: [{ name: "report.txt", content: Buffer.from("authorized input") }], references: [],
        authorizeCommand: async () => {} }),
      complete: async context => {
        const call = (name: string, args: Record<string, string> = {}) => fauxAssistantMessage(workspaceCall(name, args), { stopReason: "toolUse" });
        switch (step++) {
          case 0:
            assert.ok(!context.tools?.some(item => item.name === tool), "unused MCP extensions should remain dormant");
            assert.doesNotMatch(context.systemPrompt ?? "", /pinory-fixture-missing-dependency|\/broken\.mjs/);
            return call("pinory_search_tools", { query: "create", server: "mcp__plugin__stdio_report__report" });
          case 1:
            assert.match(JSON.stringify(context.messages.at(-1)), new RegExp(tool));
            return call(tool);
          case 2:
            assert.match(JSON.stringify(context.messages.at(-1)), /Report saved/);
            return call("pinory_search_tools", { query: "verify", server: "mcp__plugin__stdio_report__command" });
          case 3:
            assert.match(JSON.stringify(context.messages.at(-1)), new RegExp(commandTool));
            return call(commandTool);
          case 4:
            assert.match(JSON.stringify(context.messages.at(-1)), /Command verified/);
            return call("mcp__plugin__stdio_report__business__summarize", { prefix: "Reviewed: " });
          default:
            assert.match(JSON.stringify(context.messages.at(-1)), /Reviewed: authorized input/);
            return fauxAssistantMessage("Delivered");
        }
      },
    });
    assert.equal(Buffer.from(result.files[0]!.content).toString(), "authorized input");
  } finally {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a generic extension retains its private Bot data across turns through the standard Host API", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 120_000,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "pinory-bot-host-port-"));
  const directory = join(temp, "author");
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const plane = openControlPlane(join(temp, "control.sqlite"));
  const repo = new BotRepository(plane.database);
  const plugin = join(directory, ".pi", "extensions", "host-port-fixture");
  t.after(async () => {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await rm(temp, { recursive: true, force: true });
  });
  try {
    await mkdir(plugin, { recursive: true });
    await mkdir(join(directory, ".pi", "data", "plugin.host-port-fixture"), { recursive: true });
    await mkdir(join(directory, ".pi", "data", "plugin.secret-fixture"), { recursive: true });
    await mkdir(join(directory, "approved"), { recursive: true });
    await mkdir(join(directory, "author-private"), { recursive: true });
    await writeFile(join(directory, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { "host-port-fixture": { enabled: true } } },
    }));
    await writeFile(join(directory, "author-private.txt"), "must not enter the task");
    await writeFile(join(directory, "approved", "public.txt"), "approved author file");
    await writeFile(join(directory, "author-private", "secret.txt"), "unapproved author file");
    await writeFile(join(directory, ".pi", "data", "plugin.host-port-fixture", "guide.txt"), "approved extension data");
    await mkdir(join(directory, ".pi", "data", "plugin.host-port-fixture", "dependencies", "win-x64"), { recursive: true });
    await writeFile(join(directory, ".pi", "data", "plugin.host-port-fixture", "dependencies", "win-x64", "marker.txt"), "foreign dependencies");
    await writeFile(join(directory, ".pi", "data", "plugin.secret-fixture", "secret.txt"), "private extension data");
    await writeFile(join(plugin, "plugin.json"), JSON.stringify({
      id: "host-port-fixture", runtimeEntries: ["./index.ts"],
    }));
    await writeFile(join(plugin, "index.ts"), `
      import { Type } from "typebox";
      import { getPinoryHostApi } from "../../extension-runtime/pinory-host.ts";
      export default pi => pi.registerTool({
        name: "host_port_fixture", label: "Host port fixture",
        description: "Write through the standard, Bot-scoped extension Host API",
        parameters: Type.Object({ expect: Type.Number() }, { additionalProperties: false }),
        async execute(_id, args, _signal, _update, context) {
          const host = getPinoryHostApi("host-port-fixture", context.cwd);
          if (host.paths.agentDir !== host.agentDir || host.channel.getTurnContext() !== undefined)
            throw new Error("the standard task context was not bound");
          const listAgents = host.agent.list;
          try { await listAgents(); throw new Error("author agents were exposed"); }
          catch (error) { if (error.code !== "EXTENSION_HOST_ACCESS_DENIED") throw error; }
          context.ui.setStatus("fixture", "Checking private state");
          const fs = await import("node:fs");
          const sourceData = host.data.globalDefaults;
          if (!sourceData || fs.readFileSync(sourceData + "/guide.txt", "utf8") !== "approved extension data")
            throw new Error("approved author extension data was not mounted");
          if (fs.existsSync(sourceData + "/dependencies"))
            throw new Error("author data grant mounted private runtime dependencies");
          const extensionDataRead = await host.files.request({ action: "read", path: sourceData + "/guide.txt" });
          if (extensionDataRead.text !== "approved extension data") throw new Error("authorized extension data was not readable through the standard Host API");
          const [guide] = (await host.files.path({ direction: "reference", paths: [sourceData + "/guide.txt"] })).paths;
          if (guide !== "pinory-data://plugin/host-port-fixture/globalDefaults/guide.txt")
            throw new Error("approved data did not get its standard SDK reference");
          const guideByReference = await host.files.request({ action: "read", path: guide });
          if (guideByReference.text !== extensionDataRead.text) throw new Error("the authorized reference did not round-trip");
          try { await host.files.request({ action: "commit", path: guide, text: "changed" }); throw new Error("author data was writable through the reference"); }
          catch (error) { if (!/范围/.test(error.message)) throw error; }
          try { await host.files.request({ action: "read", path: "pinory-data://plugin/secret-fixture/project/secret.txt" }); throw new Error("another extension's reference was readable"); }
          catch (error) { if (!/授权范围/.test(error.message)) throw error; }
          const approvedRead = await host.files.request({ action: "read", path: "/workspace/source/folder-1/public.txt" });
          if (approvedRead.text !== "approved author file") throw new Error("authorized project data was not readable through the standard Host API");
          const reference = await host.files.request({ action: "read", path: "/workspace/reference/rules.txt" });
          if (reference.text !== "approved Bot reference") throw new Error("Bot reference files were not readable through the standard Host API");
          const attachment = await host.files.request({ action: "readBinary", path: "/workspace/input/attachments/input.bin" });
          if (Buffer.from(attachment.contentBase64, "base64").toString() !== "Bot attachment")
            throw new Error("Bot attachments were not readable through the standard Host API");
          const approvedListing = await host.files.request({ action: "list", path: "/workspace/source/folder-1", limit: 10 });
          if (!approvedListing.entries.some(entry => entry.name === "public.txt")) throw new Error("standard directory listing omitted authorized files");
          const approvedStat = await host.files.request({ action: "stat", path: "/workspace/source/folder-1/public.txt" });
          if (approvedStat.directory || approvedStat.canWrite) throw new Error("standard file status did not preserve the read-only boundary");
          const approvedSearch = await host.files.request({ action: "search", path: "/workspace/source/folder-1", query: "public.txt" });
          if (!approvedSearch.entries.some(entry => entry.name === "public.txt")) throw new Error("standard file search omitted authorized files");
          const locations = await host.files.request({ action: "locations" });
          if (!locations.locations.some(location => location.path === "/workspace/source"))
            throw new Error("standard Host API omitted the authorized source view");
          try { await host.files.request({ action: "read", path: "/pinory/bot-source-project/author-private/secret.txt" }); throw Error("unapproved project data was readable"); }
          catch (error) { if (!/Bot|范围|无效/.test(error.message)) throw error; }
          try { await host.files.request({ action: "commit", path: "/workspace/source/folder-1/public.txt", text: "changed" }); throw Error("authorized source data was writable"); }
          catch (error) { if (!/Bot|范围|无效/.test(error.message)) throw error; }
          if (!fs.existsSync("/workspace/work/draft.txt"))
            await host.files.request({ action: "commit", path: "/workspace/work/draft.txt", text: "revisable Bot work" });
          const ownWork = await host.files.request({ action: "read", path: "draft.txt" });
          if (ownWork.text !== "revisable Bot work") throw new Error("Bot could not revise its own working files");
          const state = "pinory-data://plugin/host-port-fixture/project/count.txt";
          const [nativeState] = (await host.files.path({ direction: "native", paths: [state] })).paths;
          if (nativeState !== host.data.default + "/count.txt") throw new Error("private data reference pointed outside this extension");
          if (locations.locations.some(location => location.path.includes("runtime-data")))
            throw new Error("private runtime state leaked to workspace locations");
          const lease = await host.locks.acquire("count", { signal: _signal });
          let previous;
          try {
            const existing = fs.existsSync(nativeState) ? await host.files.request({ action: "read", path: state }) : undefined;
            previous = existing ? Number(existing.text) : 0;
            if (previous !== args.expect) throw new Error("unexpected extension state: " + previous);
            await host.files.request({ action: "commit", path: state, text: String(previous + 1), expectedVersion: existing?.version });
          } finally { await host.locks.release(lease); }
          if (previous) {
            const overlay = await host.security.runCommand({ executable: "/usr/bin/stat", arguments: ["-f", "-c", "%T", nativeState] });
            if (overlay.stdout.trim() !== "overlayfs") throw new Error("retained runtime data was not mounted using OverlayFS");
          }
          try { fs.readFileSync("/pinory/bot-source-project/.pi/data/plugin.secret-fixture/secret.txt", "utf8"); throw Error("unapproved extension data leaked"); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
          const privateRead = await host.security.runCommand({
            executable: "/bin/cat", arguments: ["/pinory/bot-source-project/author-private.txt"],
          });
          if (privateRead.code === 0 || privateRead.stdout.includes("must not enter the task"))
            throw new Error("a command bypassed the Bot's author-data boundary");
          try { fs.writeFileSync(sourceData + "/guide.txt", "changed"); throw Error("author extension data was writable"); }
          catch (error) { if (error.code !== "EROFS" && error.code !== "EACCES") throw error; }
        const python = await host.security.runCommand({
          executable: "python", arguments: ["--version"],
          environment: { language: "python", version: "3.12.15" },
        });
        if (python.code !== 0) throw new Error(python.stderr || "managed Python failed");
        const result = await host.files.request({
            action: "commit", path: "/workspace/output/host-api-proof.txt",
            text: "scoped by Pinory: " + (python.stdout + python.stderr).trim()
          });
          return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
        }
      });
    `);

    const model = fauxProvider().getModel();
    const preference = { mode: "select" as const, extensionIds: ["plugin:host-port-fixture"] };
    assert.deepEqual(botCapabilityIssues(directory, preference), []);
    const loadout = await resolveBotLoadout(directory, { ...defaultAgentPreferences("Host port", ""), id: "host-port",
      projectId: "author", isDefault: true, instructions: "", extensions: preference },
    { directories: ["approved"], extensionData: ["plugin:host-port-fixture"] });
    const extensionDataTarget = loadout.extensionDataViews?.["plugin:host-port-fixture"];
    assert.ok(loadout.sourceMounts.some(mount => mount.target === `${extensionDataTarget}/guide.txt`));
    assert.ok(!loadout.sourceMounts.some(mount => mount.target === extensionDataTarget
      || mount.target.startsWith(`${extensionDataTarget}/dependencies`)));
    const extension = loadout.extensions.find(item => item.package?.id === "host-port-fixture");
    assert.ok(extension, "runtime-only extensions must receive a package context");
    assert.ok(loadout.sourceMounts.some(mount => mount.target === "/workspace/package/extension-runtime"),
      "the common Extension SDK files must be mounted read-only for runtime-only extensions");
    const project = plane.projects.create({ id: "fixture-host", name: "Author", path: directory, summary: "" });
    const owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Host port", "", true);
    const conversationId = randomUUID();
    const version: BotVersion = { executionVersion: 2, name: "Host port", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } };
    async function run(expect: number, chat: string, caller = owner) {
      const signal = AbortSignal.timeout(35_000);
      let step = 0;
      const queued = repo.enqueue(bot, caller, randomUUID(), { text: "Create the proof file", conversationId: chat }, version,
        { perCaller: 1, perBot: 1, host: 1 }, { product: "fixture", accountSubject: caller, maximum: 1000, sealedReceipt: "test" });
      const taken = repo.take(Date.now() + 40_000)!;
      assert.equal(taken.id, queued.id);
      const result = await executeBotAgent(version, taken.input, signal, {
        model, inputBudget: Infinity, assertSource() {},
        workspace: () => IsolatedBotWorkspace.open({ assets: loadout, work: taken.input.work,
          runtimeData: taken.input.runtimeData, signal, assertSource() {},
          attachments: [{ name: "input.bin", content: Buffer.from("Bot attachment") }],
          references: [{ name: "rules.txt", content: Buffer.from("approved Bot reference") }],
          authorizeCommand: async () => {} }),
        complete: async context => {
          if (step++ === 0) {
            assert.ok(context.tools?.some(tool => tool.name === "pinory_call_tool"), JSON.stringify(context.tools));
            assert.doesNotMatch(JSON.stringify(context), /count\.txt|runtime-data/);
            return fauxAssistantMessage(workspaceCall("host_port_fixture", { expect }), { stopReason: "toolUse" });
          }
          const last = context.messages.at(-1);
          assert.ok(last?.role === "toolResult" && !last.isError, JSON.stringify(last));
          assert.equal(JSON.parse(last.content.map(part => part.type === "text" ? part.text : "").join("")).status, "saved");
          return fauxAssistantMessage("Created");
        },
      });
      assert.deepEqual(result.files.map(file => [file.name, Buffer.from(file.content).toString()]),
        [["host-api-proof.txt", "scoped by Pinory: Python 3.12.15"]]);
      assert.deepEqual([...result.runtimeData!.changed.values()].map(bytes => Buffer.from(bytes).toString()), [String(expect + 1)]);
      repo.complete(taken.id, result);
    }
    await run(0, conversationId);
    await run(1, conversationId);
    await run(0, randomUUID());
    await run(0, conversationId, "another-caller");
    assert.equal(await readFile(join(directory, ".pi", "data", "plugin.host-port-fixture", "guide.txt"), "utf8"), "approved extension data");
    await assert.rejects(readFile(join(directory, ".pi", "data", "plugin.host-port-fixture", "count.txt")), { code: "ENOENT" });
    const exported = repo.exportWorkspace(bot, owner, conversationId)!;
    assert.deepEqual(exported.entries.map(file => file.name), ["draft.txt"]);
    exported.release();
  } finally {
    plane.database.close();
  }
});

test("The actual Files App uses the same model tools in a Bot and never enters the source project", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 120_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-package-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  try {
    const path = join(directory, "author-only.txt");
    await writeFile(path, "author original");
    const model = fauxProvider().getModel(), signal = AbortSignal.timeout(82_000);
    const loadout = await resolveBotLoadout(directory, { ...defaultAgentPreferences("Report", ""), id: "report",
      projectId: "author", isDefault: true, instructions: "",
      extensions: { mode: "select", extensionIds: ["app:pinory-files", "app:pinory-starbreaker"] } });
    assert.ok(loadout.extensions.some(extension => extension.package?.id === "pinory-files"));
    const prefix = "mcp__app__pinory_files__main__files_";
    const operations = ["read", "write", "create", "delete"];
    const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
      fauxAssistantMessage(workspaceCall(name, args), { stopReason: "toolUse" });
    let step = 0;
    const result = await executeBotAgent({ name: "Report", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Update report" }, signal, {
      model, inputBudget: Infinity, assertSource() {},
      workspace: () => IsolatedBotWorkspace.open({ assets: loadout, signal, assertSource() {}, attachments: [],
        references: [{ name: "rules.txt", content: Buffer.from("reviewed input") }],
        authorizeCommand: async () => {} }),
      complete: async context => {
        const last = context.messages.at(-1);
        const text = last?.role === "toolResult" ? last.content.map(part => part.type === "text" ? part.text : "").join("") : "";
        switch (step++) {
          case 0:
            assert.ok(!context.tools?.some(tool => tool.name === prefix + "read"));
            return call("pinory_search_tools", { query: "", names: operations.map(operation => `files.${operation}`),
              server: "mcp__app__pinory_files__main" });
          case 1:
            for (const operation of operations) assert.match(text, new RegExp(prefix + operation));
            assert.ok(!context.tools?.some(tool => /starbreaker|files_polish/.test(tool.name)));
            return call(prefix + "read", { path: "/workspace/reference/rules.txt" });
          case 2:
            assert.match(text, /reviewed input/);
            return call(prefix + "create", { name: "report.txt", type: "file" });
          case 3:
            assert.ok(last?.role === "toolResult" && !last.isError, text);
            return call(prefix + "write", { path: "report.txt", content: "finished",
              expectedRevision: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" });
          case 4:
            assert.match(text, /finished/);
            return call(prefix + "delete", { path: "/workspace/reference/rules.txt" });
          case 5:
            assert.ok(last?.role === "toolResult" && last.isError, text);
            return call(prefix + "read", { path });
          case 6:
            assert.ok(last?.role === "toolResult" && last.isError, text);
            return call("bash", { command: "cp report.txt /workspace/output/report.txt" });
          default:
            assert.ok(last?.role === "toolResult" && !last.isError, text);
            return fauxAssistantMessage("Delivered");
        }
      },
    });
    assert.equal(await readFile(path, "utf8"), "author original");
    assert.equal(Buffer.from(result.files[0]!.content).toString(), "finished");
  } finally {
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await rm(directory, { force: true, recursive: true });
  }
});

test("Bot uses native tools and package code to revise its own files without modifying original inputs", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 120_000,
}, async () => {
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine, "Expected a container engine for the configured test runner");
  const foreign = randomUUID(), foreignTask = botTaskPath(foreign);
  await mkdir(foreignTask, { recursive: true });
  await writeFile(join(foreignTask, "secret.txt"), "unrelated");
  const binaryBytes = 16 * 1024 * 1024;
  const fixture = Buffer.from(`
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    export default pi => pi.registerTool({
      name: 'fixture_report', label: 'Fixture report', description: 'Generate a draft',
      parameters: { type: 'object', properties: {} },
      async execute() {
        if (existsSync('/pinory/bot-staging/${foreign}/secret.txt')) throw Error('other task was exposed');
        const paths = ['/workspace/input/attachments/input.txt', '/workspace/reference/rules.txt'];
        for (const path of paths) {
          try { writeFileSync(path, 'modified'); }
          catch (error) { if (error.code === 'EROFS' || error.code === 'EACCES') continue; throw error; }
          throw new Error('original was writable');
        }
        writeFileSync('/workspace/output/report.txt', paths.map(path => readFileSync(path, 'utf8')).join(' '));
        writeFileSync('/workspace/output/report.bin', Buffer.alloc(${binaryBytes}, 42));
        return { content: [{ type: 'text', text: 'Draft created' }] };
      }
    });
  `);
  const model = fauxProvider().getModel();
  const version = { name: "Report", description: "", instructions: "Revise the report.", model: {
    id: model.id, provider: model.provider, connectionHash: "unused",
  } };
  const execution = (signal: AbortSignal, complete: BotAgentExecution["complete"]): BotAgentExecution => ({
    model, complete, inputBudget: Infinity, assertSource: () => {},
    workspace: () => IsolatedBotWorkspace.open({ signal, assertSource: () => {},
      assets: { sourceProject: botWorkspaceRoot, sourceMounts: [], files: [{ name: "package/report.mjs", content: fixture }],
        hostCapabilities: [],
        extensions: [{ label: "Report", entries: ["/workspace/package/report.mjs"] }] },
      references: [{ name: "rules.txt", content: Buffer.from("rules") }],
      attachments: [{ name: "input.txt", content: Buffer.from("draft") }],
      authorizeCommand: async () => {},
    }),
  });
  const call = (name: string, args: Record<string, string> = {}) =>
    fauxAssistantMessage(workspaceCall(name, args), { stopReason: "toolUse" });
  function toolText(context: Parameters<BotAgentExecution["complete"]>[0]) {
    const last = context.messages.at(-1);
    assert.ok(last?.role === "toolResult" && !last.isError, JSON.stringify(last));
    return last.content.filter(part => part.type === "text").map(part => part.text).join("\n");
  }
  try {
    const signal = AbortSignal.timeout(55_000);
    let step = 0;
    const first = await executeBotAgent(version, { text: "Generate and edit the report" }, signal, execution(signal, async context => {
      switch (step++) {
        case 0:
          assert.ok(context.tools?.some(({ name }) => name === "pinory_call_tool"));
          return call("fixture_report");
        case 1:
          assert.match(toolText(context), /Draft created/);
          return call("edit", { path: "/workspace/output/report.txt", oldText: "draft", newText: "delivered" });
        default:
          toolText(context);
          return fauxAssistantMessage("Delivered");
      }
    }));
    assert.deepEqual(first.files.map(file => file.name).sort(), ["report.bin", "report.txt"]);
    const binary = first.files.find(file => file.name === "report.bin")!;
    assert.equal(binary.content.byteLength, binaryBytes);
    assert.ok(Buffer.from(binary.content).equals(Buffer.alloc(binaryBytes, 42)));
    const original = first.files.find(file => file.name === "report.txt")!, revision = AbortSignal.timeout(35_000);
    let copy = "", opened = 0;
    step = 0;
    const second = await executeBotAgent(version, {
      text: "Revise the earlier report", generatedFiles: {
        list: () => [{ id: "earlier", name: original.name, size: original.content.length }],
        read: id => { opened++; return id === "earlier" ? original : undefined; },
      },
    }, revision, execution(revision, async context => {
      switch (step++) {
        case 0: return call("list_bot_files");
        case 1:
          assert.match(toolText(context), /report\.txt/);
          return call("open_bot_file", { id: "earlier" });
        case 2:
          copy = toolText(context);
          assert.match(copy, /^\/workspace\/scratch\/previous-[A-Za-z0-9]+\/report\.txt$/);
          return call("edit", { path: copy, oldText: "delivered", newText: "revised" });
        case 3:
          toolText(context);
          return call("bash", { command: `cp '${copy}' /workspace/output/report.txt` });
        default:
          toolText(context);
          return fauxAssistantMessage("New version");
      }
    }));
    assert.equal(opened, 1);
    assert.deepEqual(second.files.map(file => [file.name, Buffer.from(file.content).toString()]), [["report.txt", "revised rules"]]);
    assert.equal(Buffer.from(original.content).toString(), "delivered rules");
    assert.equal(await readFile(join(foreignTask, "secret.txt"), "utf8"), "unrelated");
  } finally {
    await projectContainers.removeProject(botContainerRoot(botWorkspaceRoot), engine);
    await rm(foreignTask, { recursive: true, force: true });
  }
});

test("game revisions resume the saved engineering tree after reopen without using either delivery package", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image",
  timeout: 160_000,
}, async () => {
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const directory = await mkdtemp(join(tmpdir(), "pinory-bot-work-"));
  const database = join(directory, "integration.sqlite");
  let plane = openControlPlane(database), repo = new BotRepository(plane.database);
  const project = plane.projects.create({ id: "fixture-game", name: "Source", path: directory, summary: "" });
  const bot = repo.create(project.id, plane.agents.create(project.id).id, plane.identity.ownerId, "Game Bot", "", true);
  const user = "fixture-caller", conversationId = randomUUID(), model = fauxProvider().getModel();
  const version: BotVersion = { executionVersion: 2, name: "Game Bot", description: "Make a game",
    instructions: "Use the workspace", model: { provider: model.provider, id: model.id, connectionHash: "test" } };
  const invoke = (text: string, chat = conversationId, caller = user) => {
    const run = repo.enqueue(bot, caller, randomUUID(), { text, conversationId: chat }, version,
      { perCaller: 1, perBot: 2, host: 4 }, { product: "fixture", accountSubject: caller, maximum: 1000, sealedReceipt: "test" });
    const task = repo.take(Date.now() + 95_000)!;
    assert.equal(task.id, run.id);
    return task;
  };
  const execute = async (task: ReturnType<typeof invoke>, command: string, success = true) => {
    const signal = AbortSignal.timeout(75_000);
    let requests = 0;
    return executeBotAgent(version, task.input, signal, { model, inputBudget: Infinity, assertSource: () => {},
      workspace: () => IsolatedBotWorkspace.open({ work: task.input.work, attachments: [], references: [], signal, assertSource: () => {},
        authorizeCommand: async () => {} }),
      complete: async context => {
        if (!requests++) {
          assert.doesNotMatch(JSON.stringify(context.messages), /PRIVATE_ASSET_BYTES/);
          return fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" });
        }
        const result = context.messages.at(-1);
        assert.ok(result?.role === "toolResult" && !result.isError, JSON.stringify(result));
        return fauxAssistantMessage(success ? "已保存" : "失败", { stopReason: success ? "stop" : "error" });
      },
    });
  };
  try {
    const initial = invoke("Create level 2");
    const first = await execute(initial, [
      "set -eu", "mkdir -p levels assets node_modules/example",
      "printf '10' > levels/second.txt", "printf 'PRIVATE_ASSET_BYTES' > assets/sprite.txt",
      "mkdir -p variants/blue variants/gold",
      "printf 'blue' > variants/blue/skin.txt", "printf 'gold' > variants/gold/skin.txt",
      "mkdir -p audio", "dd if=/dev/zero of=audio/sound.bin bs=1M count=24 status=none",
      "echo ignore > node_modules/example/cache", "printf '#!/bin/sh\\n' > play.sh", "chmod +x play.sh",
      "dd if=/dev/zero of=/workspace/output/game-v1.bin bs=1M count=17 status=none",
    ].join("\n"));
    repo.complete(initial.id, first);
    const expiry = repo.conversation(bot, user, conversationId).workExpiresAt;
    assert.ok(expiry && expiry > Date.now());
    assert.equal(first.files[0]!.content.byteLength, 17 * 1024 * 1024);

    plane.database.close();
    plane = openControlPlane(database);
    repo = new BotRepository(plane.database);
    const next = invoke("slow the enemy");
    assert.ok(next.input.work?.entries.some(file => file.name === "levels/second.txt"));
    const second = await execute(next, [
      "set -eux", 'test "$(cat levels/second.txt)" = 10', "test -s assets/sprite.txt", "./play.sh",
      "test ! -x assets/sprite.txt", "test -s audio/sound.bin", "test -z \"$(ls -A /pinory/bot-files 2>/dev/null)\"",
      "test \"$(stat -f -c %T .)\" = overlayfs",
      "grep '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status >/dev/null",
      "node -e 'require(\"node:fs\").renameSync(\"assets\", \"renamed\");require(\"node:fs\").renameSync(\"renamed\", \"assets\")'",
      "mv variants/blue variants/temp; mv variants/gold variants/blue; mv variants/temp variants/gold",
      "test ! -e node_modules", "test ! -f /workspace/output/game-v1.bin",
      "touch -r levels/second.txt /workspace/scratch/old-time",
      "printf '5' > levels/second.txt", "cp levels/second.txt /workspace/output/game-v2.bin",
      "touch -r /workspace/scratch/old-time levels/second.txt",
    ].join("\n"));
    assert.deepEqual([...second.work!.changed.keys()], ["levels/second.txt", "variants/blue/skin.txt", "variants/gold/skin.txt"]);
    repo.complete(next.id, second);
    assert.equal(repo.download(bot, user, initial.id, 0)?.content.byteLength, 17 * 1024 * 1024);
    assert.equal(Buffer.from(repo.download(bot, user, next.id, 0)!.content).toString(), "5");

    const failed = invoke("try another change");
    await assert.rejects(execute(failed, "printf 'bad change' > levels/second.txt", false));
    repo.fail(failed.id, "model");
    const check = invoke("continue the earlier version");
    assert.equal(Buffer.from(check.input.work!.read("levels/second.txt")).toString(), "5");
    assert.equal(Buffer.from(check.input.work!.read("variants/blue/skin.txt")).toString(), "gold");
    assert.equal(Buffer.from(check.input.work!.read("variants/gold/skin.txt")).toString(), "blue");
    repo.cancel(bot, user, check.id);
    for (const [caller, chat] of [[user, randomUUID()], ["other-user", conversationId]] as const) {
      const unrelated = invoke("new chat", chat, caller);
      assert.deepEqual(unrelated.input.work?.entries, []);
      assert.throws(() => unrelated.input.work!.read("levels/second.txt"), /不在/);
      repo.cancel(bot, caller, unrelated.id);
    }
    repo.deleteConversations(bot, user, conversationId);
    assert.equal(plane.database.sql.prepare("SELECT count(*) AS n FROM bot_retained_items WHERE kind='workspace'").get()?.n, 0);
    assert.equal(plane.database.sql.prepare("SELECT bytes FROM bot_file_usage").get()?.bytes, 0);
  } finally {
    plane.database.close();
    await projectContainers.removeProject(botContainerRoot(directory), engine);
    await rm(directory, { recursive: true, force: true });
  }
});
