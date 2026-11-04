import assert from "node:assert/strict";
import test from "node:test";
import { extensionDependencyStorage } from "./filesystem-capabilities.ts";

test("Linux native filesystems use the extension's own data directory", () => {
  for (const filesystemType of [0xef53, 0x58465342, 0x9123683e]) {
    assert.equal(extensionDependencyStorage("/work/project", { platform: "linux", statfs: () => filesystemType }), "extension-data");
  }
});

test("mapped and network filesystems use private Linux storage", () => {
  for (const filesystemType of [0x01021997, 0x6969, 0xff534d42, 0xfe534d42, 0x65735546, 0x786f4256, 0x53464846]) {
    assert.equal(extensionDependencyStorage("/work/project", { platform: "linux", statfs: () => filesystemType }), "private-linux-volume");
  }
});

test("non-Linux hosts use Linux storage for container package installation", () => {
  for (const platform of ["win32", "darwin"] as const)
    assert.equal(extensionDependencyStorage("F:\\work\\project", { platform }), "private-linux-volume");
});

test("an uninspectable Linux project filesystem is treated conservatively", () => {
  assert.equal(extensionDependencyStorage("/work/project", { platform: "linux", statfs: () => { throw new Error("statfs failed"); } }), "private-linux-volume");
});
