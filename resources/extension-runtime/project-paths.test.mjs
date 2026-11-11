import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProjectPath, projectRelativePath } from "./project-paths.mjs";

test("project references have the same identity with or without ./ on every platform", () => {
  for (const value of ["reports/result.csv", "./reports/result.csv", "reports/./result.csv", "reports/sub/../result.csv", "reports\\result.csv"])
    assert.equal(normalizeProjectPath(value), "reports/result.csv");
  for (const value of ["", ".", "./"]) assert.equal(normalizeProjectPath(value), ".");
  assert.equal(projectRelativePath("F:\\项目 空格", "f:\\项目 空格\\reports\\结果.csv"), "reports/结果.csv");
  assert.equal(projectRelativePath("/project", "/project/reports/结果.csv"), "reports/结果.csv");
  assert.equal(projectRelativePath("/project", "/project-other/a"), undefined);
  assert.equal(projectRelativePath("F:\\project", "/workspace/a"), undefined);
  for (const value of ["../a", "a/../../b", "C:relative", "/absolute", "https://example/file", "a\0b"])
    assert.throws(() => normalizeProjectPath(value));
});
