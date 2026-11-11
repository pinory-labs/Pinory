import assert from "node:assert/strict";
import test from "node:test";
import { resolve, join } from "node:path";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";

test("pure lexical mapping delegates shared native paths to the bound host service", () => {
  const project = resolve("fixture-project");
  const shareId = "79c616af-59e2-482b-a48e-44bb7d01fc35";
  const paths = createFilePaths({ projectDir: project, executionProjectDir: "/workspace", mounts: [
    { source: join(project, ".pi", "data", "app.files"), target: "/workspace/.pi/data/app.files",
      referenceRoot: "pinory-data://app/files/project" }
  ] });
  assert.equal(paths.hostPath("/workspace/.pi/data/app.files/result.json"), join(project, ".pi", "data", "app.files", "result.json"));
  assert.equal(paths.nativePath(join(project, ".pi", "data", "app.files", "result.json")), "/workspace/.pi/data/app.files/result.json");
  assert.throws(() => paths.nativePath(`pinory-share://${shareId}/result.json`), /绑定当前执行环境.*pinory.files.path/);
  assert.equal(paths.referencePath(`pinory-share://${shareId}/result.json`), `pinory-share://${shareId}/result.json`);
  assert.throws(() => paths.hostPath(resolve(project, "..", "outside.txt")), /挂载目录/);

  const hostPaths = createFilePaths({ projectDir: project, executionProjectDir: project, mounts: [] });
  assert.equal(hostPaths.nativePath("note.txt"), join(project, "note.txt"));
});
