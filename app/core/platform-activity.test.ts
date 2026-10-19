import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const isolatedHome = mkdtempSync(join(tmpdir(), "pinory-platform-activity-"));
process.env.PINORY_HOME = join(isolatedHome, "home");
process.env.PINORY_RUNTIME_HOME = join(isolatedHome, "runtime-home");
process.env.PINORY_CACHE_DIR = join(isolatedHome, "cache");

const { markPlatformActivityRead, setPlatformReminders, updatePlatformActivity } = await import("./platform-activity.ts");
after(() => rmSync(isolatedHome, { recursive: true, force: true }));

function owner() {
  return { projectId: `test-${randomUUID()}`, packageId: `test-${randomUUID()}`, kind: "app" as const };
}

test("newly completed work becomes unread and stays read after refresh", () => {
  const extension = owner();
  const id = `work-${randomUUID()}`;
  const running = updatePlatformActivity(extension, { id, title: "Sync", status: "running" });
  assert.equal(running.unread, false);

  const completed = updatePlatformActivity(extension, { id, title: "Sync", status: "completed" });
  assert.equal(completed.unread, true);

  assert.equal(markPlatformActivityRead(completed.key, extension).unread, false);
  assert.equal(updatePlatformActivity(extension, { id, title: "Sync", status: "completed" }).unread, false);
});

test("muted owners and explicit unread preferences override the default reminder", () => {
  const muted = owner();
  setPlatformReminders(muted, false);
  const mutedResult = updatePlatformActivity(muted, { id: "muted", title: "Muted", status: "completed" });
  assert.equal(mutedResult.unread, false);

  const explicit = updatePlatformActivity(owner(), { id: "quiet", title: "Quiet", status: "completed", unread: false });
  assert.equal(explicit.unread, false);
});
