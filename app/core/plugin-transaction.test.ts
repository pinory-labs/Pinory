import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PluginTransactionError, removePathTransaction, replacePathTransaction } from "./plugin-transaction.ts";

test("plugin replacement is serialized and leaves no stage or backup directories", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-transaction-"));
  const target = join(root, "demo");
  try {
    for (let version = 1; version <= 10; version += 1) {
      const result = await replacePathTransaction({
        targetPath: target,
        overwrite: true,
        stage(stagePath) {
          writeFileSync(stagePath, String(version), "utf8");
        },
        validate(stagePath) {
          assert.equal(readFileSync(stagePath, "utf8"), String(version));
        }
      });
      assert.equal(result.replaced, true);
      assert.equal(readFileSync(target, "utf8"), String(version));
    }
    assert.deepEqual(
      (await import("node:fs")).readdirSync(root).filter((name) => name.includes(".stage-") || name.includes(".backup-")),
      []
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin replacement restores the old payload when activation refresh fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-rollback-"));
  const target = join(root, "demo.txt");
  writeFileSync(target, "old", "utf8");
  try {
    await assert.rejects(
      replacePathTransaction({
        targetPath: target,
        overwrite: true,
        stage(stagePath) {
          writeFileSync(stagePath, "new", "utf8");
        },
        validate() {},
        refresh() {
          throw new Error("refresh failed");
        }
      }),
      (error: unknown) => {
        assert.equal(error instanceof PluginTransactionError, true);
        assert.equal((error as PluginTransactionError).transaction.rolledBack, true);
        return true;
      }
    );
    assert.equal(existsSync(target), true);
    assert.equal(readFileSync(target, "utf8"), "old");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin replacement leaves the old payload untouched when resource shutdown fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-stop-failure-"));
  const target = join(root, "demo.txt");
  writeFileSync(target, "old", "utf8");
  try {
    await assert.rejects(
      replacePathTransaction({
        targetPath: target,
        overwrite: true,
        stage(stagePath) {
          writeFileSync(stagePath, "new", "utf8");
        },
        validate() {},
        stopResources() {
          throw new Error("worker still owns the plugin");
        }
      }),
      (error: unknown) => {
        if (!(error instanceof PluginTransactionError)) return false;
        assert.equal(error.transaction.phases.some((phase) => phase.name === "stop_resources" && phase.status === "failed"), true);
        return true;
      }
    );
    assert.equal(readFileSync(target, "utf8"), "old");
    assert.deepEqual(
      (await import("node:fs")).readdirSync(root).filter((name) => name.includes(".stage-") || name.includes(".backup-")),
      []
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin replacement waits for a stopped Windows process to release the plugin directory", {
  skip: process.platform !== "win32"
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-handle-release-"));
  const target = join(root, "demo");
  mkdirSync(target);
  writeFileSync(join(target, "version.txt"), "old", "utf8");
  let child: ChildProcess | undefined;
  try {
    child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
      cwd: target,
      stdio: "ignore",
      windowsHide: true
    });
    await once(child, "spawn");
    await new Promise((resolveReady) => setTimeout(resolveReady, 100));
    let releaseRequested = false;

    const result = await replacePathTransaction({
      targetPath: target,
      overwrite: true,
      stage(stagePath) {
        mkdirSync(stagePath);
        writeFileSync(join(stagePath, "version.txt"), "new", "utf8");
      },
      validate(stagePath) {
        assert.equal(readFileSync(join(stagePath, "version.txt"), "utf8"), "new");
      },
      stopResources() {
        setTimeout(() => {
          releaseRequested = true;
          child?.kill();
        }, 150);
      }
    });

    assert.equal(releaseRequested, true);
    assert.equal(result.replaced, true);
    assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "new");
    assert.equal(result.phases.some((phase) => phase.name === "backup" && phase.status === "completed"), true);
  } finally {
    if (child?.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit").catch(() => {});
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin uninstall restores the old payload when lifecycle refresh fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-uninstall-"));
  const target = join(root, "demo.txt");
  writeFileSync(target, "old", "utf8");
  try {
    await assert.rejects(
      removePathTransaction({
        targetPath: target,
        refresh() {
          throw new Error("refresh failed");
        }
      }),
      (error: unknown) => error instanceof PluginTransactionError && error.transaction.rolledBack
    );
    assert.equal(readFileSync(target, "utf8"), "old");

    const result = await removePathTransaction({ targetPath: target });
    assert.equal(result.removed, true);
    assert.equal(existsSync(target), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
