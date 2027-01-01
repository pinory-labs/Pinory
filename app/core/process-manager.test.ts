import assert from "node:assert/strict";
import test from "node:test";
import { ProcessManager } from "./process-manager.ts";
import { SystemProcessAdapters } from "./processes/platform.ts";
import type { ProcessRegistration, ProcessUpdate } from "./processes/types.ts";
import { parsePosixProcessTable } from "./processes/adapters/posix.ts";
import { ContainerProcessSampler } from "./processes/adapters/container.ts";

const projectDir = process.cwd();
function registration(patch: Partial<ProcessRegistration> = {}): ProcessRegistration {
  return { projectDir, kind: "command", label: "owned command", backend: "local", target: { kind: "native", pid: 42 },
    activity: () => ({ busy: false }), stop: async () => {}, ...patch };
}

for (const platform of ["win32", "linux", "darwin"] as const) {
  test(`ProcessManager supplies the same inventory/usage/stop contract on ${platform}`, async () => {
    let samples = 0, stops = 0;
    const manager = new ProcessManager(new SystemProcessAdapters(platform, async (command, args) => {
      samples++;
      if (platform === "win32") {
        assert.equal(command, "powershell.exe"); assert.ok(args.includes("-NonInteractive"));
        assert.ok(args.at(-1)!.includes("Get-CimInstance Win32_Process"));
        assert.ok(!args.at(-1)!.includes("CommandLine"));
        return JSON.stringify([{ pid: 42, parentPid: 1, created: "2026-01-01", name: "node", rssBytes: 4096, cpuTimeMs: 1200 }]);
      }
      assert.equal(command, "ps"); assert.deepEqual(args, ["-axo", "pid=,ppid=,rss=,time=,comm="]);
      return platform === "darwin" ? "42 1 4 0:01.20 /usr/local/bin/node\n99 1 900 8:00.00 unrelated\n"
        : "42 1 4 00:00:01.20 /usr/bin/node\n99 1 900 00:08:00 unrelated\n";
    }));
    const handle = manager.register(registration({ stop: async () => { stops++; } }));
    const list = manager.list(projectDir);
    assert.equal(list.total, 1); assert.equal(list.processes[0]!.namespace, "host");
    assert.equal(samples, 0, "register/list must not probe the OS");
    const detail = await manager.inspect(projectDir, handle.id);
    assert.equal(detail.usage?.rssBytes, 4096); assert.equal(detail.usage?.cpuTimeMs, 1200);
    assert.equal(samples, 1); assert.equal(stops, 0);
    await manager.stop(projectDir, handle.id);
    assert.equal(stops, 1); assert.equal(samples, 1, "stop uses the owned execution controller without an extra OS scan");
    assert.equal(manager.list(projectDir).total, 0);
  });
}

test("container targets never fall back to the native host adapter", async () => {
  const manager = new ProcessManager(new SystemProcessAdapters("darwin", async () => { throw new Error("queried host processes"); }));
  let stopped = false;
  const handle = manager.register(registration({ backend: "container", target: { kind: "container", engine: { name: "docker", executable: "docker" },
    container: "fixture", taskId: "67b0f22e-df7b-4a2b-865f-a5280808a5b0", node: "/pinory/runtime/node", user: "1000:1000" },
    stop: async () => { stopped = true; } }));
  const entry = manager.list(projectDir).processes[0]!;
  assert.equal(entry.namespace, "container"); assert.equal(entry.pid, undefined);
  await manager.stop(projectDir, handle.id); assert.equal(stopped, true);
});

