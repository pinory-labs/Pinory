import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { snapshotBotExtensionConfig } from "./configuration-snapshot.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import type { UiExtensionManifest } from "../types.ts";

function resource(): ExtensionResource {
  const manifest = {
    id: "config-fixture", format: "plugin", lifecycle: "static", skills: [], dataScopes: [], runtimeEntries: [],
    projectServices: {}, serverApis: {}, uiPanels: [], channels: {}, toolMetadata: {}, capabilitySets: [],
    configSchema: { type: "object", additionalProperties: false, required: ["apiKey"], properties: {
      label: { type: "string", default: "系统默认" },
      endpoint: { type: "string", default: "https://api.example.test/v1" },
      callbackPath: { type: "string", format: "pinory-route-path", default: "/pi-channels/feishu" },
      temporaryCredentialsEnabled: { type: "boolean", default: false },
      tokenEndpoint: { type: "string", default: "" },
      signedEndpoint: { type: "string", default: "" },
      limits: { type: "object", properties: { rows: { type: "number", default: 10 } } },
      apiKey: { type: "string", default: "" },
      projectFile: { type: "string", default: "" },
    } },
    uiHints: { "limits.rows": {}, apiKey: { sensitive: true } },
  } as unknown as UiExtensionManifest;
  return { kind: "plugin", path: "fixture", scope: "project", enabled: true, manifest };
}

test("Bot extension configuration resolves all three Agent layers and strips secrets and host paths", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-config-"));
  const global = join(root, "global"), project = join(root, "project");
  try {
    mkdirSync(global, { recursive: true });
    mkdirSync(join(project, ".pi"), { recursive: true });
    writeFileSync(join(global, "settings.json"), JSON.stringify({ plugins: { entries: {
      "config-fixture": { config: { label: "全局值", limits: { rows: 20 }, apiKey: "sk-live-secret" } },
    } } }));
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
      "config-fixture": { config: { label: "项目值", projectFile: join(project, "private.db"),
        temporaryCredentialsEnabled: true, callbackPath: "/custom/feishu/callback",
        tokenEndpoint: "https://api.example.test/v1?access_token=private-token",
        signedEndpoint: "https://user:password@api.example.test/v1" } },
    } } }));
    const result = snapshotBotExtensionConfig(project, resource(), global);
    assert.deepEqual(result.state.system, { label: "系统默认", endpoint: "https://api.example.test/v1", callbackPath: "/pi-channels/feishu",
      temporaryCredentialsEnabled: false,
      tokenEndpoint: "", signedEndpoint: "", limits: { rows: 10 }, projectFile: "" });
    assert.deepEqual(result.state.global, { label: "全局值", limits: { rows: 20 } });
    assert.deepEqual(result.state.project, { label: "项目值", projectFile: "", callbackPath: "/custom/feishu/callback",
      temporaryCredentialsEnabled: true,
      tokenEndpoint: "", signedEndpoint: "" });
    assert.equal(result.state.globalEffective.label, "全局值");
    assert.deepEqual(result.state.effective, { label: "项目值", endpoint: "https://api.example.test/v1",
      callbackPath: "/custom/feishu/callback", temporaryCredentialsEnabled: true,
      tokenEndpoint: "", signedEndpoint: "", limits: { rows: 20 }, projectFile: "" });
    assert.deepEqual(result.excluded, ["apiKey", "projectFile", "signedEndpoint", "tokenEndpoint"]);
    assert.deepEqual(result.requiredExcluded, ["apiKey"]);
    assert.equal(result.state.globalSettingsPath, "/workspace/config/global/settings.json");
    assert.equal(result.state.projectSettingsPath, "/workspace/config/project/settings.json");
    assert.doesNotMatch(JSON.stringify(result), /sk-live-secret|private\.db|private-token|password@|pinory-bot-config-/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("only schema-declared route paths bypass filesystem-path exclusion", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-route-"));
  try {
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
      "config-fixture": { config: { callbackPath: "/webhooks/feishu/v2", projectFile: "/private/agent.db" } },
    } } }));
    const result = snapshotBotExtensionConfig(root, resource(), join(root, "global"));
    assert.equal(result.state.effective.callbackPath, "/webhooks/feishu/v2");
    assert.equal(result.state.effective.projectFile, "");
    assert.deepEqual(result.excluded, ["projectFile"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
