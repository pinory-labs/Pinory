import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "pinory-extension-work-"));
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
const { startExtensionWork, readExtensionWork, cancelExtensionWork } = await import("./extension-ai.ts");
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
test("queued work cancels before creating a session and freezes a copy of its context", async () => {
  const projectDir = join(root, "project"); mkdirSync(projectDir);
  const context = { draft: "original" };
  const work = startExtensionWork({ projectDir, extensionKind: "app", extensionId: "fixture", text: "Do not run", context });
  context.draft = "changed";
  const cancelled = await cancelExtensionWork(projectDir, work.id);
  assert.equal(cancelled.status, "cancelled"); assert.deepEqual(cancelled.context, { draft: "original" });
  await new Promise(resolve => setTimeout(resolve, 100));
  const result = readExtensionWork(projectDir, work.id); assert.equal(result.status, "cancelled"); assert.equal(result.sessionId, undefined);
  assert.throws(() => readExtensionWork(join(root, "other"), work.id), /unavailable/);
});
test("invalid and oversized requests fail before acceptance", () => {
  for (const text of ["", " ", "x".repeat(100001)]) assert.throws(() => startExtensionWork({ projectDir: root, extensionId: "fixture", extensionKind: "plugin", text }), /Invalid/);
});
