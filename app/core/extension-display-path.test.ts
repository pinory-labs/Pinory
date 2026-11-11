import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { extensionPackageDisplayPath } from "./extension-display-path.ts";

test("extension settings use project-relative and scoped display locations", () => {
  const packagePath = resolve("resources/extensions/pi-channels");
  assert.equal(extensionPackageDisplayPath(packagePath, true), "系统内置/extensions/pi-channels");
  assert.equal(extensionPackageDisplayPath(packagePath, false), packagePath);
  const project = resolve("project");
  const localApp = join(project, ".pi", "apps", "sample");
  assert.equal(extensionPackageDisplayPath(localApp, true, project), ".pi/apps/sample");
  assert.equal(extensionPackageDisplayPath(localApp, false, project), ".pi/apps/sample");
});
