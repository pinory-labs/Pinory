import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appDirectoryPages } from '../../../resources/apps/pinory-files/runtime/directory-pages.ts';
import {
  assertProjectPathWritable,
  createProjectEntry,
  deleteProjectEntry,
  deleteProjectEntries,
  listProjectDirectory,
  moveProjectEntry,
  moveProjectEntries,
  resolveExistingProjectPath,
  resolveProjectPath,
  searchProjectFiles
} from "../../../resources/apps/pinory-files/runtime/project-files.ts";

test("enumerates deeply nested project directories on demand", () => {
  withProject((root) => {
    const parts = [".assets", "skills", "weidian-price-update", "vendor", "win32-x64", "drivers", "native", "release"];
    const deepDirectory = join(root, ...parts);
    mkdirSync(deepDirectory, { recursive: true });
    writeFileSync(join(root, ".assets", "skills", "weidian-price-update", "vendor", "win32-x64", "pyodbc.pyd"), "binary");
    writeFileSync(join(deepDirectory, "adapter.pyd"), "binary");

    let currentPath = "";
    for (const part of parts) {
      const page = listProjectDirectory(root, currentPath, { showHidden: true });
      assert.equal(page.entries.some((entry) => entry.name === part && entry.type === "folder"), true);
      currentPath = [currentPath, part].filter(Boolean).join("/");
    }

    const vendorPage = listProjectDirectory(root, ".assets/skills/weidian-price-update/vendor/win32-x64");
    assert.equal(vendorPage.entries.some((entry) => entry.name === "pyodbc.pyd"), true);
    assert.equal(vendorPage.entries.every((entry) => entry.canWrite && entry.canDelete), true);
  });
});

test("paginates large directories and filters hidden entries", () => {
  withProject((root) => {
    mkdirSync(join(root, ".pi"));
    writeFileSync(join(root, ".hidden.txt"), "hidden");
    for (let index = 0; index < 525; index += 1) {
      writeFileSync(join(root, `page-${String(index).padStart(3, "0")}.txt`), String(index));
    }

    const first = listProjectDirectory(root, "", { limit: 200 });
    assert.equal(first.entries.length, 200);
    assert.equal(first.entries.some((entry) => entry.name === ".pi"), true);
    assert.equal(first.entries.some((entry) => entry.name === ".hidden.txt"), false);
    assert.equal(typeof first.nextCursor, 'string');
    assert.equal(Number.isFinite(Number(first.nextCursor)), false);

    const second = listProjectDirectory(root, "", { cursor: first.nextCursor, limit: 200 });
    const third = listProjectDirectory(root, "", { cursor: second.nextCursor, limit: 200 });
    assert.equal(new Set([...first.entries, ...second.entries, ...third.entries].map(entry => entry.path)).size, 526);
    assert.equal(third.nextCursor, undefined);

    const visibleHidden = listProjectDirectory(root, "", { limit: 500, showHidden: true });
    assert.equal(visibleHidden.entries.some((entry) => entry.name === ".hidden.txt"), true);
    assert.equal(visibleHidden.entries.some((entry) => entry.name === ".pi"), true);

    const search = searchProjectFiles(root, "page-");
    assert.equal(search.entries.length, 200);
    assert.equal(search.truncated, true);
  });
});

