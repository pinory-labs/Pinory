import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import type { ExecutionConstraints } from "../types.ts";
import type { PrincipalContext } from "../types.ts";

/** Open identifier: trusted host adapters do not require editing a backend union. */
export type RunnerBackend = string;

/** Streams and lifecycle events work for local processes and remote SDK sessions. */
export interface SandboxProcess extends EventEmitter {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  pid?: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
}

export type SandboxMount = { source: string; target: string;
  /** Host-issued preparation receipt, checked before any extension code starts. */
  preparedArtifact?: { token: string; fingerprint?: string };
  /** Trusted preparation only; Supervisor publishes a read-only native npm copy. */
  installerCache?: { key: string };
  /** A missing or outdated Bot dependency must not prevent unrelated tools or chat. */
  botNodeDependency?: import("./task-workspace.ts").BotNodeDependency;
  botDependencyStore?: import("./task-workspace.ts").BotDependencyStore;
};
export type SandboxLayout = {
  filesystem: "host" | "mapped";
  dependencies: "host" | "environment";
  runtimePlatform?: NodeJS.Platform;
  nodeExecutable: string;
  compiledWorker: boolean;
  mountHostRuntime: boolean;
  /** Read-only installation runtime components required by the backend. */
  runtimeComponents?: readonly string[];
};
export type SandboxAvailability = { available: boolean; reason?: string };
export type SandboxFeatures = { filesystem: boolean; network: boolean; memory: boolean; processes: boolean };
export type SandboxStartContext = {
  executable: string;
  arguments?: string[];
  shell?: boolean;
  stdin?: string;
  cwd?: string;
  projectDir?: string;
  projectTarget?: string;
  /** Host-only staged work. No caller-supplied project mounts are inherited. */
  workspace?: import('./task-workspace.ts').TaskWorkspace;
  env: NodeJS.ProcessEnv;
  constraints: ExecutionConstraints;
  requestId: string;
  /** Host-issued identity used to derive the process policy. */
  principal?: PrincipalContext;
  signal?: AbortSignal;
  /** Long-lived host-managed process whose lease must not block a boundary swap. */
  persistentService?: boolean;
  readOnlyMounts?: SandboxMount[];
  writableMounts?: SandboxMount[];
};
export type SandboxExecution = {
  process: SandboxProcess;
  processPid?: number;
  /** Immutable workload identity for ProcessManager; no platform query callbacks. */
  processTarget?: import("../../processes/types.ts").ProcessTarget;
  nativeSources?: import('../../system/native-source-view.ts').NativeExecutionSources;
  /** Stop the actual workload and descendants, including a remote workload. Idempotent. */
  terminate(): Promise<void>;
  /** Release remaining workload resources after exit. Idempotent. */
  cleanup(): Promise<void>;
};

/** Only trusted host startup code may register adapters; this is not an extension RPC. */
export interface SandboxAdapter {
  id: RunnerBackend;
  label: string;
  platforms: readonly NodeJS.Platform[];
  selectable?: boolean;
  /** Eligible for isolated-strict only when file and network boundaries are enforced. */
  isolation: "host" | "sandbox";
  priority: number;
  requiresCwd?: boolean;
  setup: string;
  layout: SandboxLayout;
  features(): SandboxFeatures;
  /** Detection only; start must still reject an unusable runtime without downgrading. */
  detect(constraints: ExecutionConstraints): SandboxAvailability;
  start(context: SandboxStartContext): Promise<SandboxExecution>;
}

export type RunnerCapability = SandboxAvailability & {
  backend: RunnerBackend;
  label: string;
  isolation: "host" | "sandbox";
  enforced: string[];
  setup: string;
  platforms: readonly NodeJS.Platform[];
  selectable: boolean;
};

export class RunnerUnavailableError extends Error {
  readonly backend: RunnerBackend;
  readonly reason?: string;
  constructor(backend: RunnerBackend, reason?: string) {
    super(`Pinory 执行后端不可用：${backend}${reason ? `（${reason}）` : ""}`);
    this.name = "RunnerUnavailableError";
    this.backend = backend;
    this.reason = reason;
  }
}
