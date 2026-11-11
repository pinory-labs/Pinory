import assert from "node:assert/strict";
import test from "node:test";
import { extensionCommandPathMapper } from "./extension-worker-paths.ts";

test("Worker child requests use installed package assets and logical private dependencies", () => {
  const storage = "/pinory/extension-data/owner/dependencies", prepared = storage + "/node/generation/package";
  const mapper = extensionCommandPathMapper("mapped", [
    { source: prepared, target: "/pinory/packages/app" },
    { source: storage + "/node/modules/node_modules", target: "/pinory/packages/app/node_modules" },
    { source: storage, target: "/workspace/.pi/data/app.fixture/dependencies" }
  ], { packageRoot: "/host/project/.pi/apps/fixture", preparedPackageRoot: prepared,
    preparedDependencyModulesRoot: storage + "/node/modules/node_modules",
    dataRoot: "/host/project/.pi/data/app.fixture", dependencyStorageRoot: storage });
  assert.equal(mapper.requirePath("/pinory/packages/app/worker.py", "either", "host"), "/host/project/.pi/apps/fixture/worker.py");
  assert.equal(mapper.requirePath("/pinory/packages/app/bin/worker-linux-x64", "either", "host"), "/host/project/.pi/apps/fixture/bin/worker-linux-x64");
  assert.equal(mapper.requirePath("/pinory/packages/app/node_modules/tool/run.mjs", "either", "host"),
    "/host/project/.pi/data/app.fixture/dependencies/node/modules/node_modules/tool/run.mjs");
  assert.throws(() => mapper.requirePath("/pinory/extension-data/another/dependencies/tool", "either", "host"), /not covered/);
  assert.throws(() => mapper.requirePath("/pinory/packages/app/../another/worker.py", "either", "host"), /not covered/);
});
