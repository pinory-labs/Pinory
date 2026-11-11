import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackgroundStorage, backgroundStorageStatus, retireIdleBackgroundStorage } from "./extension-background-storage.ts";
import { ExtensionBackgroundStore } from "./extension-background-store.ts";

test("many projects share one lazy storage thread; eviction and retirement preserve accepted live work", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-pool-"));
  const stores = Array.from({ length: 40 }, (_, i) => new BackgroundStorage(join(root, String(i), "background.sqlite")));
  try {
    assert.equal(backgroundStorageStatus().workers, 0, "Constructing project metadata starts no thread");
    const storage = stores[0], file = join(root, "0", "background.sqlite");
    await storage.call("upsert", { key: "one", projectKey: "one", projectDir: root, extensionId: "fixture", extensionKind: "plugin", packagePath: root, revision: "1", serviceId: "main", planId: "one", dueAt: 1, payload: {}, retry: "never" });
    await storage.call("enqueue", "one", Date.now());
    const work = (await storage.call("queued"))[0]; await storage.call("claim", work.executionId);
    const { receipt } = await storage.call("reserveReceipt", { agentId: "agent-one", executionId: work.executionId, stepId: "one", projectKey: "one", extensionId: "fixture", extensionKind: "plugin", fingerprint: "one", state: {} });
    await Promise.all(stores.slice(1).map(store => store.call("index")));
    assert.equal(backgroundStorageStatus().workers, 1);
    assert.throws(() => new ExtensionBackgroundStore(file), /owned/, "Eviction keeps exclusive host ownership");
    assert.equal((await storage.call("receipt", receipt.id))?.work.status, receipt.work.status);
    assert.ok((await storage.call("status")).some(row => row.state === "running"));
    await retireIdleBackgroundStorage(); assert.equal(backgroundStorageStatus().workers, 0);
    assert.throws(() => new ExtensionBackgroundStore(file), /owned/);
    const reopened = storage.call("receipt", receipt.id);
    const second = storage.call("status");
    assert.equal((await reopened)?.work.status, receipt.work.status, "Thread retirement is not a host restart");
    assert.ok((await second).some(row => row.state === "running"));
    assert.equal(backgroundStorageStatus().workers, 1);
    const closing = stores[1].close(); assert.equal(closing, stores[1].close()); await closing;
    await assert.rejects(stores[1].call("index"), /closing/);
  } finally { await Promise.all(stores.map(store => store.close())); await retireIdleBackgroundStorage(); rmSync(root, { recursive: true, force: true }); }
});

test("closing during the first storage command waits for it and releases database ownership", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-close-")), file = join(root, "background.sqlite"), storage = new BackgroundStorage(file);
  try {
    const reading = storage.call("index"); await storage.close(); await reading;
    const nextHost = new ExtensionBackgroundStore(file); nextHost.close();
  } finally { await storage.close(); await retireIdleBackgroundStorage(); rmSync(root, { recursive: true, force: true }); }
});
