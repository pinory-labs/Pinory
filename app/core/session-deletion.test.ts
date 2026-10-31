import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveSessionFile } from "./session-deletion.ts";
import { projectSessionDir, projectSessionTrashDir } from "./paths.ts";

test("archiving a parent never rewrites a child transcript that may still be appending", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-session-archive-"));
  const directory = projectSessionDir(project); mkdirSync(directory, { recursive: true });
  const parent = join(directory, "parent.jsonl"), child = join(directory, "child.jsonl");
  const header = { type: "session", version: 3, cwd: project, timestamp: new Date().toISOString() };
  writeFileSync(parent, JSON.stringify({ ...header, id: "parent" }) + "\n");
  const childBytes = JSON.stringify({ ...header, id: "child", parentSession: parent }) + "\r\n" +
    JSON.stringify({ type: "message", id: "message", message: { role: "user", content: "Keep this exact history" } }) + "\r\n";
  writeFileSync(child, childBytes);
  try {
    const archived = await archiveSessionFile("parent", parent);
    assert.equal(archived, join(projectSessionTrashDir(project), "parent.jsonl"));
    assert.equal(existsSync(parent), false);
    assert.equal(existsSync(archived), true);
    assert.equal(readFileSync(child, "utf8"), childBytes);
  } finally { rmSync(project, { recursive: true, force: true }); }
});
