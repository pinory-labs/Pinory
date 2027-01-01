export const workspaceProcessesEndpoint = "/api/workspace/processes";
export const workspaceProcessSampleLimit = 48;

export type WorkspaceProcess = {
  id: string;
  label: string;
  kind: "command" | "extension-worker" | "service";
  namespace: "host" | "container" | "runtime";
  startedAt: number;
  state: "running" | "stopping" | "stop_failed";
  extension?: { kind: "app" | "plugin"; id: string };
  sessionId?: string;
  timeoutMs?: number;
  background?: boolean;
  sharedGroupId?: string;
};

export type ProcessChild = { pid: number; parentPid?: number; name: string; rssBytes?: number; cpuTimeMs?: number };
export type WorkspaceProcessSample = {
  id: string;
  sampledAt: number;
  rssBytes?: number;
  cpuTimeMs?: number;
  membership?: string;
  processCount?: number;
  children?: ProcessChild[];
  truncated?: boolean;
};
