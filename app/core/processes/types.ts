import type { ContainerEngine } from "../security/sandbox/container-engine.ts";

export type ProcessUsage = {
  state: "running" | "exited";
  scope: "process" | "task-tree";
  rssBytes?: number;
  cpuTimeMs?: number;
  processes?: Array<{ pid: number; parentPid?: number; name: string; rssBytes?: number; cpuTimeMs?: number }>;
  rootPid?: number;
  totalProcesses?: number;
  truncated?: boolean;
  sharedWithOtherWorkers?: boolean;
};
export type ProcessActivity = { busy: boolean; requests?: number; streams?: number; backgroundContexts?: number; views?: number; idleSince?: number };
export type ProcessDescriptor = {
  kind: "command" | "extension-worker" | "service";
  label: string;
  backend: string;
  threadId?: number;
  extension?: { kind: "app" | "plugin"; id: string };
};

/** Trusted execution identity, bound once by the execution owner, never from tool/RPC input. */
export type ProcessTarget =
  | { kind: "native"; pid?: number; sharedWithOtherWorkers?: boolean }
  | { kind: "container"; engine: ContainerEngine; container: string; taskId: string; node: string; user: string }
  | { kind: "runtime" };

/** Each adapter inspects its own PID namespace and stops through the owner's lifecycle. */
export interface ProcessAdapter {
  readonly namespace: "host" | "container" | "runtime";
  readonly pid?: number;
  inspect?(): Promise<ProcessUsage>;
  stop(): Promise<void>;
}
export interface ProcessAdapterProvider {
  bind(target: ProcessTarget, stop: () => Promise<void>): ProcessAdapter;
}
export type ProcessRegistration = ProcessDescriptor & {
  projectDir: string;
  target: ProcessTarget;
  startedAt?: number;
  sessionId?: string;
  timeoutMs?: number;
  background?: boolean;
  activity: () => ProcessActivity;
  checkActivity?: () => Promise<ProcessActivity>;
  stop: () => Promise<void>;
};
/** An owner may update activity/cleanup, but cannot retarget an existing handle. */
export type ProcessUpdate = Partial<Pick<ProcessDescriptor, "kind" | "label" | "extension"> & Pick<ProcessRegistration, "activity" | "checkActivity" | "stop" | "background" | "timeoutMs">>;
export type ProcessControl = { readonly id: string; update(patch: ProcessUpdate): void; unregister(): void; cleanupFailed(): void };