test("container sampling batches concurrent identities and isolates an unavailable receipt", async () => {
  const first = "67b0f22e-df7b-4a2b-865f-a5280808a5b0", missing = "67b0f22e-df7b-4a2b-865f-a5280808a5b1";
  const target = { kind: "container" as const, engine: { name: "docker" as const, executable: "docker" },
    container: "project-one", taskId: first, node: "/pinory/runtime/node", user: "1000:1000" };
  const calls: string[][] = [];
  const sampler = new ContainerProcessSampler(async (_engine, args) => {
    calls.push(args);
    return { code: 0, stderr: "", stdout: JSON.stringify({ [first]: { state: "running", rootPid: 12 }, [missing]: null }) };
  });
  const results = await Promise.allSettled([sampler.sample(target), sampler.sample({ ...target, taskId: missing }),
    sampler.sample(target), sampler.sample({ ...target, container: "project-two" })]);
  assert.deepEqual(calls.map(args => [args[3], ...args.slice(7)]), [["project-one", first, missing], ["project-two", first]]);
  assert.deepEqual(results.map(row => row.status), ["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  await sampler.sample(target);
  assert.equal(calls.length, 3, "no stale container accounting retained");
});

test("unknown remote runtimes explicitly omit sampling, while owned shutdown still works", async () => {
  const manager = new ProcessManager(); let stopped = false;
  const handle = manager.register(registration({ target: { kind: "runtime" }, stop: async () => { stopped = true; } }));
  const value = await manager.inspect(projectDir, handle.id);
  assert.equal(value.usage, null); assert.ok("usageUnavailable" in value);
  await manager.stop(projectDir, handle.id); assert.equal(stopped, true);
});

test("owner updates cannot replace project, backend, PID, thread or container identity", async () => {
  let firstStops = 0, replacementStops = 0;
  const manager = new ProcessManager(new SystemProcessAdapters("linux", async () => "42 1 4 00:00:01 node"));
  const target = { kind: "native" as const, pid: 42 };
  const handle = manager.register(registration({ target, threadId: 3, stop: async () => { firstStops++; } }));
  target.pid = 900;
  handle.update({ label: "updated owner", target: { kind: "runtime" }, projectDir: "elsewhere", backend: "other", pid: 900, threadId: 99,
    stop: async () => { replacementStops++; } } as ProcessUpdate);
  const value = manager.list(projectDir).processes[0]!;
  assert.equal(value.pid, 42); assert.equal(value.backend, "local"); assert.equal(value.threadId, 3);
  assert.equal(value.namespace, "host"); assert.equal(value.label, "updated owner");
  assert.equal((await manager.inspect(projectDir, handle.id)).usage?.processes?.[0]!.pid, 42);
  await manager.stop(projectDir, handle.id);
  assert.equal(firstStops, 0); assert.equal(replacementStops, 1, "the updated owner cleanup runs inside the bound adapter");
});

test("unsupported native platforms fail before publishing a runtime", () => {
  const manager = new ProcessManager(new SystemProcessAdapters("freebsd"));
  assert.throws(() => manager.register(registration()), /不支持的本机进程平台/);
  assert.equal(manager.list(projectDir).total, 0);
});

test("isolated manager instances cannot see each other's runtime handles", async () => {
  const one = new ProcessManager(), two = new ProcessManager();
  const handle = one.register(registration());
  assert.equal(two.list(projectDir).total, 0);
  await assert.rejects(two.stop(projectDir, handle.id), /已失效/);
  handle.unregister();
});

test("concurrent inspection shares one in-flight OS sample and retains no polling cache", async () => {
  let samples = 0, complete!: (value: string) => void;
  const gate = new Promise<string>(resolve => { complete = resolve; });
  const manager = new ProcessManager(new SystemProcessAdapters("darwin", async () => { samples++; return gate; }));
  const handle = manager.register(registration());
  const one = manager.inspect(projectDir, handle.id), two = manager.inspect(projectDir, handle.id);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(samples, 1);
  complete("42 1 4 0:00.12 node");
  const [a, b] = await Promise.all([one, two]); assert.deepEqual(a.usage, b.usage);
  await manager.inspect(projectDir, handle.id); assert.equal(samples, 2);
  handle.unregister();
});

test("POSIX accounting handles BSD fractional minutes, Linux days and bounded child detail", () => {
  const table = ["42 1 4 1-02:03:04 /usr/bin/node", ...Array.from({ length: 205 }, (_, index) => `${100 + index} 42 2 0:00.25 /usr/bin/child`),
    "900 1 9999 03:00:00 /private/unrelated"];
  const usage = parsePosixProcessTable(table.join("\n"), 42);
  assert.equal(usage.totalProcesses, 206); assert.equal(usage.truncated, true); assert.equal(usage.processes?.length, 200);
  assert.equal(usage.rssBytes, (4 + 205 * 2) * 1024); assert.equal(usage.cpuTimeMs, 93_784_000 + 205 * 250);
  assert.deepEqual(parsePosixProcessTable("", 42), { state: "exited", scope: "task-tree" });
  assert.throws(() => parsePosixProcessTable("unreadable process data", 42), /无法解析/);
});

test("Windows shares a concurrent snapshot across owned trees and rejects PID reuse", async () => {
  let samples = 0, complete!: (value: string) => void;
  const manager = new ProcessManager(new SystemProcessAdapters("win32", async () => {
    samples++; return new Promise(resolve => { complete = resolve; });
  }));
  const first = manager.register(registration()), second = manager.register(registration({ target: { kind: "native", pid: 51 } }));
  const row = (pid: number, parentPid: number, created: string) => ({ pid, parentPid, created, name: `pid-${pid}`, rssBytes: 1, cpuTimeMs: 2 });
  const one = manager.inspect(projectDir, first.id), two = manager.inspect(projectDir, second.id);
  await Promise.resolve();
  assert.equal(samples, 1);
  complete(JSON.stringify([row(42, 1, "02"), row(43, 42, "03"), row(44, 42, "01"), row(51, 1, "01"), row(55, 1, "01")]));
  assert.deepEqual((await one).usage?.processes?.map(p => p.pid), [42, 43]);
  assert.deepEqual((await two).usage?.processes?.map(p => p.pid), [51]);
  const reused = manager.inspect(projectDir, first.id);
  await Promise.resolve();
  assert.equal(samples, 2);
  complete(JSON.stringify([row(42, 1, "04")]));
  assert.equal((await reused).usage?.state, "exited");
  const failed = manager.inspect(projectDir, second.id);
  await Promise.resolve();
  complete("invalid sample");
  await assert.rejects(failed, SyntaxError);
});

test("workspace samples shared roots once and returns only expanded, project-owned children", async () => {
  let samples = 0;
  const manager = new ProcessManager(new SystemProcessAdapters("linux", async () => {
    samples++;
    return "42 1 4 00:00:01 /usr/bin/worker\n43 42 2 00:00:02 /usr/bin/child\n90 1 10 00:00:01 separate\n99 1 999 00:00:01 unrelated";
  }));
  const shared = { kind: "native" as const, pid: 42, sharedWithOtherWorkers: true };
  const first = manager.register(registration({ target: shared, sessionId: "current", timeoutMs: 1500 }));
  const second = manager.register(registration({ target: shared, background: true }));
  const third = manager.register(registration({ target: { kind: "native", pid: 90 } }));
  const other = manager.register(registration({ projectDir: "/elsewhere", target: { kind: "native", pid: 99 } }));
  const inventory = manager.workspaceList(projectDir);
  assert.equal(samples, 0);
  assert.deepEqual(inventory.processes.map(row => row.sharedGroupId), [first.id, first.id, undefined]);
  assert.equal(inventory.processes[0]?.timeoutMs, 1500);
  assert.equal(inventory.processes[1]?.background, true);
  assert.ok(!Object.hasOwn(inventory.processes[0]!, "pid"));
  const result = await manager.sampleWorkspace(projectDir, [first.id, second.id, third.id, other.id], new Set([first.id, other.id]));
  assert.equal(samples, 1, "a refresh starts one native sample, even with several roots");
  assert.equal(result.length, 2);
  const root = result.find(row => row.id === first.id)!;
  assert.equal(root.rssBytes, 6144);
  assert.equal(root.processCount, 2);
  assert.deepEqual(root.children?.map(row => row.pid), [43]);
  assert.equal(result.find(row => row.id === third.id)?.children, undefined);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await manager.sampleWorkspace(projectDir, [first.id], new Set(), aborted.signal), []);
  assert.equal(samples, 1);
});
