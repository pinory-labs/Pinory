import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildEnvironment, executionProjectPath, hostProjectPath, localPathFromFileUrl, resolveHostFilePath } from "./environment.ts";

test("Runner pins project path to the execution environment mapping", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-project-env-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const env = buildEnvironment({ PINORY_PROJECT_DIR: project }, [], "container", "/workspace");
  assert.equal(env.PINORY_PROJECT_DIR, "/workspace");
  assert.equal(env.PINORY_RUNNER_BACKEND, "container");
  assert.equal(executionProjectPath(project, "mapped"), "/workspace");
  assert.equal(executionProjectPath(project, "host"), resolve(project));
});

test("only a project mount path is translated for host file operations", () => {
  const project = resolve("fixture-project");
  assert.equal(hostProjectPath(project, "/workspace"), project);
  assert.equal(hostProjectPath(project, "/workspace/.pi/data/skill.fixture/run.json"), resolve(project, ".pi/data/skill.fixture/run.json"));
  for (const path of ["/workspace-other/run.json", "/tmp/run.json", "/etc/passwd", "relative.txt", project])
    assert.equal(hostProjectPath(project, path), undefined, path);
  assert.equal(hostProjectPath(project, "relative.txt"), undefined);
  assert.deepEqual(resolveHostFilePath(project, "/workspace/.pi/data/run.json", "mapped"), {
    kind: "host", path: resolve(project, ".pi/data/run.json")
  });
  for (const path of ["/tmp/run.json", "/pinory/data/global/run.json", "/etc/passwd"])
    assert.deepEqual(resolveHostFilePath(project, path, "mapped"), { kind: "container-only", path });
  assert.equal(resolveHostFilePath(project, resolve(project, "..", "outside.txt"), "mapped").kind, "container-only");
  assert.equal(hostProjectPath(project, "/workspace/../etc/passwd"), undefined);
  assert.equal(localPathFromFileUrl("https://example.test/project/a.txt"), undefined);
  assert.equal(resolveHostFilePath(project, "https://example.test/project/a.txt", "mapped").kind, "container-only");
  assert.equal(localPathFromFileUrl("file:///workspace/a%20b.txt"), "/workspace/a b.txt");
  assert.deepEqual(resolveHostFilePath(project, "file:///workspace/a.txt", "mapped"), {
    kind: "host", path: resolve(project, "a.txt")
  });
  assert.deepEqual(resolveHostFilePath(project, "/tmp/run.json", "host"), { kind: "host", path: "/tmp/run.json" });
});
