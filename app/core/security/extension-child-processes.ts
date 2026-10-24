import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { spawn, type ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MessagePort } from "node:worker_threads";

export type ExtensionChildEvent = { type: "pinory.child.spawn" | "pinory.child.exit"; pid: number };

/** Catch ordinary Node child_process use as well as Host-managed commands.
 * The supervisor retains ownership even when the worker crashes or is terminated.
 * This is resource accounting for trusted code, not a security sandbox. */
export function trackExtensionChildProcesses(port: MessagePort): () => void {
  const report = (type: ExtensionChildEvent["type"], child: ChildProcess) => {
    if (child.pid) port.postMessage({ type, pid: child.pid } satisfies ExtensionChildEvent);
  };
  const created = (message: unknown) => {
    const child = (message as { process: ChildProcess }).process;
    child.once("spawn", () => report("pinory.child.spawn", child));
    child.once("exit", () => report("pinory.child.exit", child));
  };
  subscribe("child_process", created);
  return () => unsubscribe("child_process", created);
}

async function descendantPids(pid: number): Promise<number[]> {
  const parents = new Map<number, number[]>();
  if (process.platform === "linux") {
    const entries = await readdir("/proc");
    await Promise.all(entries.filter(entry => /^\d+$/.test(entry)).map(async entry => {
      try {
        const stat = await readFile(`/proc/${entry}/stat`, "utf8");
        const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        const list = parents.get(parent) ?? []; list.push(Number(entry)); parents.set(parent, list);
      } catch { /* Processes can exit while enumerating. */ }
    }));
  } else {
    const rows = await new Promise<string>(resolve => {
      const ps = spawn("/bin/ps", ["-axo", "pid=,ppid="], { stdio: ["ignore", "pipe", "ignore"] });
      let text = "";
      ps.stdout.on("data", chunk => { if (text.length < 4 * 1024 * 1024) text += chunk; });
      ps.once("error", () => resolve("")); ps.once("close", () => resolve(text));
    });
    for (const row of rows.trim().split("\n")) {
      const [child, parent] = row.trim().split(/\s+/).map(Number);
      if (!child || !parent) continue;
      const list = parents.get(parent) ?? []; list.push(child); parents.set(parent, list);
    }
  }
  const result: number[] = [], seen = new Set<number>([pid]);
  const collect = (parent: number) => { for (const child of parents.get(parent) ?? []) if (!seen.has(child)) { seen.add(child); collect(child); result.push(child); } };
  collect(pid);
  return result;
}

/** Only called with child PIDs recorded by this local worker, never a host PID. */
export async function terminateExtensionChildTree(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (process.platform === "win32") {
    await new Promise<void>(resolve => {
      const killer = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      const timer = setTimeout(() => { killer.kill(); resolve(); }, 3000);
      const done = () => { clearTimeout(timer); resolve(); };
      killer.once("error", done); killer.once("close", done);
    });
    return;
  }
  // A detached child has its own group. Otherwise enumerate descendants rather
  // than signalling the shared Pinory process group.
  try { process.kill(-pid, "SIGKILL"); return; } catch { /* Not a group leader. */ }
  for (const child of [...await descendantPids(pid).catch(() => []), pid]) {
    try { process.kill(child, "SIGKILL"); } catch { /* Already exited. */ }
  }
}
