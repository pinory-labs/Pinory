import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostSecretAutomation } from "./secret-automation.ts";

test("sealed credentials survive a store restart but cannot be moved to another grant or opened with the wrong service key", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-automatic-credentials-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = process.env.PINORY_SECRET_AUTOMATION_KEY_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.PINORY_SECRET_AUTOMATION_KEY_FILE;
    else process.env.PINORY_SECRET_AUTOMATION_KEY_FILE = previous;
  });
  const file = join(root, "service-key"), directory = join(root, "slots");
  await writeFile(file, randomBytes(32), { mode: 0o600 });
  process.env.PINORY_SECRET_AUTOMATION_KEY_FILE = file;
  const store = hostSecretAutomation(directory)!;
  const id = randomUUID(), other = randomUUID();
  const slot = { value: "fixture-password-never-on-disk", revision: "fixture-revision" };
  await store.save(id, slot);
  const bytes = await readFile(join(directory, id));
  assert.equal(bytes.includes(slot.value), false);
  await writeFile(join(directory, other), bytes);
  const restarted = hostSecretAutomation(directory)!;
  assert.deepEqual(await restarted.load(id), slot);
  assert.equal(await restarted.load(other), undefined);
  await writeFile(file, randomBytes(32));
  assert.equal(await hostSecretAutomation(directory)!.load(id), undefined);
  await restarted.remove(id);
  assert.equal(await restarted.load(id), undefined);
});

test("Windows service identity can reopen its DPAPI-protected automation slots", { skip: process.platform !== "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-dpapi-automation-"));
  const previous = process.env.PINORY_SECRET_AUTOMATION_KEY_FILE;
  delete process.env.PINORY_SECRET_AUTOMATION_KEY_FILE;
  t.after(async () => {
    if (previous !== undefined) process.env.PINORY_SECRET_AUTOMATION_KEY_FILE = previous;
    await rm(root, { recursive: true, force: true });
  });
  const id = randomUUID(), slot = { value: "fixture-password", revision: "fixture-revision" };
  await hostSecretAutomation(root)!.save(id, slot);
  assert.deepEqual(await hostSecretAutomation(root)!.load(id), slot);
});
