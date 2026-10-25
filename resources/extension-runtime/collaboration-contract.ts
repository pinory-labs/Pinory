import type { CollaborationPurpose, WorkspaceSource } from "./workspace-contract.ts";
export type CollaborationSelection = { projects: Array<{ projectId: string; purpose: CollaborationPurpose }> };
export type CollaborationAssignment = { key: string; projectId: string; instruction: string; dependsOn?: string[]; continueBranchId?: string; files?: string[] };
export type CollaborationUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; requests: number };
export type CollaborationBranch = {
  id: string; key: string; projectId: string; projectName: string; purpose: CollaborationPurpose; sessionId: string;
  instruction: string; dependsOn: string[]; fingerprint: string; files?: string[];
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_attention";
  result?: string; error?: string; usage: CollaborationUsage; updatedAt: number;
};
export type CollaborationTask = {
  id: string; sourceProjectId: string; sourceSessionId: string; source: WorkspaceSource; installation?: string;
  messageId: string; title: string; instruction: string; fingerprint: string; permissionConfirmed?: boolean;
  background?: boolean;
  permissionTaskId?: string;
  executionConstraints?: {readOnly?:boolean;network?:"allow"|"deny"|"proxy";timeoutMs?:number;maxOutputBytes?:number;maxMemoryBytes?:number;maxProcesses?:number;runner?:"local"|"restricted-local"|"linux-cgroup"|"linux-namespace"|"linux-sandbox"|"macos-sandbox"|"container"|"windows-sandbox"|"isolated-strict";containerImage?:string;containerUser?:string;allowedEnvironment?:string[]};
  members: Array<{ projectId: string; projectName: string; purpose: CollaborationPurpose }>;
  status: "preparing" | "running" | "completed" | "cancelled" | "needs_attention";
  branches: CollaborationBranch[]; revision: number; updatedAt: number; createdAt: number;
};
export const emptyCollaborationUsage = (): CollaborationUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, requests: 0 });
