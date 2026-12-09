// Invoked by the account browser checkout test inside a disposable Linux mount.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { BtrfsProjectStorage } from "../../app/core/control-plane/btrfs-project-storage.ts";

const pool = process.env.PINORY_TEST_BTRFS_POOL;
if (!pool || process.platform !== "linux" || !existsSync(join(pool, ".pinory-disposable-test-pool"))) {
  throw new Error("An explicitly marked disposable Btrfs pool is required");
}
const storage = new BtrfsProjectStorage(join(pool, "checkout"));
const { id, op, bytes } = JSON.parse(readFileSync(0, "utf8"));
if (op === "prepare") {
  await storage.prepare(id);
} else if (op === "resize") {
  await storage.resize(id, bytes);
} else if (op === "retire") {
  await storage.retire(id, await storage.retirementIdentity(id));
} else {
  throw new Error("Unknown test operation");
}
if (op === "retire") console.log(JSON.stringify({ absent: !existsSync(storage.location(id).workspace) }));
else {
  const { limitBytes } = await storage.usage(id);
  console.log(JSON.stringify({ limit: limitBytes == null ? null : Number(limitBytes) }));
}
