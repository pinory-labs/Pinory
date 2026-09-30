export type PendingSecretRequest = {
  id: string;
  projectId: string;
  pluginId: string;
  secretRef: { source: "provider"; provider: string; id: string };
  field: "secret" | "username";
  action: string;
  taskId?: string;
  taskLabel?: string;
  origin?: string;
  approvalFields: Array<"secret" | "username">;
  expiresAt: string;
};

export type SecretApprovalStatus = { requiresUnlock: boolean; label?: string };
