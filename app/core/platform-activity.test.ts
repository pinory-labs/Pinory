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

const { listPlatformActivity, markPlatformActivityRead, setPlatformReminders, updatePlatformActivity, cancelPlatformActivity, PlatformActivityError } = await import("./platform-activity.ts");
after(() => rmSync(isolatedHome, { recursive: true, force: true }));

function owner() {
  const projectId = `test-${randomUUID()}`;
  return { project: { id: projectId, path: join(isolatedHome, projectId) }, owner: { projectId, packageId: `test-${randomUUID()}`, kind: "app" as const } };
}

test("newly completed work becomes unread and stays read after refresh", () => {
  const { project, owner: extension } = owner();
  const id = `work-${randomUUID()}`;
  const running = updatePlatformActivity(project.path, extension, { id, title: "Sync", status: "running" });
  assert.equal(running.unread, false);

  const completed = updatePlatformActivity(project.path, extension, { id, title: "Sync", status: "completed" });
  assert.equal(completed.unread, true);

  assert.equal(markPlatformActivityRead(project.path, completed.key, extension).unread, false);
  assert.equal(updatePlatformActivity(project.path, extension, { id, title: "Sync", status: "completed" }).unread, false);
  assert.equal(listPlatformActivity([project]).length, 1);
  assert.equal(listPlatformActivity([{ ...project, path: join(isolatedHome, "other") }]).length, 0);
});

test("muted owners and explicit unread preferences override the default reminder", () => {
  const { project, owner: muted } = owner();
  setPlatformReminders(project.path, muted, false);
  const mutedResult = updatePlatformActivity(project.path, muted, { id: "muted", title: "Muted", status: "completed" });
  assert.equal(mutedResult.unread, false);

  const other = owner();
  const explicit = updatePlatformActivity(other.project.path, other.owner, { id: "quiet", title: "Quiet", status: "completed", unread: false });
  assert.equal(explicit.unread, false);
});

test("activity request errors retain client status while storage errors remain distinct", async () => {
  const { project, owner: extension } = owner();
  assert.throws(() => updatePlatformActivity(project.path, extension, { id: "", title: "", status: "running" }),
    error => error instanceof PlatformActivityError && error.statusCode === 400);
  assert.throws(() => markPlatformActivityRead(project.path, "missing"),
    error => error instanceof PlatformActivityError && error.statusCode === 404);
  await assert.rejects(cancelPlatformActivity(project.path, "missing"),
    error => error instanceof PlatformActivityError && error.statusCode === 409);
});
