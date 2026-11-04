import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { globalSettingsFile } from "../paths.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { disposeExtensionModules } from "../extension-module-host.ts";
import { projectContainers } from "../security/sandbox/project-containers.ts";
import { getRunnerCapabilities } from "../security/runner.ts";
import { writeAppSettings } from "./registry.ts";
import { appDiagnostics, appMcp, closeAppConnection, openAppConnection, runAppOperation } from "./service.ts";
import { createExtensionDataDirectories } from "../extension-data-context.ts";

const image = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);

test("built-in Apps read state and reuse their Worker across close/reopen in both execution modes", {
  skip: !image ? "Set PINORY_TEST_SUPERVISOR_IMAGE to run real isolated App checks" : !available ? "No container runtime configured" : false,
  timeout: 180_000
}, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-app-reuse-"));
  mkdirSync(dirname(globalSettingsFile), { recursive: true });
  if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
  for (let index = 0; index < 40; index++) writeFileSync(join(project, `entry-${index}.txt`), "fixture");
  try {
    for (const executionMode of ["host-unrestricted", "project-isolated"] as const) {
      writeProjectRuntimeSettings(project, { executionMode, approvalMode: "trusted" });
      writeAppSettings(project, ["pinory-tasks", "pinory-files"].map(packageId => ({ packageId, scope: "project", enabled: true })));
      for (const [id, view, uri] of [["pinory-tasks", "tasks", "tasks://project/state"], ["pinory-files", "files", "files://project/state"]]) {
        const first = openAppConnection(project, "fixture", `${id}:${view}`);
        const start = performance.now();
        try {
          const client = await runAppOperation(first.token, "mcp", undefined, async done => {
            const client = await appMcp(first.token); done("succeeded"); return client;
          });
          const readyMs = performance.now() - start;
          const readStart = performance.now();
          const read = () => runAppOperation(first.token, "mcp", undefined, async done => {
            const state = await client.readResource!({ uri: uri! }); done("succeeded"); return state;
          });
          const states = await Promise.all([read(), read()]);
          for (const state of states) {
            const content = state.contents.find(item => "text" in item);
            assert.ok(content && "text" in content);
            const value = JSON.parse(content.text as string);
            if (id === "pinory-files") assert.equal(value.entries.filter((entry: { name: string }) => /^entry-\d+\.txt$/.test(entry.name)).length, 40);
            else assert.ok(Array.isArray(value.tasks));
          }
          const readMs = performance.now() - readStart;
          const worker = appDiagnostics(project, first.instanceId).runtimes[0]?.id;
          assert.ok(worker);
          closeAppConnection(first.token, { keepWarm: true });
          const second = openAppConnection(project, "fixture", `${id}:${view}`);
          try {
            const reopenStart = performance.now();
            assert.equal(await appMcp(second.token), client);
            await client.readResource!({ uri: uri! });
            assert.equal(appDiagnostics(project, second.instanceId).runtimes[0]?.id, worker);
            t.diagnostic(JSON.stringify({ executionMode, id, readyMs: Math.round(readyMs), readMs: Math.round(readMs), reopenMs: Math.round(performance.now() - reopenStart) }));
          } finally { closeAppConnection(second.token); }
        } finally { closeAppConnection(first.token); }
      }
      await disposeExtensionModules(undefined, project);
    }
  } finally {
    await disposeExtensionModules(undefined, project);
    await projectContainers.removeProject(project);
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const packageSource = process.env.PINORY_TEST_APP_PACKAGE?.trim();

test("an installed App opens and reuses its Worker in both modes with optional readonly business verification", {
  skip: !packageSource ? "Set PINORY_TEST_APP_PACKAGE to check an installed extension without modifying it"
    : !image || !available ? "A Supervisor test image and container runtime are required" : false,
  timeout: 360_000
}, async t => {
  const manifest = JSON.parse(readFileSync(join(packageSource!, "app.json"), "utf8"));
  const definition = manifest.apps[0];
  const project = mkdtempSync(join(tmpdir(), "pinory-installed-app-"));
  try {
    cpSync(packageSource!, join(project, ".pi/apps", manifest.id), { recursive: true,
      filter: path => basename(path) !== ".git" });
    mkdirSync(dirname(globalSettingsFile), { recursive: true });
    if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
    const configSource = process.env.PINORY_TEST_APP_CONFIG?.trim();
    if (configSource) {
      const data = createExtensionDataDirectories({ projectDir: project, extensionId: manifest.id, extensionKind: "app" });
      copyFileSync(configSource, join(data.project!, "config.json"));
    }
    for (const executionMode of ["host-unrestricted", "project-isolated"] as const) {
      writeProjectRuntimeSettings(project, { executionMode, approvalMode: "trusted" });
      writeAppSettings(project, [{ packageId: manifest.id, scope: "project", enabled: true }]);
      const connection = openAppConnection(project, "fixture", `${manifest.id}:${definition.id}`);
      try {
        const start = performance.now();
        const operation = <T>(run: () => Promise<T>) => runAppOperation(connection.token, "mcp", undefined, async done => {
          const result = await run(); done("succeeded"); return result;
        });
        const client = await operation(() => appMcp(connection.token));
        const ui = await operation(() => client.readResource!({ uri: definition.resourceUri }));
        assert.ok(ui.contents.some(item => "text" in item && item.text.length > 0));
        const readyMs = Math.round(performance.now() - start);
        const toolName = process.env.PINORY_TEST_APP_READ_TOOL?.trim();
        let readMs: number | undefined;
        if (toolName) {
          const tool = (await operation(() => client.listTools())).find(item => item.name === toolName);
          assert.equal(tool?.annotations?.readOnlyHint, true, "only an explicitly declared readonly tool may run in this check");
          const readStart = performance.now();
          const result = await operation(() => client.callTool({ name: toolName, arguments: {} }));
          assert.notEqual(result.isError, true);
          readMs = Math.round(performance.now() - readStart);
        }
        const worker = appDiagnostics(project, connection.instanceId).runtimes[0]?.id;
        assert.ok(worker);
        closeAppConnection(connection.token, { keepWarm: true });
        const reopened = openAppConnection(project, "fixture", `${manifest.id}:${definition.id}`);
        try {
          const reopenStart = performance.now();
          assert.equal(await appMcp(reopened.token), client);
          await client.readResource!({ uri: definition.resourceUri });
          assert.equal(appDiagnostics(project, reopened.instanceId).runtimes[0]?.id, worker);
          t.diagnostic(JSON.stringify({ id: manifest.id, executionMode, readyMs, readMs,
            reopenMs: Math.round(performance.now() - reopenStart) }));
        } finally { closeAppConnection(reopened.token); }
      } finally { closeAppConnection(connection.token); }
      await disposeExtensionModules(undefined, project);
    }
  } finally {
    await disposeExtensionModules(undefined, project);
    await projectContainers.removeProject(project);
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
