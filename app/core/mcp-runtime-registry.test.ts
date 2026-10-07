import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { hostStateDir } from "./paths.ts";
import { listMcpRuntimes, registerMcpRuntime, stopMcpRuntimes } from "./mcp-runtime-registry.ts";

test("same-ID App and plugin MCP runtimes stop independently", async () => {
  const rootId = `registry-kind-${process.pid}-${Date.now()}`;
  const stopped: string[] = [];
  const registrations = ["app", "plugin"].map(kind => registerMcpRuntime({ ...runtimeOptions(`${rootId}-${kind}`),
    pluginId: rootId, extensionKind: kind as "app" | "plugin", stop: async () => { stopped.push(kind); } }));
  try {
    await stopMcpRuntimes({ pluginId: rootId, extensionKind: "app" }, "test");
    assert.deepEqual(stopped, ["app"]);
    assert.equal(listMcpRuntimes({ pluginId: rootId, extensionKind: "plugin" }).length, 1);
  } finally { await Promise.all(registrations.map(runtime => runtime.unregister("stopped"))); }
});

test("MCP registry rejects replacement of an active runtime id", async () => {
  const id = `registry-duplicate-${process.pid}-${Date.now()}`;
  const first = registerMcpRuntime(runtimeOptions(id));
  try {
    assert.throws(
      () => registerMcpRuntime(runtimeOptions(id)),
      /already active and cannot be replaced/i
    );
  } finally {
    await first.unregister("stopped");
  }
});

test("MCP registry keeps a live PID and its ownership file until exit is confirmed", async () => {
  const id = `registry-live-pid-${process.pid}-${Date.now()}`;
  const ownershipFile = join(hostStateDir, `mcp-workers-${process.pid}.json`);
  let child: ChildProcess | undefined;
  let runtime: ReturnType<typeof registerMcpRuntime> | undefined;
  try {
    child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
      stdio: "ignore",
      windowsHide: true
    });
    await once(child, "spawn");
    assert.ok(child.pid);

    runtime = registerMcpRuntime(runtimeOptions(id));
    runtime.update({ status: "running", pid: child.pid });
    assert.equal(existsSync(ownershipFile), true);
    assert.match(readFileSync(ownershipFile, "utf8"), new RegExp(`\\b${child.pid}\\b`));

    await assert.rejects(runtime.unregister("stopped"), /still running and remains registered/i);
    assert.equal(listMcpRuntimes().some((entry) => entry.id === id && entry.pid === child?.pid), true);
    assert.equal(existsSync(ownershipFile), true);
    assert.match(readFileSync(ownershipFile, "utf8"), new RegExp(`\\b${child.pid}\\b`));

    const exitPromise = once(child, "exit");
    child.kill();
    await exitPromise;
    await runtime.unregister("stopped");
    assert.equal(listMcpRuntimes().some((entry) => entry.id === id), false);
  } finally {
    if (child?.exitCode === null && child.signalCode === null) {
      const exitPromise = once(child, "exit");
      child.kill();
      await exitPromise.catch(() => {});
    }
    await runtime?.unregister("stopped").catch(() => {});
  }
});

function runtimeOptions(id: string) {
  return {
    id,
    ownerId: `test-owner-${process.pid}`,
    cwd: process.cwd(),
    pluginId: "test-plugin",
    pluginPath: process.cwd(),
    serverName: "test-server",
    transport: "stdio" as const,
    stop: async () => {}
  };
}
