import type { WorkspaceSource } from "./workspace-contract.ts";
export type CollaborationSelection = { agents: Array<{ agentId: string }> };
export type CollaborationAssignment = { key: string; agentId: string; instruction: string; dependsOn?: string[]; continueBranchId?: string; resources?: string[] };
export type CollaborationDispatch = { taskId: string; status: CollaborationTask["status"]; branches: Array<{ branchId: string; key: string; agentId: string; status: CollaborationBranch["status"] }> };
export type CollaborationResult = { taskId: string; status: CollaborationTask["status"]; results: Array<{ branchId: string; agentId: string; agent: string; status: CollaborationBranch["status"]; result?: string; error?: string; artifact: string; usage: CollaborationUsage }> };
export type CollaborationUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; requests: number };
export type CollaborationBranch = {
  id: string; key: string; agentId: string; agentName: string; sessionId: string;
  instruction: string; dependsOn: string[]; fingerprint: string; resources?: string[];
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_attention";
  result?: string; error?: string; usage: CollaborationUsage; updatedAt: number;
};
export type CollaborationTask = {
  id: string; sourceProjectId: string; sourceAgentId: string; sourceSessionId: string; source: WorkspaceSource; installation?: string;
  messageId: string; title: string; instruction: string; fingerprint: string;
  background?: boolean;
  permissionTaskId?: string;
  sourceChain?: Array<{ kind: "user" | "project" | "session" | "runtime" | "plugin" | "app" | "skill" | "mcp-server" | "codemode" | "task-run" | "channel-worker" | "child-process"; id: string; label?: string; version?: string; fingerprint?: string }>;
  fileConstraints?: { roots?: string[]; globalAccess?: "deny" | "read" | "write"; projectConfig?: boolean; unrestrictedLocalAgent?: boolean };
  executionConstraints?: {readOnly?:boolean;network?:"allow"|"deny"|"proxy";timeoutMs?:number;maxOutputBytes?:number;maxMemoryBytes?:number;maxProcesses?:number;runner?:string;containerImage?:string;containerUser?:string;allowedEnvironment?:string[]};
  members: Array<{ agentId: string; agentName: string }>;
  status: "preparing" | "running" | "completed" | "cancelled" | "needs_attention";
  branches: CollaborationBranch[]; revision: number; updatedAt: number; createdAt: number;
};
export const emptyCollaborationUsage = (): CollaborationUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, requests: 0 });
