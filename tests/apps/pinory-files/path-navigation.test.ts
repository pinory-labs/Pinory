import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProjectPath, projectJoinPath, projectParentPath } from "../../../resources/apps/pinory-files/ui/file-api.ts";

test("Files navigation uses the same project root and relative identity as Core", () => {
  for (const root of ["", ".", "./"]) {
    assert.equal(normalizeProjectPath(root), ".");
    assert.equal(projectJoinPath(root, "reports"), "reports");
    assert.equal(projectParentPath(root), ".");
  }
  assert.equal(normalizeProjectPath("./reports/../reports/结果.csv"), "reports/结果.csv");
  assert.equal(projectParentPath("reports"), ".");
  assert.equal(projectParentPath("reports/结果.csv"), "reports");
  assert.equal(projectParentPath("F:/reports"), "F:/");
  assert.equal(projectJoinPath("/", "etc"), "/etc");
  const share = "pinory-share://9b1e68c6-4ac1-46bf-ae44-e9e2fcaa6341/";
  const child = projectJoinPath(share, "报价 #1.csv");
  assert.equal(child, share + encodeURIComponent("报价 #1.csv"));
  assert.equal(projectParentPath(child), share);
  assert.equal(projectParentPath(share), share);
});
