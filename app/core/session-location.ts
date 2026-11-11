import { basename, dirname, resolve } from "node:path";

/** Session ownership comes from the canonical Agent storage layout, not transcript contents. */
export function sessionLocation(file: string): { projectDir: string; agentId: string } | undefined {
  const directory = dirname(resolve(file)), agent = dirname(directory), agents = dirname(agent), pi = dirname(agents);
  if (basename(directory) !== "sessions" || basename(agents) !== "agents" || basename(pi) !== ".pi") return;
  return { projectDir: dirname(pi), agentId: basename(agent) };
}
