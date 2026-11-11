import type { WorkspaceShellPolicy } from "../shared/agents.ts";

/** Deployment configuration is host-owned; project files and URL arguments cannot change it. */
export function workspaceShellPolicy(): WorkspaceShellPolicy {
  const value = process.env.PINORY_DEPLOYMENT_KIND;
  const deploymentKind = value === "enterprise" || value === "cloud" ? value : "personal-local";
  return { deploymentKind, projectNavigation: deploymentKind === "personal-local" ? "local-picker" : "managed" };
}
