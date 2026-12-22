import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { botContainerRoot, botContainerSourcePath, botTaskPath, botWorkspaceWorker, assertDetachedWorkspace,
  type BotWorkspaceSourceMount } from "./task-workspace.ts";
import { dependencyStorage } from "./dependency-storage.ts";
import type { SandboxStartContext } from "./types.ts";

test("Bot workspace accepts only host-issued read-only task mounts from approved source roots", () => {
  const sourceProject = mkdtempSync(join(tmpdir(), "pinory-bot-source-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-bot-outside-"));
  try {
    const taskId = "d9b2a7b0-52b0-4c30-85a0-d2e2bd4d2f1a";
    const source = join(sourceProject, "materials");
    mkdirSync(source);
    const mount = { source, target: "/workspace/source/materials" };
    const context: SandboxStartContext = {
      executable: "/pinory/runtime/node",
      arguments: [botWorkspaceWorker],
      cwd: botTaskPath(taskId),
      projectDir: botContainerRoot(sourceProject),
      workspace: { kind: "bot", taskId, poolRoot: botContainerRoot(sourceProject), sourceProject,
        sourceMounts: [mount] },
      readOnlyMounts: [mount],
      env: {},
      constraints: { network: "deny", globalAccess: "deny" },
      requestId: taskId,
    };

    assert.equal(botContainerSourcePath(source, sourceProject), "/pinory/bot-source-project/materials");
    assert.doesNotThrow(() => assertDetachedWorkspace(context));
    assert.throws(() => botContainerSourcePath(outside, sourceProject), /Bot 只允许/);
    assert.throws(() => assertDetachedWorkspace({ ...context, workspace: {
      ...context.workspace!, sourceMounts: [{ source, target: "/workspace/.pinory-worker/worker.mjs" }],
    } }));
    assert.throws(() => assertDetachedWorkspace({ ...context, readOnlyMounts: [] }));
    const storage = dependencyStorage(sourceProject, "container");
    const binding = storage.extension("fixture", "app");
    const packageRoot = "/workspace/package/extensions/extension-0";
    const platform = `linux-${process.arch}`;
    const store = { ...binding.mount, botDependencyStore: { packageRoot, platform } };
    const modules = { source: binding.nodeModules(platform), target: `${packageRoot}/node_modules`,
      botNodeDependency: { locks: [{ name: "package-lock.json", hash: "a".repeat(24) }],
        runtime: `/pinory/runtime/node/22.21.1/${platform}/bin/node`, version: "22.21.1" } };
    const check = (sourceMounts: BotWorkspaceSourceMount[]) =>
      assertDetachedWorkspace({ ...context, workspace: { ...context.workspace!, sourceMounts }, readOnlyMounts: sourceMounts });
    assert.doesNotThrow(() => check([store, modules]));
    assert.throws(() => check([modules]));
    assert.throws(() => check([store, { ...modules, source: storage.extension("other", "app").nodeModules(platform) }]));
    assert.throws(() => check([{ ...store, source: storage.extension("other", "app").mount.source }, modules]));
    assert.equal(resolve(context.projectDir!), botContainerRoot(sourceProject));
  } finally {
    rmSync(sourceProject, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
