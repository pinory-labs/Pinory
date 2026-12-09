import { controlPlane } from "../control-plane/index.ts";
import { createSystemPrincipal } from "./broker.ts";
import type { PrincipalContext } from "./types.ts";
import { currentRequestIdentity } from "../request-identity.ts";

/** Only Core resolves directory locations to registered project identities. */
export function createProjectPrincipal(projectPath: string, overrides: Partial<PrincipalContext> = {}): PrincipalContext {
  // Transient Core contexts (probes and isolated fixtures) have no durable registration.
  // They keep a local scope; registered projects always use their immutable ID.
  const plane = controlPlane(), identity = currentRequestIdentity();
  if (identity) plane.identity.assertAuthority(identity);
  const projectId = plane.projects.findByPath(projectPath)?.id ?? projectPath;
  if (identity?.provider === 'oidc' && !identity.projectIds?.includes(projectId)) throw new Error('无权访问此系统');
  const principal = createSystemPrincipal({ ...overrides, projectId, projectPath });
  if (!principal.chain.some(item => item.kind === "project")) principal.chain.unshift({ kind: "project", id: projectId });
  return principal;
}
