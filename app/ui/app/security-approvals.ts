export type Resource = { kind: string; [key: string]: unknown };
export type Principal = { sessionId?: string; taskId?: string; projectId?: string; pluginId?: string; appId?: string; mcpServerId?: string; chain?: Array<{ label?: string; id: string; kind: string }> };
export type RequestSummary = { capability: string; operation: string; resource?: Resource; principal: Principal; source?: string; reason?: string; summary?: string; interactive?: boolean };
export type Approval = { id: string; request: RequestSummary; createdAt: string; expiresAt: string | null; decisionReason?: string; deferred?: boolean; onceOnly?: true };
export type Grant = { id: string; capability: string; category?: string; owner?: { kind: string; id: string; label?: string }; effect?: "allow" | "deny"; scope: string; principalId?: string; sessionId?: string; taskId?: string; resourcePattern?: string; operation?: string; createdAt: string; expiresAt?: string; revokedAt?: string; credentialAction?: { definition: { name: string; url: string } } };
export type Scope = { value: "once" | "session" | "task" | "project"; label: string; description: string };
