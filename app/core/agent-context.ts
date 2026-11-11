import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { pathKey } from "./path-utils.ts";

export type ProjectAgentContext = { projectDir: string; projectId: string; agentId: string };
const contexts = new AsyncLocalStorage<ProjectAgentContext>();
export function currentProjectAgent(projectDir?: string): ProjectAgentContext | undefined {
  const current = contexts.getStore();
  if (!current || projectDir && pathKey(resolve(current.projectDir)) !== pathKey(resolve(projectDir))) return;
  return current;
}
export function withProjectAgent<T>(context: ProjectAgentContext, run: () => T): T { return contexts.run(context, run); }
