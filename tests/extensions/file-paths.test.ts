import assert from "node:assert/strict";
import test from "node:test";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";

test("lexical project/data mapping delegates shared native paths to the bound host", () => {
  const sharedId = "9b1e68c6-4ac1-46bf-ae44-e9e2fcaa6341";
  const dataRoot = "pinory-data://app/cashier/project";
  const files = createFilePaths({ projectDir: "F:\\projects\\shop", executionProjectDir: "/workspace", mounts: [
    { source: "F:\\projects\\shop\\.pi\\data\\app.cashier", target: "/workspace/.pi/data/app.cashier", referenceRoot: dataRoot },
    { source: "F:\\global\\app-data", target: "/pinory/data/global/app" }
  ] });
  assert.equal(files.nativePath(""), "/workspace");
  assert.equal(files.nativePath("F:/projects/shop/.pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.nativePath(".pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.referencePath("/workspace/.pi/data/state.json"), ".pi/data/state.json");
  assert.equal(files.hostPath("/workspace/Knowledge/文档.md"), "F:\\projects\\shop\\Knowledge\\文档.md");
  assert.throws(() => files.nativePath("D:/shared/报价/商品.csv"), /挂载/);
  const shareRef = "pinory-share://" + sharedId + "/%E5%95%86%E5%93%81.csv";
  assert.throws(() => files.nativePath(shareRef), /绑定当前执行环境.*pinory.files.path/);
  assert.equal(files.referencePath(shareRef), shareRef);
  assert.equal(files.referencePath("/workspace/.pi/data/app.cashier/result.json"), dataRoot + "/result.json");
  assert.equal(files.nativePath(dataRoot + "/result.json"), "/workspace/.pi/data/app.cashier/result.json");
  assert.equal(files.nativePath("F:/global/app-data/result.json"), "/pinory/data/global/app/result.json");
  for (const path of ["/tmp/not-mounted", "F:/projects/shop-other/secret", "D:/private/secret"]) {
    assert.throws(() => files.nativePath(path), /挂载/);
  }
  assert.throws(() => files.nativePath("../../private"), /escapes the project root/);
});

test("stable extension references keep working in host mode and do not expose host roots", () => {
  const shareId = "f8f90f77-f23e-4816-8062-395d43102893";
  const shareRef = "pinory-share://" + shareId + "/report.csv";
  const dataRef = "pinory-data://skill/%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7/project/runs/latest.json";
  const dataRoot = "F:/projects/shop/.pi/data/skill.%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7";
  const files = createFilePaths({ projectDir: "F:/projects/shop", executionProjectDir: "F:/projects/shop", mounts: [
    { source: dataRoot, target: dataRoot, referenceRoot: "pinory-data://skill/%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7/project" }
  ] });
  assert.throws(() => files.nativePath(shareRef), /绑定当前执行环境.*pinory.files.path/);
  assert.equal(files.referencePath(shareRef), shareRef);
  assert.equal(files.nativePath(dataRef), "F:\\projects\\shop\\.pi\\data\\skill.%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7\\runs\\latest.json");
  assert.equal(files.referencePath(dataRoot + "/runs/latest.json"), dataRef);
});

test("Linux host paths map project files and reject shared process paths", () => {
  const files = createFilePaths({ projectDir: "/srv/shop", executionProjectDir: "/workspace", mounts: [
    { source: "/srv/shop/.pi/data/app.files", target: "/workspace/.pi/data/app.files" }
  ] });
  assert.equal(files.nativePath("/srv/shop/one.txt"), "/workspace/one.txt");
  assert.throws(() => files.nativePath("/srv/shared/private/one.txt"), /挂载/);
  assert.throws(() => files.hostPath("/pinory/shared/nested/one.txt"), /挂载/);
  assert.equal(files.referencePath("/workspace/one.txt"), "one.txt");
  assert.throws(() => files.nativePath("/srv/shared-other/one.txt"), /挂载/);
});

test("host mode has no container aliases or extra project file restriction", () => {
  const files = createFilePaths({ projectDir: "F:/projects/shop", executionProjectDir: "F:/projects/shop", mounts: [] });
  assert.equal(files.nativePath("D:/other/one.txt"), "D:\\other\\one.txt");
  assert.equal(files.referencePath("F:/projects/shop/one.txt"), "one.txt");
  assert.equal(files.nativePath("/workspace/one.txt"), "F:\\workspace\\one.txt");
  assert.throws(() => files.referencePath("D:/other/one.txt"), /没有稳定的 Pinory 文件引用/);
});
