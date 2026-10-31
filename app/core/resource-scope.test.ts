import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeProjectSecuritySettings } from "./project-store.ts";
import { assertResourceScopeAllowed } from "./resource-scope.ts";

test("project registry changes require project-outside access while project changes remain allowed", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-project-scope-"));
  const project = join(root, "project");
  mkdirSync(project);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  writeProjectSecuritySettings(project, { executionMode: "project-isolated" });
  assert.throws(() => assertResourceScopeAllowed(project, "global", "新建和删除项目"), /需要项目外访问权限/);
  assert.doesNotThrow(() => assertResourceScopeAllowed(project, "project", "改名项目"));

  writeProjectSecuritySettings(project, { executionMode: "host-unrestricted" });
  assert.doesNotThrow(() => assertResourceScopeAllowed(project, "global", "新建和删除项目"));
});