test("supports the same file operations inside and outside .pi", () => {
  withProject((root) => {
    mkdirSync(join(root, ".pi", "skills"), { recursive: true });
    writeFileSync(join(root, ".pi", "skills", "SKILL.md"), "editable");
    mkdirSync(join(root, "source"));
    mkdirSync(join(root, "target"));

    const created = createProjectEntry(root, "source", "draft.txt", "file");
    assert.equal(created.path, "source/draft.txt");
    const renamed = moveProjectEntry(root, created.path, "source", "final.txt");
    assert.equal(renamed.path, "source/final.txt");
    const moved = moveProjectEntry(root, renamed.path, "target");
    assert.equal(moved.path, "target/final.txt");
    deleteProjectEntry(root, moved.path);
    assert.equal(existsSync(join(root, "target", "final.txt")), false);

    const piCreated = createProjectEntry(root, ".pi", "draft.txt", "file");
    assert.equal(piCreated.canWrite, true);
    assert.equal(piCreated.canDelete, true);
    const piRenamed = moveProjectEntry(root, piCreated.path, ".pi", "renamed.txt");
    assert.equal(piRenamed.path, ".pi/renamed.txt");
    const movedOut = moveProjectEntry(root, ".pi/skills/SKILL.md", "target");
    assert.equal(movedOut.path, "target/SKILL.md");
    deleteProjectEntry(root, movedOut.path);

    assert.doesNotThrow(() => assertProjectPathWritable(root, resolveProjectPath(root, ".pi/upload.bin")));
    assert.doesNotThrow(() => assertProjectPathWritable(root, resolveProjectPath(root, ".pi/renamed.txt")));
    deleteProjectEntry(root, ".pi/renamed.txt");
    assert.equal(existsSync(join(root, ".pi", "renamed.txt")), false);
    deleteProjectEntry(root, ".pi");
    assert.equal(existsSync(join(root, ".pi")), false);
  });
});

test("moves and deletes a batch after collapsing nested selections", () => {
  withProject((root) => {
    mkdirSync(join(root, "source", "nested"), { recursive: true });
    mkdirSync(join(root, "target"));
    writeFileSync(join(root, "source", "first.txt"), "1");
    writeFileSync(join(root, "source", "nested", "second.txt"), "2");
    writeFileSync(join(root, "source", "nested", "third.txt"), "3");

    const moved = moveProjectEntries(root, ["source/first.txt", "source/nested", "source/nested/second.txt"], "target");
    assert.deepEqual(moved.map((entry) => entry.path), ["target/first.txt", "target/nested"]);
    assert.equal(existsSync(join(root, "source", "first.txt")), false);
    assert.equal(existsSync(join(root, "source", "nested")), false);
    assert.equal(existsSync(join(root, "target", "nested", "third.txt")), true);

    const deleted = deleteProjectEntries(root, ["target/nested", "target/nested/third.txt", "target/first.txt"]);
    assert.deepEqual(deleted, ["target/nested", "target/first.txt"]);
    assert.equal(existsSync(join(root, "target")), true);
  });
});

test("rejects batch operations that include the project root", () => {
  withProject((root) => {
    writeFileSync(join(root, "file.txt"), "content");
    assert.throws(() => deleteProjectEntries(root, ["", "file.txt"]), /Project root cannot be deleted/);
    assert.throws(() => moveProjectEntries(root, ["."], ""), /Project root cannot be moved/);
    assert.equal(existsSync(join(root, "file.txt")), true);
  });
});

test("parses outside-project paths for host authorization but rejects linked paths", (context) => {
  const parent = mkdtempSync(join(tmpdir(), "pinory-project-boundary-"));
  const root = join(parent, "project");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  try {
    assert.equal(resolveProjectPath(root, "../outside/secret.txt"), join(outside, "secret.txt"));
    assert.equal(listProjectDirectory(root, "../outside").entries[0]?.name, "secret.txt");
    assert.throws(() => createProjectEntry(root, "", "../bad", "file"), /Invalid/);

    const link = join(root, "outside-link");
    try {
      symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      context.diagnostic(`symlink boundary check skipped: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    assert.throws(() => resolveExistingProjectPath(root, "outside-link/secret.txt"), /链接/);
    assert.throws(() => listProjectDirectory(root, "outside-link"), /链接/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("searches the requested subtree without requiring a watcher", () => {
  withProject((root) => {
    mkdirSync(join(root, "docs", "nested"), { recursive: true });
    mkdirSync(join(root, "other"));
    writeFileSync(join(root, "docs", "nested", "design-notes.md"), "notes");
    writeFileSync(join(root, "other", "design-other.md"), "notes");

    const result = searchProjectFiles(root, "design", { path: "docs" });
    assert.deepEqual(result.entries.map((entry) => entry.path), ["docs/nested/design-notes.md"]);
    assert.equal(result.truncated, false);
    assert.ok(result.scanned >= 2);
  });
});

function withProject(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "pinory-project-files-"));
  try {
    run(root);
  } finally {
    appDirectoryPages.invalidate(root);
    rmSync(root, { recursive: true, force: true });
  }
}
