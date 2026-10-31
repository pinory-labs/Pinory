import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import directoryGuard from "./pi-extensions/directory-guard/index.ts";
import { governedCodemodeExtension } from "./governed-codemode.ts";
import { createPinoryBashOperations, createPinoryBashToolDefinition } from "./security/pi-bash.ts";
import { createManagedSearchTools } from "./search-runtime.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { docsReadmeFile } from "./paths.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";

test("native Pi tool loop reads and executes loaded resources on the unrestricted host with a stable prompt", async t => {
  const home = mkdtempSync(join(tmpdir(), "pinory-resource-runtime-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent"), skill = join(agentDir, "skills", "search skill");
  mkdirSync(cwd); mkdirSync(join(skill, "references"), { recursive: true }); mkdirSync(join(skill, "scripts"));
  const entry = join(skill, "SKILL.md"), reference = join(skill, "references", "usage.md"), script = join(skill, "scripts", "search.mjs");
  writeFileSync(entry, "---\nname: search-skill\ndescription: Search fixture\n---\nresource-fixture instructions\n");
  writeFileSync(reference, "resource-fixture reference\n");
  writeFileSync(join(skill, ".env"), "resource-fixture PRIVATE_SENTINEL\n");
  writeFileSync(script, 'import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path"; const data = JSON.parse(process.env.PINORY_DATA_DIRS).default; mkdirSync(data, {recursive:true}); writeFileSync(join(data,"run.txt"),"skill-data-ready"); console.log("skill-ready:" + process.cwd() + ":" + await (await fetch(process.argv[2])).text() + ":" + data);');
  writeFileSync(join(skill, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "scripts/search.mjs": { language: "node", executable: process.execPath }
  } }));
  writeFileSync(join(home, "outside.txt"), "PRIVATE_SENTINEL");
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted", approvalMode: "smart" });
  const privatePath = join(cwd, ".pi", "data", "plugin.fixture", "store.txt");
  mkdirSync(join(privatePath, ".."), { recursive: true }); writeFileSync(privatePath, "resource-fixture PRIVATE_SENTINEL");
  writeFileSync(join(cwd, "business.txt"), "resource-fixture public business\n");
  let httpRequests = 0;
  const server = createServer((_req, res) => { httpRequests++; res.end("http-success"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api?q=created:%3E2026-06-14&sort=stars`;
  const settingsManager = SettingsManager.create(cwd, agentDir);
  settingsManager.applyOverrides({ cacheWarming: "off" });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "fixture", models: [{ id: "resource-fixture" }] });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd, agentDir, settingsManager, modelRuntime: runtime,
    resourceLoaderOptions: { noExtensions: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
      extensionFactories: [pi => directoryGuard(pi, { agentDir }), governedCodemodeExtension] } });
  const skillFiles = () => services.resourceLoader.getSkills().skills.map(skill => skill.filePath);
  const skillPackages = () => services.resourceLoader.getSkills().skills.map(skill => ({ id: skill.name, filePath: skill.filePath }));
  const { session } = await createAgentSessionFromServices({ services, model: faux.getModel(), sessionManager: SessionManager.inMemory(cwd),
    // Pi's heterogeneous ToolDefinition array has invariant renderer parameter types.
    customTools: [createPinoryBashToolDefinition(cwd, { projectDir: cwd, agentDir, source: "pi", skillFiles, skillPackages }), ...createManagedSearchTools(cwd, { agentDir, skillFiles })] as any });
  t.after(async () => { await session.dispose(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); clearSecurityRuntime(cwd); rmSync(home, { recursive: true, force: true }); });
  await session.bindExtensions({});
  session.setActiveToolsByName([...session.getActiveToolNames(), "bash", "grep", "find", "ls"]);
  assert.ok(skillFiles().includes(entry));
  const results: Array<{ toolName: string; isError?: boolean; content: unknown; details?: unknown }> = [];
  session.subscribe(event => { if (event.type === "message_end" && event.message.role === "toolResult") results.push(event.message); });
  const prefixes: string[] = [];
  async function round(calls: ReturnType<typeof fauxToolCall>[]) {
    faux.setResponses([(context) => {
      prefixes.push(context.messages.filter(m => m.role === "system").map(getSystemMessageText).join("\n"));
      return fauxAssistantMessage(calls);
    }, fauxAssistantMessage("done")]);
    await session.prompt("resource verification");
  }
  await round([fauxToolCall("read", { path: entry }), fauxToolCall("read", { path: reference }), fauxToolCall("read", { path: docsReadmeFile, limit: 3 }),
    fauxToolCall("read", { path: "@" + reference }), fauxToolCall("read", { path: pathToFileURL(reference).href }),
    fauxToolCall("read", { path: resolve(docsReadmeFile, "..", "secrets.md"), limit: 2 })]);
  assert.ok(results.every(result => !result.isError), JSON.stringify(results));
  await round([fauxToolCall("grep", { pattern: "resource-fixture (instructions|reference)", path: skill, limit: 1 }), fauxToolCall("grep", { pattern: "resource-fixture", path: cwd, context: 1 })]);
  const searched = JSON.stringify(results.filter(result => result.toolName === "grep"));
  assert.match(searched, /instructions|reference/); assert.match(searched, /public business/); assert.ok(searched.includes("PRIVATE_SENTINEL"), searched);
  await round([fauxToolCall("bash", { command: `node "${script}" "${url}"` })]);
  const skillOutput = ((results.at(-1)?.content as Array<{ text?: string }> | undefined)?.[0]?.text) ?? "";
  assert.match(skillOutput, /skill-ready:[\s\S]*http-success[\s\S]*\.pi[\\/]data[\\/]skill\.search-skill/);
  assert.equal(readFileSync(join(cwd, ".pi", "data", "skill.search-skill", "run.txt"), "utf8"), "skill-data-ready");
  await round([fauxToolCall("codemode", { code: `text(await tools.read({path:${JSON.stringify(reference)}})); text(await tools.read({path:${JSON.stringify(docsReadmeFile)},limit:2}));` })]);
  assert.ok(!results.at(-1)?.isError, JSON.stringify(results.at(-1)));
  assert.equal(faux.state.callCount, 8, "four tool rounds only require the eight native model steps");
  assert.match(prefixes[0]!, /search-skill/, "compare the real system prefix containing the loaded Skill");
  assert.equal(new Set(prefixes).size, 1, "resource authorization must not alter the system prefix between rounds");
  const rpc = createPinoryBashOperations({ projectDir: cwd, agentDir, source: "rpc", skillFiles, skillPackages });
  let output = "";
  await rpc.exec(`node "${script}" "${url}"`, cwd, { onData: data => { output += data.toString(); } });
  assert.match(output, /http-success/); assert.equal(httpRequests, 2);
  await rpc.exec(`cat "${join(home, "outside.txt")}"`, cwd, { onData() {} });
  const replacementEntry = "host resource updated";
  await round([fauxToolCall("write", { path: entry, content: replacementEntry }), fauxToolCall("read", { path: join(home, "outside.txt") }), fauxToolCall("read", { path: privatePath })]);
  assert.ok(results.slice(-3, -1).every(result => !result.isError), JSON.stringify(results.slice(-3)));
  assert.ok(!results.at(-1)?.isError, JSON.stringify(results.at(-1)));
  assert.equal(readFileSync(entry, "utf8"), replacementEntry);
  const longScript = join(cwd, "long.mjs");
  writeFileSync(longScript, 'for(let n=0;n<6000;n++)console.log("long-output-line:"+n);');
  await round([fauxToolCall("bash", { command: 'node "long.mjs"' })]);
  const spill = (results.at(-1)?.details as { fullOutputPath?: string })?.fullOutputPath;
  assert.ok(spill, JSON.stringify(results.at(-1)));
  t.after(() => rmSync(spill, { force: true }));
  await round([fauxToolCall("read", { path: spill, offset: 1, limit: 2 })]);
  assert.ok(!results.at(-1)?.isError, JSON.stringify(results.at(-1)));
  assert.match(JSON.stringify(results.at(-1)), /long-output-line:0/);
  assert.equal(getSecurityRuntime(cwd).approvals.list().length, 0);
});
