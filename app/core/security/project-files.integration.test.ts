import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProjectFilesystemTools } from "./project-files.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { agentResources, markAgentResourceRead } from "../agent-resources.ts";
import { withSecurityContext } from "./context.ts";
import { ExecutionPathContext } from "./execution-path-context.ts";
import { ExecutionRunner, getRunnerCapabilities } from "./runner.ts";
import { getSecurityRuntime, clearSecurityRuntime } from "./runtime.ts";
import { projectContainers } from "./sandbox/project-containers.ts";
import { flushSecurityAuditLogs } from "./audit.ts";
import { agentDir, docsReadmeFile } from "../paths.ts";
import { runExtensionConfigPanelProcess } from "../extension-config-panel.ts";
import { WorkspaceThemeResources } from "../workspace-theme-resources.ts";
import { interfaceLocaleStore } from "../interface-locales.ts";

const image = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);

test("production Agent file tools keep references across native/Docker/native and separate file grants from cwd", {
  skip: !image ? "Set PINORY_TEST_SUPERVISOR_IMAGE" : !available ? "Docker unavailable" : false,
  timeout: 180_000
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-unified-path-中文 "));
  const skill = join(root, ".pi", "skills", "fixture");
  const entry = join(skill, "SKILL.md");
  mkdirSync(join(agentDir, "skills"), { recursive: true });
  const globalRoot = mkdtempSync(join(agentDir, "skills", "pinory-resource-中文 "));
  const globalEntry = join(globalRoot, "GlobalSkill", "SKILL.md");
  mkdirSync(join(globalRoot, "GlobalSkill"));
  writeFileSync(globalEntry, "GLOBAL uppercase Skill resource");
  mkdirSync(skill, { recursive: true });
  writeFileSync(entry, "---\nname: fixture\ndescription: unified path fixture\n---\nRead reports/结果.csv\n");
  writeFileSync(join(skill, "private.env"), "not a Skill resource");
  const call = (mode: "host-unrestricted" | "project-isolated", action: () => Promise<void>) => {
    writeProjectRuntimeSettings(root, { executionMode: mode, approvalMode: "trusted" });
    return withSecurityContext({ projectDir: root, sessionId: "unified-path",
      constraints: mode === "project-isolated" ? { runner: "isolated-strict", containerImage: image!, network: "deny", timeoutMs: 30_000 } : {} }, action);
  };
  const tools = () => new Map(createProjectFilesystemTools({ projectDir: root, sessionId: "unified-path", skillFiles: () => [entry, globalEntry] }).map(tool => [tool.name, tool]));
  const themes = new WorkspaceThemeResources().withProject(root);
  const authorTheme = async (id: string) => {
    const current = tools();
    const path = `.pi/themes/${id}/theme.json`;
    const content = JSON.stringify({ format: "pinory-workspace-theme", schemaVersion: 4, id, name: "Draft", frontend:{sdk:1,html:"index.html",script:"main.js"} });
    await current.get("write")!.execute(`${id}-write`, { path, content });
    assert.equal(themes.get(`project/${id}`)?.theme.name, "Draft");
    await current.get("edit")!.execute(`${id}-edit`, { path, edits: [{ oldText: "Draft", newText: "Desk" }] });
    assert.equal(themes.get(`project/${id}`)?.theme.name, "Desk");
    assert.equal(themes.get(`global/${id}`), undefined);
  };
  const text = (result: any) => result.content.filter((block: any) => block.type === "text").map((block: any) => block.text).join("\n");
  const largePath = "reports/large.txt";
  const assertLargeRead = async () => {
    const result = await tools().get("read")!.execute("large-read", { path: largePath, offset: 2, limit: 1 });
    assert.match(text(result), /^second line\n/);
    assert.ok(JSON.stringify(result).length < 1024);
  };
  let identity: unknown;
  try {
    await call("host-unrestricted", async () => {
      await authorTheme("native-theme");
      const result = await tools().get("write")!.execute("native-write", { path: "./reports/结果.csv", content: "native first\n" });
      identity = result.details.file;
      assert.equal(result.details.file.path, "reports/结果.csv");
      assert.match(text(result), /reports\/结果.csv/);
      writeFileSync(join(root, largePath), "first line\nsecond line\n");
      truncateSync(join(root, largePath), 40 * 1024 * 1024);
      await assertLargeRead();
    });
    await call("project-isolated", async () => {
      const current = tools();
      await authorTheme("isolated-theme");
      const { sourceVersion } = (await interfaceLocaleStore.read(["en"])).catalogs.en!;
      await current.get("write")!.execute("locale-language", { path: ".pi/locales/de/language.json",
        content: JSON.stringify({ language: "de", name: "Deutsch", sourceVersion }) });
      await current.get("write")!.execute("locale-label", { path: ".pi/locales/de/chat.json",
        content: JSON.stringify({ chat: "Unterhaltung", safeTitle: "Project override" }) });
      const translated = await interfaceLocaleStore.read(["de"], { projectDir: root });
      assert.equal(translated.workspaceCatalogs?.de?.messages.chat, "Unterhaltung");
      assert.equal(translated.workspaceCatalogs?.de?.messages.safeTitle, undefined);
      assert.equal((await interfaceLocaleStore.read(["de"])).workspaceCatalogs, undefined);
      t.diagnostic("native and isolated Agent theme writes, edits and project-only translations passed");
      await assertLargeRead();
      for (const path of ["reports/结果.csv", "./reports/结果.csv", "/workspace/reports/../reports/结果.csv"]) {
        const result = await current.get("read")!.execute("docker-read", { path });
        assert.match(text(result), /native first/);
        assert.deepEqual(result.details.file, identity);
      }
      // This is the original failing full pipeline, not just policy evaluation.
      const result = await current.get("read")!.execute("skill-read", { path: ".pi/skills/fixture/SKILL.md" });
      assert.match(text(result), /Read reports/);
      const resourcePaths = new ExecutionPathContext(root, { resources: agentResources([entry, globalEntry], { projectDir: root }) });
      assert.match(text(await current.get("read")!.execute("global-skill", { path: resourcePaths.executionPath(globalEntry) })), /GLOBAL uppercase/);
      assert.match(text(await current.get("read")!.execute("public-docs", { path: resourcePaths.executionPath(docsReadmeFile) })), /Pinory/);
      const request = markAgentResourceRead({ projectDir: root, source: "pi" as const, capability: "file-read" as const,
        operation: "agent.read", resource: entry }, agentResources([entry], { projectDir: root }));
      const authorization = await authorizeExecutionAsync(request);
      assert.deepEqual(authorization.result.snapshot.effectiveConstraints.roots?.map(value => value.toLowerCase()), [entry.toLowerCase()]);
      const runner = new ExecutionRunner(getSecurityRuntime(root).broker);
      const worker = await runner.startFilesystem({ authorization, paths: new ExecutionPathContext(root) });
      try {
        const response = new Promise<any>(resolveResponse => worker.child.stdout.once("data", chunk => resolveResponse(JSON.parse(String(chunk)))));
        worker.child.stdin.write(JSON.stringify({ id: 1, operation: "readText", path: "/workspace/.pi/skills/fixture/private.env" }) + "\n");
        const denied = await response;
        assert.equal(denied.ok, false);
        assert.equal(denied.error.code, "EACCES");
      } finally { await worker.terminate(); }
      const system = await current.get("read")!.execute("system-read", { path: "/etc/os-release" });
      assert.match(text(system), /Debian|Ubuntu|Linux/);
      const edited = await current.get("edit")!.execute("docker-edit", { path: "reports/结果.csv", edits: [{ oldText: "native first", newText: "docker edited" }] });
      assert.ok(edited.details.patch.startsWith("--- reports/结果.csv\n+++ reports/结果.csv\n"));
      assert.match(text(await current.get("ls")!.execute("docker-ls", { path: "./reports" })), /结果.csv/);
      assert.match(text(await current.get("find")!.execute("docker-find", { path: "reports", pattern: "*.csv" })), /结果.csv/);
      assert.match(text(await current.get("grep")!.execute("docker-grep", { path: "reports", pattern: "docker edited" })), /docker edited/);
      for (const kind of ["app", "plugin"] as const) {
        const packageDir = join(root, ".pi", kind === "app" ? "apps" : "extensions", "panel-fixture");
        mkdirSync(packageDir, { recursive: true });
        const entryPath = join(packageDir, "Panel.mjs");
        writeFileSync(entryPath, "import {readFileSync} from 'node:fs';let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),project:context.projectDir,text:readFileSync('reports/结果.csv','utf8'),data:context.dataDir}));");
        const panel = JSON.parse(await runExtensionConfigPanelProcess({ projectDir: root, packageDir, entryPath, kind,
          id: "panel-fixture", installationScope: "project", panel: { entry: "unused.html", rpcEntry: "Panel.mjs" }, input: {} }));
        assert.equal(panel.cwd, "/workspace");
        assert.equal(panel.project, "/workspace");
        assert.equal(panel.text, "docker edited\n");
        assert.equal(panel.data, `/workspace/.pi/data/${kind}.panel-fixture`);
      }
      assert.equal(projectContainers.status().filter(entry => entry.project === root).length, 1);
      t.diagnostic("all six production file tools, exact Skill grant and target-native system read passed");
    });
    await call("host-unrestricted", async () => {
      const result = await tools().get("read")!.execute("native-again", { path: "reports/结果.csv" });
      assert.match(text(result), /docker edited/);
      assert.deepEqual(result.details.file, identity);
      assert.equal(readFileSync(join(root, "reports", "结果.csv"), "utf8"), "docker edited\n");
    });
  } finally {
    await projectContainers.removeProject(root);
    clearSecurityRuntime(root);
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true });
    rmSync(globalRoot, { recursive: true, force: true });
  }
});
