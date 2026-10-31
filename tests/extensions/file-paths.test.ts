import assert from "node:assert/strict";
import test from "node:test";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";

test("Windows references and Linux native paths round trip through declared mounts", () => {
  const files = createFilePaths({ projectDir: "F:\\projects\\shop", executionProjectDir: "/workspace", mounts: [
    { source: "D:\\shared\\报价", target: "/pinory/shared/quotes" },
    { source: "F:\\global\\app-data", target: "/pinory/data/global/app" }
  ] });
  assert.equal(files.nativePath(""), "/workspace");
  assert.equal(files.nativePath("F:/projects/shop/.pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.nativePath(".pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.referencePath("/workspace/.pi/data/state.json"), ".pi/data/state.json");
  assert.equal(files.hostPath("/workspace/Knowledge/文档.md"), "F:\\projects\\shop\\Knowledge\\文档.md");
  assert.equal(files.nativePath("D:/shared/报价/商品.csv"), "/pinory/shared/quotes/商品.csv");
  assert.equal(files.referencePath("/pinory/shared/quotes/商品.csv"), "D:/shared/报价/商品.csv");
  assert.equal(files.nativePath("F:/global/app-data/result.json"), "/pinory/data/global/app/result.json");
  for (const path of ["/tmp/not-mounted", "F:/projects/shop-other/secret", "D:/private/secret", "../../private"]) {
    assert.throws(() => files.nativePath(path), /挂载/);
  }
});

test("Linux host paths use mount boundaries and longest matching sources", () => {
  const files = createFilePaths({ projectDir: "/srv/shop", executionProjectDir: "/workspace", mounts: [
    { source: "/srv/shared", target: "/pinory/shared/common" },
    { source: "/srv/shared/private", target: "/pinory/shared/nested" }
  ] });
  assert.equal(files.nativePath("/srv/shop/one.txt"), "/workspace/one.txt");
  assert.equal(files.nativePath("/srv/shared/private/one.txt"), "/pinory/shared/nested/one.txt");
  assert.equal(files.hostPath("/pinory/shared/nested/one.txt"), "/srv/shared/private/one.txt");
  assert.equal(files.referencePath("/workspace/one.txt"), "one.txt");
  assert.throws(() => files.nativePath("/srv/shared-other/one.txt"), /挂载/);
});

test("host mode has no container aliases or extra project file restriction", () => {
  const files = createFilePaths({ projectDir: "F:/projects/shop", executionProjectDir: "F:/projects/shop", mounts: [] });
  assert.equal(files.nativePath("D:/other/one.txt"), "D:\\other\\one.txt");
  assert.equal(files.referencePath("F:/projects/shop/one.txt"), "one.txt");
  assert.equal(files.nativePath("/workspace/one.txt"), "F:\\workspace\\one.txt");
});
