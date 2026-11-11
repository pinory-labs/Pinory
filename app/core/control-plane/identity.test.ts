import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlDatabase } from "./database.ts";
import { LocalIdentityService, ownerSessionLifetimeMs } from "./identity.ts";

test("owner setup, hashed sessions, expiry, revoke and password change are authoritative", async t => {
  const db = new ControlDatabase(":memory:"); t.after(() => db.close());
  let now = Date.now();
  const identity = new LocalIdentityService(db, () => now);
  assert.equal(identity.initialized, false);
  await assert.rejects(identity.initialize("owner", "12345"), /6/);
  const first = await identity.initialize("owner", "123456");
  assert.equal(identity.authenticate(first.token)?.userId, identity.ownerId);
  assert.equal(identity.authenticateSession(first.session.sessionId)?.username, "owner");
  assert.equal(db.sql.prepare("SELECT token_hash FROM sessions").get()!.token_hash === first.token, false);
  await assert.rejects(identity.initialize("attacker", "long replacement password"), /已设置/);
  assert.equal(await identity.login("owner", "wrong"), undefined);
  assert.equal(await identity.login("unknown", "123456"), undefined);
  const second = (await identity.login("owner", "123456"))!;
  identity.revoke(first.session.sessionId);
  assert.equal(identity.authenticate(first.token), undefined);
  assert.ok(identity.authenticate(second.token));
  assert.equal(await identity.changePassword("wrong", "654321"), false);
  await assert.rejects(identity.changePassword("123456", "12345"), /6/);
  assert.equal(await identity.changePassword("123456", "654321"), true);
  assert.equal(identity.authenticate(second.token), undefined);
  assert.equal(await identity.login("owner", "123456"), undefined);
  const third = (await identity.login("owner", "654321"))!;
  now += ownerSessionLifetimeMs;
  assert.equal(identity.authenticate(third.token), undefined);
  assert.equal(identity.listSessions().length, 0);
});

test("setup code survives restart and an interrupted digest commit; recovery invalidates every session", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-owner-"));
  const db = new ControlDatabase(join(root, "control.sqlite"));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const identity = new LocalIdentityService(db), file = join(root, "setup");
  identity.ensureSetupCode(file);
  const code = readFileSync(file, "utf8");
  identity.ensureSetupCode(file);
  assert.equal(readFileSync(file, "utf8"), code);
  assert.equal(identity.verifySetupCode(code), true);
  assert.equal(identity.verifySetupCode("invalid"), false);
  db.sql.exec("DELETE FROM metadata WHERE key='setup_hash'");
  identity.ensureSetupCode(file);
  assert.equal(identity.verifySetupCode(code), true);
  const first = await identity.initialize("owner", "a long first password");
  await assert.rejects(identity.recover("new-owner", "12345"), /6/);
  await identity.recover("new-owner", "123456");
  assert.equal(identity.authenticate(first.token), undefined);
  assert.ok(await identity.login("new-owner", "123456"));
  identity.ensureSetupCode(file);
  assert.throws(() => readFileSync(file));
  writeFileSync(file, "not used");
});

test("concurrent setup has exactly one winner and never overwrites its credential", async t => {
  const db = new ControlDatabase(":memory:"); t.after(() => db.close());
  const identity = new LocalIdentityService(db);
  const outcomes = await Promise.allSettled([identity.initialize("one", "first long password"), identity.initialize("two", "second long password")]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(identity.listSessions().length, 1);
});

test("retained Worker authority expires with its caller while host background identity remains independent", async t => {
  const db = new ControlDatabase(":memory:"); t.after(() => db.close());
  let now = Date.now();
  const identity = new LocalIdentityService(db, () => now);
  const first = await identity.initialize("owner", "a long first password");
  const second = (await identity.login("owner", "a long first password"))!;
  const caller = { ...first.session, ownerSessionId: first.session.sessionId };
  identity.assertAuthority(caller);
  identity.revoke(first.session.sessionId);
  assert.throws(() => identity.assertAuthority(caller), /已失效/);
  identity.assertAuthority({ ...second.session, ownerSessionId: second.session.sessionId });
  identity.assertAuthority(identity.ownerIdentity());
  assert.throws(() => identity.assertAuthority({ ...identity.ownerIdentity(), instanceId: "foreign" }), /已失效/);
  now += ownerSessionLifetimeMs;
  assert.throws(() => identity.assertAuthority({ ...second.session, ownerSessionId: second.session.sessionId }), /已失效/);
  identity.assertAuthority(identity.ownerIdentity());
});
