import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSessionPath, resolveSessionPath } from "./session-reader.ts";
import { projectSessionDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";

test("session path indexing stays bounded across many projects and sessions", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-session-index-"));
  const previous = globalThis.__piSessionPathCache;
  globalThis.__piSessionPathCache = new Map();
  try {
    for (let i = 0; i < 4200; i++) cacheSessionPath(`session-${i}`, join(projectSessionDir(project), `session-${i}.jsonl`));
    assert.ok(globalThis.__piSessionPathCache.size <= 4096);
    assert.equal(globalThis.__piSessionPathCache.get(`${pathKey(project)}\0default\0session-4199`), join(projectSessionDir(project), "session-4199.jsonl"));
  } finally { globalThis.__piSessionPathCache = previous; rmSync(project, { recursive: true, force: true }); }
});

test("sessions older than the bounded path index remain discoverable", async t => {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const project = mkdtempSync(join(tmpdir(), "pinory-many-sessions-"));
  const previous = globalThis.__piSessionPathCache;
  globalThis.__piSessionPathCache = new Map();
  try {
    const directory = projectSessionDir(project); mkdirSync(directory, { recursive: true });
    const path = join(directory, "timestamp_oldest.jsonl"); writeFileSync(path, "{}");
    t.mock.method(SessionManager, "listAll", async () => Array.from({ length: 4200 }, (_, i) => ({
      id: i === 0 ? "oldest" : `session-${i}`, path: i === 0 ? path : join(directory, `timestamp_${i}.jsonl`)
    })));
    assert.equal(await resolveSessionPath("oldest", project), path);
    assert.ok(globalThis.__piSessionPathCache.size <= 4096);
  } finally { globalThis.__piSessionPathCache = previous; rmSync(project, { recursive: true, force: true }); }
});

test("session lookup rejects path-shaped IDs and never resolves a session outside its project", async () => {
  const outside = mkdtempSync(join(tmpdir(), "pinory-session-path-"));
  const outsideFile = join(outside, "session-probe.jsonl");
  const id = "session-path-probe";
  const project = mkdtempSync(join(tmpdir(), "pinory-session-project-"));
  const otherProject = mkdtempSync(join(tmpdir(), "pinory-session-project-other-"));
  const scopedCacheKey = `${pathKey(project)}\0default\0${id}`;
  const cache = globalThis.__piSessionPathCache ??= new Map();
  writeFileSync(outsideFile, "{}\n");
  try {
    assert.equal(await resolveSessionPath("../outside-review", project), null);
    assert.equal(await resolveSessionPath("..\\outside-review", project), null);
    assert.throws(() => cacheSessionPath(id, outsideFile), /outside the session directory/);
    const directory = projectSessionDir(project);
    const sessionPath = join(directory, `${id}.jsonl`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(sessionPath, `${JSON.stringify({ type: "session", version: 3, id, cwd: project, timestamp: new Date().toISOString() })}\n`);
    cache.set(scopedCacheKey, outsideFile);
    assert.equal(await resolveSessionPath(id, project), sessionPath);
    cacheSessionPath(id, sessionPath);
    assert.equal(await resolveSessionPath(id, otherProject), null);
  } finally {
    cache.delete(scopedCacheKey);
    rmSync(project, { recursive: true, force: true });
    rmSync(otherProject, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
