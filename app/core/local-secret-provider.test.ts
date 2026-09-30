import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalSecretProvider } from "../../resources/extensions/pi-secrets-local/provider.ts";

test("local secret provider encrypts values and keeps management responses secret-free", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-local-secrets-"));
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

test("local secret provider resolves only bounded Docker Secret files", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-docker-secrets-"));
  const dataDir = join(root, "vault");
  const secretsDir = join(root, "run-secrets");
  mkdirSync(secretsDir, { recursive: true });
  writeFileSync(join(secretsDir, "browser_password"), "docker-secret\n", { encoding: "utf8", mode: 0o600 });
  const previous = process.env.PIAGENTUI_DOCKER_SECRETS_DIR;
  process.env.PIAGENTUI_DOCKER_SECRETS_DIR = secretsDir;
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
    if (previous === undefined) delete process.env.PIAGENTUI_DOCKER_SECRETS_DIR;
    else process.env.PIAGENTUI_DOCKER_SECRETS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

function record(value: unknown): Record<string, any> {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  assert.equal(Array.isArray(value), false);
  return value as Record<string, any>;
}
