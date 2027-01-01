import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSessionPath, resolveSessionIdentity, resolveSessionPath, sessionLookupStats } from "./session-reader.ts";
import { withProjectAgent } from "./agent-context.ts";
import { projectSessionDir } from "./paths.ts";

test("cold lookup reads only headers, shares the scan, and does not retain more than 4096 paths", async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-session-headers-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const directory = projectSessionDir(project);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "timestamp_oldest.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "oldest", cwd: project }) + "\n");
  truncateSync(file, 234 * 1024 * 1024);
  for (let i = 0; i < 4200; i++) cacheSessionPath(`session-${i}`, join(directory, `session-${i}.jsonl`));
  assert.equal(sessionLookupStats().paths, 4096);
  const before = sessionLookupStats();
  const result = await Promise.all([resolveSessionPath("oldest", project), resolveSessionIdentity("oldest", project)]);
  assert.deepEqual(result, [file, { id: "oldest", cwd: project, path: file }]);
  const after = sessionLookupStats();
  assert.equal(after.scans - before.scans, 1);
  assert.equal(after.bytes - before.bytes, 4096);
  assert.equal(await resolveSessionPath("timestamp_oldest.jsonl", project), file);
  assert.equal(await resolveSessionIdentity("timestamp_oldest", project), null, "a filename does not establish session identity");
  const renamed = join(directory, "renamed.jsonl");
  renameSync(file, renamed);
  assert.equal(await resolveSessionPath("oldest", project), renamed);
});

test("lookup rejects traversal and isolates the same ID by project and Agent", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-session-scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), otherDir = join(root, "another");
  const setup = (project: string, agentId: string) => {
    const directory = projectSessionDir(project, agentId), file = join(directory, "timestamp_same.jsonl");
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "same", cwd: project }) + "\n");
    return file;
  };
  const first = setup(projectDir, "a"), second = setup(projectDir, "b"), other = setup(otherDir, "a");
  const get = (directory: string, agentId: string, id: string) =>
    withProjectAgent({ projectDir: directory, projectId: "", agentId }, () => resolveSessionPath(id, directory));
  assert.deepEqual(await Promise.all([get(projectDir, "a", "same"), get(projectDir, "b", "same"), get(otherDir, "a", "same")]),
    [first, second, other]);
  assert.equal(await get(projectDir, "a", "../outside-review"), null);
  assert.equal(await get(projectDir, "a", "..\\outside-review"), null);
  assert.throws(() => cacheSessionPath("bad", join(root, "outside.jsonl")), /outside the session directory/);
  if (process.platform !== "win32") {
    symlinkSync(other, join(projectSessionDir(projectDir, "a"), "outside.jsonl"));
    assert.equal(await get(projectDir, "a", "outside.jsonl"), null);
  }
});
