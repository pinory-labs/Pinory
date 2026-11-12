import { runContainerCommand } from "./container-command.ts";
import type { ContainerRuntime } from "./container-engine.ts";

export type NamespaceState = "present" | "absent" | "unknown";
type InspectResult = { code: number | null; stderr: string; stdout?: string };
type InspectCommand = (runtime: ContainerRuntime, args: string[]) => Promise<InspectResult>;

/** Only a successful daemon reply proving absence permits stale-resource recovery. */
export async function inspectContainerNamespace(runtime: ContainerRuntime, id: string, run: InspectCommand = (engine, args) => runContainerCommand(engine, args, 5000), nodeExecutable?: string, observedAt?: string): Promise<NamespaceState> {
  const task = /^([a-f0-9]{12})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(id);
  const container = task?.[1] ?? id;
  if (!/^(?:[a-f0-9]{12}|[a-f0-9]{64})$/.test(container)) return "unknown";
  try {
    const result = await run(runtime, ["inspect", "--type", "container", container]);
    if (result.code === 0) {
      // A container can keep its ID while all of its process namespaces have
      // been destroyed and recreated. A positive restart timestamp proves that.
      if (observedAt && Number.isFinite(Date.parse(observedAt))) {
        try {
          const state = JSON.parse(result.stdout ?? "")[0]?.State;
          if (Date.parse(state?.StartedAt) > Date.parse(observedAt)) return "absent";
        } catch { /* No positive proof; continue with the task identity. */ }
      }
      if (!task) return "present";
      if (!nodeExecutable) return "unknown";
      const checked = await run(runtime, ["exec", container, nodeExecutable, "-e", inspectTaskScript, task[2]!]);
      return checked.code === 0 && ["present", "absent"].includes(checked.stdout?.trim() ?? "") ? checked.stdout!.trim() as NamespaceState : "unknown";
    }
    const missing = new RegExp(`(?:no such (?:object|container):\\s*${container}|container [\"']?${container}[\"']? (?:does not exist|not found))`, "i");
    return result.code === 1 && missing.test(result.stderr) ? "absent" : "unknown";
  } catch { return "unknown"; }
}

// Runs in the container's management namespace only on an ownership conflict.
// Inspect one host-issued task record and one process; never scan projects or PIDs.
const inspectTaskScript = String.raw`
const fs = require('node:fs'), id = process.argv[1];
if (!/^[a-f0-9-]{36}$/.test(id)) process.exit(1);
try {
  const record = JSON.parse(fs.readFileSync('/tmp/pinory-tasks/' + id + '.json', 'utf8'));
  if (!Number.isSafeInteger(record.supervisor) || record.supervisor < 2 || !/^\d+$/.test(record.supervisorStart)) process.exit(1);
  const stat = fs.readFileSync('/proc/' + record.supervisor + '/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(') ') + 2).trim().split(/\s+/);
  console.log(fields[0] === 'Z' || fields[19] !== record.supervisorStart ? 'absent' : 'present');
} catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') console.log('absent'); else process.exit(1); }
`;
