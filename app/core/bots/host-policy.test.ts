import assert from "node:assert/strict";
import { test } from "node:test";
import { openControlPlane } from "../control-plane/index.ts";
import { BotHostPolicy, mebibyte } from "./host-policy.ts";

test("managed Bot file policy is scoped to the current host connection and supports legacy servers", t => {
  const { database } = openControlPlane(":memory:");
  t.after(() => database.close());
  const storage = new BotHostPolicy(database.sql);
  const original = { issuer: "https://first.test", hostId: "host-first", clientId: "client-first" };
  const replacement = { ...original, clientId: "client-replacement" };
  const bind = (connection: typeof original & { releasing?: boolean }) => database.sql.prepare(
    `INSERT INTO platform_host_connection(id,summary,credentials) VALUES('host',?,'test')
     ON CONFLICT(id) DO UPDATE SET summary=excluded.summary`,
  ).run(JSON.stringify(connection));
  const local = { retentionDays: 8, totalMiB: 112 };
  const settings = { retentionDays: 5, totalMiB: 64, fileStorageMiB: 256, maxConcurrentRuns: 12 };
  const setEnv = (key: string, value?: string) => {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  setEnv("PINORY_BOT_CONTEXT_DAYS", "12");
  setEnv("PINORY_BOT_FILE_STORAGE_BYTES", String(128 * mebibyte));

  storage.save(local);
  assert.deepEqual(storage.read(), local);
  assert.equal(storage.concurrentRuns(), 1);
  bind(original);
  assert.deepEqual(storage.read(), { ...local, retentionDays: 12 });
  storage.receive(original, settings);
  storage.receive(original, undefined);
  storage.receive(original, { ...settings, fileStorageMiB: 4097 });
  storage.receive(original, { ...settings, maxConcurrentRuns: 0 });
  assert.deepEqual(storage.read(), { retentionDays: 5, totalMiB: 256 });
  assert.equal(storage.concurrentRuns(), 12);
  assert.equal(storage.fileLimitBytes(), 128 * mebibyte);
  delete process.env.PINORY_BOT_FILE_STORAGE_BYTES;
  assert.equal(storage.fileLimitBytes(), 256 * mebibyte);

  storage.receive(original, null);
  assert.equal(storage.concurrentRuns(), 1);
  assert.deepEqual(storage.read(), { ...local, retentionDays: 12 });
  assert.equal(storage.fileLimitBytes(), 112 * mebibyte);
  storage.receive(original, settings);
  bind(replacement);
  storage.receive(original, settings);
  assert.deepEqual(storage.read(), { ...local, retentionDays: 12 });
  storage.receive(replacement, { ...settings, retentionDays: 3 });
  storage.receive(original, null);
  assert.equal(storage.read().retentionDays, 3);
  bind({ ...replacement, releasing: true });
  assert.equal(storage.read().retentionDays, 12);
  database.sql.prepare("DELETE FROM platform_host_connection WHERE id='host'").run();
  assert.deepEqual(storage.read(), local);
});
