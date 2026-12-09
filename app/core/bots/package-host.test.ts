import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotPackageHost } from "./package-host.ts";
import type { BotExtensionConfigState } from "./configuration-snapshot.ts";
import type { UiExtensionManifest } from "../types.ts";
import { botWorkRoot } from "./workspace-contract.ts";

function temporaryData(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-sdk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Bot packages can read their own layered settings but cannot enumerate or query another extension", async t => {
  const manifest = {
    id: "report", format: "plugin", lifecycle: "static", skills: [], dataScopes: [], runtimeEntries: [],
    projectServices: {}, serverApis: {}, uiPanels: [], channels: {}, toolMetadata: {}, capabilitySets: [],
  } as unknown as UiExtensionManifest;
  const config: BotExtensionConfigState = {
    system: { format: "csv" }, global: { separator: "," }, project: { separator: ";" },
    globalEffective: { format: "csv", separator: "," }, effective: { format: "csv", separator: ";" },
    globalSettingsPath: "/workspace/config/global/settings.json",
    projectSettingsPath: "/workspace/config/project/settings.json",
  };
  const host = new BotPackageHost(AbortSignal.timeout(5000), [], { runtimeDataRoot: temporaryData(t) });
  try {
    const open = host.register({ kind: "plugin", id: "report", directory: "/workspace/package/extensions/extension-1", manifest, config });
    const api = open();
    assert.equal(host.registry.get({ extensionId: "report", extensionKind: "plugin" }), api);
    assert.deepEqual(api.extensions.readConfigState(botWorkRoot, "report", manifest, "plugin"), config);
    assert.deepEqual(api.extensions.discoverResources({ cwd: botWorkRoot, agentDir: "/workspace/scratch" })
      .map(resource => resource.manifest.id), ["report"]);
    assert.throws(() => api.extensions.readConfigState(botWorkRoot, "other", manifest, "plugin"), /Bot|无权|权限/);
    assert.deepEqual(api.extensions.discoverResources({ cwd: "/workspace", agentDir: "/workspace/scratch" }), []);
    assert.equal(api.paths.agentDir, api.agentDir);
    assert.equal(api.channel.getTurnContext(), undefined);
    const { list } = api.agent;
    await assert.rejects(list(), { code: "EXTENSION_HOST_ACCESS_DENIED" });
    assert.equal((await api.capabilities()).capabilities.agent.available, false);
    assert.equal((await api.capabilities()).capabilities.dataDirectories.available, true);
    const release = api.locks.release;
    const lease = await api.locks.acquire("state");
    await assert.rejects(api.locks.acquire("state", { wait: false }), /正在执行/);
    const other = host.register({ kind: "plugin", id: "other", directory: "/workspace/package/extensions/extension-2",
      manifest: { ...manifest, id: "other" }, config })();
    await assert.rejects(other.locks.release(lease), /another extension/);
    const otherLease = await other.locks.acquire("state", { wait: false });
    await other.locks.release(otherLease);
    await release(lease);
    const active = await api.locks.acquire("state", { wait: false });
    const waiting = assert.rejects(api.locks.acquire("state"), { name: "AbortError" });
    await host.close();
    await waiting;
    await api.locks.release(active);
  } finally { await host.close(); }
});

test("Bot extension inference uses the selected Bot model and cannot select another Agent or provider", async t => {
  const calls: unknown[] = [];
  const host = new BotPackageHost(AbortSignal.timeout(5000), [], {
    runtimeDataRoot: temporaryData(t),
    async inference(request, signal) {
      signal?.throwIfAborted();
      calls.push(request);
      return { text: "polished", model: { provider: "author-model", id: "model-1" }, usage: { totalTokens: 4 } };
    },
  });
  const manifest = {
    id: "report", format: "plugin", lifecycle: "static", skills: [], dataScopes: [], runtimeEntries: [],
    projectServices: {}, serverApis: {}, uiPanels: [], channels: {}, toolMetadata: {}, capabilitySets: [],
  } as unknown as UiExtensionManifest;
  const config = {
    system: {}, global: {}, project: {}, globalEffective: {}, effective: {},
    globalSettingsPath: "/workspace/config/global/settings.json",
    projectSettingsPath: "/workspace/config/project/settings.json",
  } as BotExtensionConfigState;
  try {
    const api = host.register({ kind: "plugin", id: "report", directory: "/workspace/package/extensions/extension-1", manifest, config })();
    assert.deepEqual(await api.ai.generate({ prompt: "rewrite this", systemPrompt: "Be concise" }), {
      text: "polished", model: { provider: "author-model", id: "model-1" }, usage: { totalTokens: 4 },
    });
    assert.deepEqual(calls, [{ prompt: "rewrite this", systemPrompt: "Be concise", maxTokens: undefined }]);
    await assert.rejects(api.ai.generate({ prompt: "rewrite this", provider: "other", modelId: "other-model" }), /项目宿主权限/);
    await assert.rejects(api.ai.generate({ prompt: "rewrite this", agentId: "other-agent" }), /项目宿主权限/);
  } finally { await host.close(); }
});
