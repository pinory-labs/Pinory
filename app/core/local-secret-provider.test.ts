import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalSecretProvider } from "../../resources/extensions/pi-secrets-local/provider.ts";

test("local secret provider encrypts values and keeps management responses secret-free", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-local-secrets-"));
  const dataDir = join(root, "vault");
  const provider = createLocalSecretProvider({ dataDir });
  try {
    assert.equal(record(await provider.manage("status", {})).initialized, false);
    assert.equal(record(await provider.manage("create", { password: "correct horse battery staple" })).ok, true);

    const added = record(await provider.manage("add", {
      label: "微店账号",
      username: "owner@example.com",
      secret: "private-password"
    }));
    const entry = record(added.entry);
    const secretRef = record(entry.secretRef) as { source: "provider"; provider: string; id: string };
    assert.match(secretRef.id, /^local:\/\/vault\//);
    assert.equal(await provider.resolve(secretRef), "private-password");
    assert.equal(await provider.resolve(secretRef, { field: "secret" }), "private-password");
    assert.equal(await provider.resolve(secretRef, { field: "username" }), "owner@example.com");
    assert.deepEqual(await provider.approvalStatus(secretRef), { requiresUnlock: false, label: "微店账号" });
    await assert.rejects(provider.resolve(secretRef, { field: "other" as never }), /INVALID_FIELD/);

    const withoutUsername = record(await provider.manage("add", {
      label: "API token",
      secret: "private-token"
    }));
    await assert.rejects(
      provider.resolve(record(withoutUsername.entry).secretRef as never, { field: "username" }),
      /FIELD_NOT_FOUND/
    );

    const persisted = readFileSync(join(dataDir, "secrets.vault"), "utf8");
    assert.equal(persisted.includes("private-password"), false);
    assert.equal(persisted.includes("owner@example.com"), false);
    assert.equal(persisted.includes("correct horse battery staple"), false);

    const listed = JSON.stringify(await provider.manage("list", {}));
    assert.equal(listed.includes("private-password"), false);
    assert.equal(listed.includes("owner@example.com"), true);

    await provider.manage("lock", {});
    assert.deepEqual(await provider.approvalStatus(secretRef), { requiresUnlock: true });
    await assert.rejects(provider.resolve(secretRef), /LOCKED/);
    assert.equal(record(await provider.manage("unlock", { password: "wrong password" })).error, "INVALID_PASSWORD");
    assert.deepEqual(await provider.approvalStatus(secretRef), { requiresUnlock: true });
    assert.equal(record(await provider.manage("unlock", { password: "correct horse battery staple" })).ok, true);

    assert.equal(record(await provider.manage("replace", { id: entry.id, secret: "replacement-password" })).ok, true);
    assert.equal(await provider.resolve(secretRef), "replacement-password");

    assert.equal(record(await provider.manage("change-password", {
      currentPassword: "correct horse battery staple",
      newPassword: "new correct horse battery staple"
    })).ok, true);
    await provider.manage("lock", {});
    assert.equal(record(await provider.manage("unlock", { password: "correct horse battery staple" })).error, "INVALID_PASSWORD");
    assert.equal(record(await provider.manage("unlock", { password: "new correct horse battery staple" })).ok, true);

    provider.dispose();
    await assert.rejects(provider.resolve(secretRef), /LOCKED/);
    assert.equal(record(await provider.manage("unlock", { password: "new correct horse battery staple" })).ok, true);

    assert.equal(record(await provider.manage("remove", { id: entry.id })).ok, true);
    await assert.rejects(provider.resolve(secretRef), /ENTRY_NOT_FOUND/);
    assert.equal(record(await provider.manage("reset", { confirmation: "DELETE" })).ok, true);
    assert.equal(record(await provider.manage("status", {})).initialized, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a local automation slot exports only one field and cannot outlive a credential change", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-automation-vault-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = createLocalSecretProvider({ dataDir: root });
  const password = "fixture vault passphrase";
  await provider.manage("create", { password });
  const entry = record(record(await provider.manage("add", { label: "private label", username: "private username", secret: "private password" })).entry);
  const ref = entry.secretRef as Parameters<typeof provider.automation.supports>[0];
  assert.equal(provider.automation.supports(ref), true);
  const slot = await provider.automation.export(ref, "secret");
  assert.deepEqual(Object.keys(slot).sort(), ["revision", "value"]);
  assert.equal(slot.value, "private password");
  await provider.manage("lock", {});
  assert.equal(await provider.automation.isCurrent(slot.revision), true);
  await assert.rejects(provider.resolve(ref), /LOCKED/);
  await provider.manage("unlock", { password });
  await provider.manage("replace", { id: entry.id, secret: "new private password" });
  assert.equal(await provider.automation.isCurrent(slot.revision), false);
});

test("local secret provider resolves only bounded Docker Secret files", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-docker-secrets-"));
  const dataDir = join(root, "vault");
  const secretsDir = join(root, "run-secrets");
  mkdirSync(secretsDir, { recursive: true });
  writeFileSync(join(secretsDir, "browser_password"), "docker-secret\n", { encoding: "utf8", mode: 0o600 });
  const previous = process.env.PINORY_DOCKER_SECRETS_DIR;
  process.env.PINORY_DOCKER_SECRETS_DIR = secretsDir;
  try {
    const provider = createLocalSecretProvider({ dataDir });
    const checked = record(await provider.manage("check-docker-secret", { name: "browser_password" }));
    const secretRef = record(checked.secretRef) as { source: "provider"; provider: string; id: string };
    assert.deepEqual(secretRef, {
      source: "provider",
      provider: "local",
      id: "local://docker/browser_password"
    });
    assert.equal(await provider.resolve(secretRef), "docker-secret");
    assert.deepEqual(await provider.approvalStatus(secretRef), { requiresUnlock: false });
    await assert.rejects(provider.resolve(secretRef, { field: "username" }), /FIELD_NOT_SUPPORTED/);
    await assert.rejects(provider.resolve(secretRef, { field: "other" as never }), /INVALID_FIELD/);
    assert.equal(record(await provider.manage("check-docker-secret", { name: "../outside" })).error, "INVALID_INPUT");
    await assert.rejects(
      provider.resolve({ source: "provider", provider: "local", id: "local://docker/../outside" }),
      /INVALID_REFERENCE/
    );
  } finally {
    if (previous === undefined) delete process.env.PINORY_DOCKER_SECRETS_DIR;
    else process.env.PINORY_DOCKER_SECRETS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("local secret provider searches project then global and keeps the global match", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-layered-secrets-"));
  const projectDir = join(root, "project");
  const globalDir = join(root, "global");
  const globalProvider = createLocalSecretProvider({ dataDir: globalDir });
  try {
    await globalProvider.manage("create", { password: "correct horse battery staple" });
    const added = record(await globalProvider.manage("add", { label: "global browser", secret: "global-secret" }));
    const secretRef = record(record(added.entry).secretRef) as { source: "provider"; provider: string; id: string };
    globalProvider.dispose();

    const provider = createLocalSecretProvider({ data: { project: projectDir, global: globalDir, default: projectDir } });
    assert.deepEqual(record(await provider.manage("status", {})), { ok: true, initialized: true, unlocked: false, dockerSecretsAvailable: false,
      layers: [
        { scope: "project", initialized: false, unlocked: false, dockerSecretsAvailable: false },
        { scope: "global", initialized: true, unlocked: false, dockerSecretsAvailable: false }
      ] });
    assert.equal(record(await provider.manage("unlock", { password: "correct horse battery staple" })).ok, true);
    assert.equal(await provider.resolve(secretRef), "global-secret");
    assert.deepEqual(await provider.approvalStatus(secretRef), { requiresUnlock: false, label: "global browser" });
    assert.equal(record(await provider.manage("list", {})).entries.length, 1);
    provider.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("credential discovery layers references, skips locked layers, and keeps writes in the selected layer", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-credential-discovery-"));
  const project = join(root, "project"), global = join(root, "global");
  const provider = createLocalSecretProvider({ data: { project, global, default: project } });
  try {
    await provider.manage("create", { scope: "global", password: "global vault password" });
    const added = record(await provider.manage("add", { scope: "global", label: "微店登录", username: "private-user", secret: "private-global-secret" }));
    const ref = record(added.entry).secretRef;
    assert.deepEqual(record(await provider.manage("find", { query: "微店" })).entries, [{ label: "微店登录", secretRef: ref, scope: "global" }]);
    assert.equal(record(await provider.manage("find", { query: "微店", scope: "project" })).entries.length, 0);
    assert.equal(record(await provider.manage("change-password", { currentPassword: "global vault password", newPassword: "should not change global" })).error, "NOT_INITIALIZED");
    assert.equal(record(await provider.manage("add", { label: "wrong layer", secret: "value" })).ok, false);

    await provider.manage("create", { password: "project vault password" });
    const local = record(await provider.manage("add", { label: "微店登录", username: "project-user", secret: "private-project-secret" }));
    const found = record(await provider.manage("find", { query: "微店" }));
    assert.deepEqual(found.entries, [{ label: "微店登录", secretRef: record(local.entry).secretRef, scope: "project" }]);
    assert.equal(found.complete, true);
    assert.doesNotMatch(JSON.stringify(found), /private-user|project-user|private-global-secret|private-project-secret/);

    await provider.manage("lock", { scope: "project" });
    const partial = record(await provider.manage("find", { query: "微店" }));
    assert.deepEqual(partial.lockedScopes, ["project"]);
    assert.equal(partial.complete, false);
    assert.equal(partial.entries[0].scope, "global");
    assert.equal(await provider.resolve(ref), "private-global-secret");
    const isolated = createLocalSecretProvider({ data: { project, default: project } });
    assert.equal(record(await isolated.manage("find", { scope: "global" })).error, "DATA_UNAVAILABLE");
    await assert.rejects(isolated.resolve(ref), /LOCKED/);
    assert.equal(record(await provider.manage("find", { scope: "invalid" })).error, "INVALID_SCOPE");
    provider.dispose();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("credential lookup resolves a named project entry before global and never returns secret fields", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-credential-name-"));
  const project = join(root, "project"), global = join(root, "global");
  const provider = createLocalSecretProvider({ data: { project, global, default: project } });
  try {
    await provider.manage("create", { scope: "global", password: "global vault password" });
    const globalEntry = record(await provider.manage("add", { scope: "global", label: "微店登录", username: "global-user", secret: "global-secret" }));
    await provider.manage("create", { password: "project vault password" });
    const projectEntry = record(await provider.manage("add", { label: "微店登录", username: "project-user", secret: "project-secret" }));

    const found = record(await provider.manage("get", { label: " 微店登录 " }));
    assert.deepEqual(found.entry, { label: "微店登录", secretRef: record(projectEntry.entry).secretRef, scope: "project" });
    assert.equal(JSON.stringify(found).includes("project-secret"), false);
    assert.equal(JSON.stringify(found).includes("project-user"), false);

    await provider.manage("remove", { id: record(projectEntry.entry).id });
    const fallback = record(await provider.manage("get", { label: "微店登录" }));
    assert.deepEqual(fallback.entry, { label: "微店登录", secretRef: record(globalEntry.entry).secretRef, scope: "global" });
    assert.equal(record(await provider.manage("get", { label: "missing" })).error, "ENTRY_NOT_FOUND");
    provider.dispose();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a corrupt project vault does not block global discovery or unlock", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-corrupt-layer-"));
  const project = join(root, "project"), global = join(root, "global");
  const provider = createLocalSecretProvider({ data: { project, global, default: project } });
  try {
    await provider.manage("create", { scope: "global", password: "global vault password" });
    const added = record(await provider.manage("add", { scope: "global", label: "usable", secret: "global-secret" }));
    await provider.manage("lock", { scope: "global" });
    mkdirSync(project);
    mkdirSync(join(project, "secrets.vault"));
    assert.equal(record(await provider.manage("unlock", { password: "global vault password" })).ok, true);
    const status = record(await provider.manage("status", {}));
    assert.equal(status.layers[0].error, "VAULT_ERROR");
    assert.equal(status.layers[1].unlocked, true);
    const found = record(await provider.manage("find", { query: "usable" }));
    assert.equal(found.entries[0].scope, "global");
    assert.deepEqual(found.unavailableScopes, ["project"]);
    assert.equal(found.complete, false);
    assert.equal(await provider.resolve(record(added.entry).secretRef), "global-secret");
    provider.dispose();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function record(value: unknown): Record<string, any> {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  assert.equal(Array.isArray(value), false);
  return value as Record<string, any>;
}
