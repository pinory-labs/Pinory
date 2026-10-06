import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { invalidatePluginUiRuntime, isPluginUiActionPayloadValid, loadPluginUiRuntime } from "./plugin-ui-runtime.ts";

declare global {
  var __piAgentUiRuntimeLoads: number | undefined;
  var __piAgentUiRuntimeOrder: string[] | undefined;
}

test("lazy Pinory UI runtime registration is shared and invalidatable", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-runtime-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const pluginDir = join(agentDir, "extensions", "runtime-demo");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id: "runtime-demo", runtimeEntries: ["runtime.mjs"] }), "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "runtime-demo": { enabled: true } } } }), "utf8");
    writeFileSync(join(pluginDir, "runtime.mjs"), `
      globalThis.__piAgentUiRuntimeLoads = (globalThis.__piAgentUiRuntimeLoads || 0) + 1;
      export default { register(api) {
        api.registerControlUiDescriptor({ id: "browser", surface: "session", label: "Browser", placement: "right", entry: "panel.html" });
        api.registerSessionAction({ id: "refresh", handler: () => ({ ok: true }) });
      } };
    `, "utf8");
    writeFileSync(join(pluginDir, "panel.html"), "<html></html>", "utf8");

    const first = await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-demo" });
    const second = await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-demo" });
    assert.equal(first, second);
    assert.equal(first?.descriptors[0]?.id, "browser");
    assert.equal(first?.sessionActions[0]?.id, "refresh");
    assert.equal(globalThis.__piAgentUiRuntimeLoads, 1);

    invalidatePluginUiRuntime(pluginDir);
    const third = await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-demo" });
    assert.notEqual(third, first);
    assert.equal(globalThis.__piAgentUiRuntimeLoads, 2);
  } finally {
    delete globalThis.__piAgentUiRuntimeLoads;
    rmSync(root, { recursive: true, force: true });
  }
});

test("disabled runtime is not loaded", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-runtime-disabled-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const pluginDir = join(agentDir, "extensions", "runtime-disabled");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id: "runtime-disabled", runtimeEntries: ["runtime.mjs"] }), "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "runtime-disabled": { enabled: false } } } }), "utf8");
    writeFileSync(join(pluginDir, "runtime.mjs"), "throw new Error('must not load')", "utf8");
    assert.equal(await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-disabled" }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("multiple runtime entries share Pinory config, routes, and media registration", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-runtime-multi-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const pluginDir = join(agentDir, "extensions", "runtime-multi");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({
      id: "runtime-multi",
      runtimeEntries: ["first.mjs", "second.mjs"]
    }), "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
      plugins: { entries: { "runtime-multi": { enabled: true, config: { mode: "test" } } } }
    }), "utf8");
    writeFileSync(join(pluginDir, "first.mjs"), `
      export default { register(api) {
        globalThis.__piAgentUiRuntimeOrder = [...(globalThis.__piAgentUiRuntimeOrder || []), "first"];
        if (api.pluginConfig.mode !== "test") throw new Error("plugin config missing");
        if (api.session !== undefined || api.on !== undefined) throw new Error("obsolete runtime facade");
        api.registerControlUiDescriptor({ id: "status", surface: "session", label: "Status", placement: "session-sidebar" });
        api.registerSessionAction({ id: "refresh", handler: () => ({ result: { refreshed: true } }) });
      } };
    `, "utf8");
    writeFileSync(join(pluginDir, "second.mjs"), `
      export function register(api) {
        globalThis.__piAgentUiRuntimeOrder = [...(globalThis.__piAgentUiRuntimeOrder || []), "second"];
        api.registerHttpRoute({ path: "/state", auth: "gateway", handler() {} });
        api.registerHostedMediaResolver((url) => url === "demo://shot" ? "C:/media/shot.png" : null);
        api.registerSessionAction({ id: "close", handler: () => ({ ok: true }) });
      }
    `, "utf8");

    assert.equal(globalThis.__piAgentUiRuntimeOrder, undefined);
    const runtime = await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-multi" });
    assert.deepEqual(globalThis.__piAgentUiRuntimeOrder, ["first", "second"]);
    assert.deepEqual(runtime?.descriptors.map((item) => item.id), ["status"]);
    assert.deepEqual(runtime?.sessionActions.map((item) => item.id), ["refresh", "close"]);
    assert.deepEqual(runtime?.httpRoutes.map((item) => item.path), ["/state"]);
    assert.equal(await runtime?.hostedMediaResolvers[0]?.("demo://shot"), "C:/media/shot.png");
    assert.deepEqual(runtime?.diagnostics, []);
  } finally {
    delete globalThis.__piAgentUiRuntimeOrder;
    rmSync(root, { recursive: true, force: true });
  }
});

test("session action schemas validate payloads without running a plugin handler", () => {
  const schema = {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
    additionalProperties: false
  };
  assert.equal(isPluginUiActionPayloadValid(schema, { command: "refresh" }), true);
  assert.equal(isPluginUiActionPayloadValid(schema, {}), false);
  assert.equal(isPluginUiActionPayloadValid(false, { command: "refresh" }), false);
  assert.equal(isPluginUiActionPayloadValid(undefined, undefined), true);
});

test("invalid session action schema is diagnosed and not registered", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-runtime-schema-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const pluginDir = join(agentDir, "extensions", "runtime-schema");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id: "runtime-schema", runtimeEntries: ["runtime.mjs"] }), "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "runtime-schema": { enabled: true } } } }), "utf8");
    writeFileSync(join(pluginDir, "runtime.mjs"), `
      export default { register(api) {
        api.registerSessionAction({ id: "invalid", schema: "not-a-schema", handler: () => ({ ok: true }) });
      } };
    `, "utf8");

    const runtime = await loadPluginUiRuntime({ projectDir, agentDir, pluginId: "runtime-schema" });
    assert.deepEqual(runtime?.sessionActions, []);
    assert.match(runtime?.diagnostics[0]?.message ?? "", /JSON schema object or boolean/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
