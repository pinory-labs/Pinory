import type { CreateAgentSessionServicesOptions, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { agentToolPolicy } from "./agent-tool-policy.ts";
import turnPlan from "./pi-extensions/turn-plan/index.ts";

export type AgentResourceOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
export type AgentPromptLayers = { systemPrompt?: string; appendSystemPrompt: string[]; agentRules: string[] };

/** Capabilities that act on the session itself and need no host workspace access. */
export function agentSessionFactories(): NonNullable<AgentResourceOptions["extensionFactories"]> {
  return [
    { name: "pinory-agent-tool-policy", factory: agentToolPolicy },
    { name: "pinory-turn-plan", factory: turnPlan },
  ];
}

export const emptyAgentContextFiles: NonNullable<AgentResourceOptions["agentsFilesOverride"]> = () => ({ agentsFiles: [] });

/** The configured layers have the same order in every workspace. */
export function agentSessionPrompt(layers: AgentPromptLayers | undefined, view: {
  documentation?: string;
  identity?: string;
  boundary?: string;
  defaultSystem?: string;
}): Pick<AgentResourceOptions, "systemPrompt" | "appendSystemPrompt" | "noContextFiles"> {
  return {
    systemPrompt: layers?.systemPrompt ?? view.defaultSystem,
    appendSystemPrompt: [
      ...(layers?.appendSystemPrompt ?? []), view.documentation, view.identity, ...(layers?.agentRules ?? []), view.boundary,
    ].filter((section): section is string => Boolean(section)),
    // Pinory already resolved the project rules. Skip Pi's independent scan.
    noContextFiles: true,
  };
}

/** Set the actual execution cwd in Pi's prompt without changing its host session cwd. */
export function agentWorkspacePrompt(workDir: string): ExtensionFactory {
  return pi => {
    pi.on("before_agent_start", event => { event.systemPromptOptions.cwd = workDir; });
  };
}
