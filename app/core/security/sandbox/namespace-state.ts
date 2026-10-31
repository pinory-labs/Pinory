import { runContainerCommand } from "./container-command.ts";
import type { ContainerRuntime } from "./container-engine.ts";

export type NamespaceState = "present" | "absent" | "unknown";
type InspectResult = { code: number | null; stderr: string };
type InspectCommand = (runtime: ContainerRuntime, args: string[]) => Promise<InspectResult>;

/** Only a successful daemon reply proving absence permits stale-resource recovery. */
export async function inspectContainerNamespace(runtime: ContainerRuntime, id: string, run: InspectCommand = (engine, args) => runContainerCommand(engine, args, 5000)): Promise<NamespaceState> {
  if (!/^(?:[a-f0-9]{12}|[a-f0-9]{64})$/.test(id)) return "unknown";
  try {
    const result = await run(runtime, ["inspect", "--type", "container", id]);
    if (result.code === 0) return "present";
    const missing = new RegExp(`(?:no such (?:object|container):\\s*${id}|container [\"']?${id}[\"']? (?:does not exist|not found))`, "i");
    return result.code === 1 && missing.test(result.stderr) ? "absent" : "unknown";
  } catch { return "unknown"; }
}

