import assert from "node:assert/strict";
import test from "node:test";
import { resolve, join } from "node:path";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";

test("extension file paths use the shared mount map in both directions", () => {
  const project = resolve("fixture-project");
  const share = resolve("fixture-shared");
  const paths = createFilePaths({ projectDir: project, executionProjectDir: "/workspace", mounts: [
    { source: share, target: "/pinory/shared/team" }
  ] });
  assert.equal(paths.hostPath("/workspace/.pi/data/app.files/result.json"), join(project, ".pi", "data", "app.files", "result.json"));
  assert.equal(paths.hostPath("/pinory/shared/team/result.json"), join(share, "result.json"));
  assert.equal(paths.nativePath(join(project, ".pi", "data", "app.files", "result.json")), "/workspace/.pi/data/app.files/result.json");
  assert.equal(paths.nativePath("/pinory/shared/team/result.json"), "/pinory/shared/team/result.json");
  assert.throws(() => paths.hostPath(resolve(project, "..", "outside.txt")), /挂载目录/);

  const hostPaths = createFilePaths({ projectDir: project, executionProjectDir: project, mounts: [] });
  assert.equal(hostPaths.nativePath("note.txt"), join(project, "note.txt"));
});
