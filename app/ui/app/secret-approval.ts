import type { CredentialActionDefinition } from "../../shared/credential-actions.ts";

type PendingSecretUseRequest = {
  kind: "use";
  id: string;
  projectId: string;
  pluginId: string;
  secretRef: { source: "provider"; provider: string; id: string };
  field: "secret" | "username";
  action: string;
  taskId?: string;
  taskLabel?: string;
  origin?: string;
  credentialAction?: CredentialActionDefinition;
  approvalFields: Array<"secret" | "username">;
  permissionSource?: {kind:'app'|'plugin';id:string};
  expiresAt: string | null;
};
type PendingSecretUnlockRequest = {
  kind: "unlock";
  id: string;
  projectId: string;
  pluginId: string;
  sessionId?: string;
  provider: string;
  scope?: string;
  label?: string;
  expiresAt: string | null;
};
export type PendingSecretRequest = PendingSecretUseRequest | PendingSecretUnlockRequest;

export type SecretApprovalStatus = { requiresUnlock: boolean; label?: string; supportsAutomation?: boolean; sourceAgentName?: string };
