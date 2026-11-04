import assert from "node:assert/strict";
import test from "node:test";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";

test("Windows references and Linux native paths round trip through declared mounts", () => {
  const sharedId = "9b1e68c6-4ac1-46bf-ae44-e9e2fcaa6341";
  const dataRoot = "pinory-data://app/cashier/project";
  const files = createFilePaths({ projectDir: "F:\\projects\\shop", executionProjectDir: "/workspace", mounts: [
    { source: "D:\\shared\\报价", target: "/pinory/shared/quotes", referenceRoot: "pinory-share://" + sharedId + "/" },
    { source: "F:\\projects\\shop\\.pi\\data\\app.cashier", target: "/workspace/.pi/data/app.cashier", referenceRoot: dataRoot },
    { source: "F:\\global\\app-data", target: "/pinory/data/global/app" }
  ] });
  assert.equal(files.nativePath(""), "/workspace");
  assert.equal(files.nativePath("F:/projects/shop/.pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.nativePath(".pi/data/state.json"), "/workspace/.pi/data/state.json");
  assert.equal(files.referencePath("/workspace/.pi/data/state.json"), ".pi/data/state.json");
  assert.equal(files.hostPath("/workspace/Knowledge/文档.md"), "F:\\projects\\shop\\Knowledge\\文档.md");
  assert.equal(files.nativePath("D:/shared/报价/商品.csv"), "/pinory/shared/quotes/商品.csv");
  assert.equal(files.referencePath("/pinory/shared/quotes/商品.csv"), "pinory-share://" + sharedId + "/%E5%95%86%E5%93%81.csv");
  assert.equal(files.nativePath("pinory-share://" + sharedId + "/%E5%95%86%E5%93%81.csv"), "/pinory/shared/quotes/商品.csv");
  assert.equal(files.referencePath("/workspace/.pi/data/app.cashier/result.json"), dataRoot + "/result.json");
  assert.equal(files.nativePath(dataRoot + "/result.json"), "/workspace/.pi/data/app.cashier/result.json");
  assert.equal(files.nativePath("F:/global/app-data/result.json"), "/pinory/data/global/app/result.json");
  for (const path of ["/tmp/not-mounted", "F:/projects/shop-other/secret", "D:/private/secret", "../../private"]) {
    assert.throws(() => files.nativePath(path), /挂载/);
  }
});

test("stable extension references keep working in host mode and do not expose host roots", () => {
  const shareId = "f8f90f77-f23e-4816-8062-395d43102893";
  const shareRef = "pinory-share://" + shareId + "/report.csv";
  const dataRef = "pinory-data://skill/%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7/project/runs/latest.json";
  const dataRoot = "F:/projects/shop/.pi/data/skill.%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7";
  const files = createFilePaths({ projectDir: "F:/projects/shop", executionProjectDir: "F:/projects/shop", mounts: [
    { source: "D:/shared/reports", target: "D:/shared/reports", referenceRoot: "pinory-share://" + shareId + "/" },
    { source: dataRoot, target: dataRoot, referenceRoot: "pinory-data://skill/%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7/project" }
  ] });
  assert.equal(files.nativePath(shareRef), "D:\\shared\\reports\\report.csv");
  assert.equal(files.nativePath(dataRef), "F:\\projects\\shop\\.pi\\data\\skill.%E5%BE%AE%E5%BA%97%E8%B0%83%E4%BB%B7\\runs\\latest.json");
  assert.equal(files.referencePath("D:/shared/reports/report.csv"), shareRef);
  assert.equal(files.referencePath(dataRoot + "/runs/latest.json"), dataRef);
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
  assert.throws(() => files.referencePath("D:/other/one.txt"), /没有稳定的 Pinory 文件引用/);
});
