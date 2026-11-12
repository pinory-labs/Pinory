import { flushSecurityAuditLogs } from "./security/audit.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { applyGitReviewAction, parseGitNumstat, parseGitPorcelainStatus, readGitReviewDiff, readGitReviewSummary } from "./git-review.ts";

test("parses NUL-delimited status and rename records", () => {
  const files = parseGitPorcelainStatus(" M plain.txt\0R  renamed.txt\0old.txt\0?? new.txt\0");
  assert.deepEqual(files.map((file) => ({ path: file.path, previousPath: file.previousPath, status: file.status })), [
    { path: "new.txt", previousPath: undefined, status: "untracked" },
    { path: "plain.txt", previousPath: undefined, status: "modified" },
    { path: "renamed.txt", previousPath: "old.txt", status: "renamed" }
  ]);
});

test("parses normal, binary, and renamed numstat records", () => {
  const stats = parseGitNumstat("2\t1\tplain.txt\x00-\t-\timage.png\x003\t0\t\x00old.txt\x00new.txt\x00");
  assert.deepEqual(stats, [
    { path: "plain.txt", additions: 2, deletions: 1, binary: false },
    { path: "image.png", additions: 0, deletions: 0, binary: true },
    { path: "new.txt", additions: 3, deletions: 0, binary: false }
  ]);
});

test("summarizes, previews, stages, unstages, and reverts a repository", async (context) => {
  if (spawnSync("git", ["--version"], { windowsHide: true }).status !== 0) {
    context.skip("Git is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "pinory-git-review-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted" });
    git(root, "init");
    git(root, "config", "user.email", "pinory@example.invalid");
    git(root, "config", "user.name", "PiAgentUI Test");
    writeFileSync(join(root, "tracked.txt"), "before\n", "utf8");
    git(root, "add", "tracked.txt");
    git(root, "commit", "-m", "initial");

    writeFileSync(join(root, "tracked.txt"), "after\nsecond\n", "utf8");
    writeFileSync(join(root, "new.txt"), "new\nfile\n", "utf8");
    mkdirSync(join(root, ".pi", "session-index"), { recursive: true });
    // Execution authority lives outside the project. Create a real project
    // configuration fixture instead of assuming writing authority creates it.
    writeFileSync(join(root, ".pi", "settings.json"), "{}\n", "utf8");
    writeFileSync(join(root, ".pi", "session-index", "session.json"), "{}\n", "utf8");
    const initial = await readGitReviewSummary(root);
    assert.equal(initial.repository, true);
    assert.deepEqual(initial.files.map((file) => file.path), [".pi/settings.json", "new.txt", "tracked.txt"]);
    assert.ok(initial.additions >= 3);
    await assert.rejects(() => readGitReviewDiff(root, ".pi/pinory/security/execution-audit.jsonl"), /改动列表/);
    await assert.rejects(() => readGitReviewDiff(root, ".pi/session-index/session.json"), /改动列表/);

    const diff = await readGitReviewDiff(root, "tracked.txt");
    assert.match(diff.content, /\+after/);
    assert.match(diff.content, /-before/);

    const staged = await applyGitReviewAction(root, "stage", "tracked.txt");
    assert.equal(staged.files.find((file) => file.path === "tracked.txt")?.staged, true);
    const unstaged = await applyGitReviewAction(root, "unstage", "tracked.txt");
    assert.equal(unstaged.files.find((file) => file.path === "tracked.txt")?.staged, false);

    await applyGitReviewAction(root, "revert", "new.txt");
    assert.equal(existsSync(join(root, "new.txt")), false);
    await assert.rejects(() => readGitReviewDiff(root, "../outside.txt"), /边界|改动列表/);
  } finally {
    await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true });
  }
});

test("does not treat a project ignored by a parent repository as a review workspace", async (context) => {
  if (spawnSync("git", ["--version"], { windowsHide: true }).status !== 0) {
    context.skip("Git is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "pinory-ignored-review-"));
  const project = join(root, "userdata", "project");
  try {
    git(root, "init");
    writeFileSync(join(root, ".gitignore"), "userdata/\n", "utf8");
    mkdirSync(project, { recursive: true });
    writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
    writeFileSync(join(project, "generated.txt"), "content\n", "utf8");
    const summary = await readGitReviewSummary(project);
    assert.equal(summary.repository, false);
    assert.match(summary.error ?? "", /忽略/);
  } finally {
    await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}
