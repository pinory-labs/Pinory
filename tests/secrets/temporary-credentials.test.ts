import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import localCredentials from "../../resources/extensions/pi-secrets-local/index.ts";
import { createTemporaryCredential } from "../../resources/extensions/pi-secrets-local/temporary.ts";
import { createLocalSecretProvider } from "../../resources/extensions/pi-secrets-local/provider.ts";
import { UserInputRequests } from "../../app/core/user-input.ts";

test("temporary tool awaits private input and hands off refs across module loaders without creating a vault", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-temporary-secrets-")), dataDir = join(root, "data");
  const inputs = new UserInputRequests(), tools = new Map<string, ToolDefinition>();
  let enabled = true;
  const previous = globalThis.__pinoryExtensionHostApi;
  globalThis.__pinoryExtensionHostApi = { get: () => ({
    data: { project: dataDir, default: dataDir },
    extensions: { readConfigState: () => ({ effective: { temporaryCredentialsEnabled: enabled } }) },
    interaction: { request: (spec: any) => inputs.request({ projectId: "p", projectDir: root, extensionId: "pi-secrets-local", extensionKind: "plugin", sessionId: "s" }, spec, { signal: spec.signal }) }
  }) } as any;
  // Registry imports can instantiate the same module independently of Pi's loader.
  const independent = await import(`../../resources/extensions/pi-secrets-local/provider.ts?test=${Date.now()}`);
  const provider = independent.createLocalSecretProvider({ dataDir, config: { temporaryCredentialsEnabled: true } });
  try {
    let shutdown!: () => void;
    localCredentials({ registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool), on: (_event: string, handler: () => void) => { shutdown = handler; } } as unknown as ExtensionAPI);
    const tool = tools.get("local_credentials_temporary")!;
    const execute = (params: unknown) => tool.execute("call", params as any, undefined, undefined, { cwd: root, sessionManager: { getSessionId: () => "s" } } as any);
    let completed = false;
    const pending = execute({ label: "本次登录", timeoutMs: null }).then(result => { completed = true; return result; });
    const request = inputs.list("p")[0]!;
    await new Promise(done => setImmediate(done)); assert.equal(completed, false);
    assert.deepEqual(request.fields.map(field => field.id), ["username", "secret"]);
    inputs.submit("p", request.id, { username: "private-account", secret: "private-password" });
    const result = await pending;
    assert.equal(JSON.stringify(result).includes("private-account"), false);
    assert.equal(JSON.stringify(result).includes("private-password"), false);
    const ref = JSON.parse((result.content[0] as { text: string }).text).secretRef;
    assert.equal((await provider.unlockStatus({ secretRef: ref })).requiresUnlock, false);
    assert.equal((await provider.status()).available, true);
    const otherProject = createLocalSecretProvider({ dataDir: join(root, "other"), config: { temporaryCredentialsEnabled: true } });
    await assert.rejects(otherProject.resolve(ref), /EXPIRED/);
    assert.equal(await provider.resolve(ref, { field: "username" }), "private-account");
    await assert.rejects(provider.resolve(ref, { field: "username" }), /ALREADY_USED/);
    assert.equal(await provider.resolve(ref), "private-password");
    await assert.rejects(provider.resolve(ref), /EXPIRED/);
    assert.equal(existsSync(dataDir), false);
    enabled = false;
    await assert.rejects(execute({ label: "disabled" }), /开启/);
    enabled = true;
    const passwordOnly = execute({ label: "单个密码", mode: "password", timeoutMs: null });
    const passwordRequest = inputs.list("p")[0]!;
    assert.deepEqual(passwordRequest.fields.map(field => field.id), ["secret"]);
    inputs.deny("p", passwordRequest.id); await assert.rejects(passwordOnly, /取消/);
    const abandoned = execute({ label: "会话结束", mode: "password", timeoutMs: null });
    inputs.submit("p", inputs.list("p")[0]!.id, { secret: "discard-on-shutdown" });
    const abandonedRef = JSON.parse(((await abandoned).content[0] as { text: string }).text).secretRef;
    shutdown();
    await assert.rejects(provider.resolve(abandonedRef), /EXPIRED/);
  } finally { inputs.cancelWhere(() => true); provider.dispose(); globalThis.__pinoryExtensionHostApi = previous; rmSync(root, { recursive: true, force: true }); }
});

test("temporary refs expire, respect disabled configuration and are cleared on provider shutdown", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const owner = join(tmpdir(), "temporary-expiry"), provider = createLocalSecretProvider({ dataDir: owner, config: { temporaryCredentialsEnabled: true } });
  try {
    const first = createTemporaryCredential(owner, "单次", { secret: "never-persist" });
    const disabled = createLocalSecretProvider({ dataDir: owner });
    await assert.rejects(disabled.resolve(first.secretRef as any), /DISABLED/);
    t.mock.timers.tick(5 * 60_000 + 1);
    await assert.rejects(provider.resolve(first.secretRef as any), /EXPIRED/);
    const second = createTemporaryCredential(owner, "取消", { secret: "discard" });
    provider.dispose();
    await assert.rejects(provider.resolve(second.secretRef as any), /EXPIRED/);
  } finally { provider.dispose(); }
});
