export type ExecutionFilesystem = "host" | "mapped";
export type ExecutionPathSpace = "host" | "execution" | "either";
export type ExecutionPathMount = Readonly<{ source: string; target: string }>;
export class AmbiguousExecutionPathError extends Error {
  constructor(path: string, hostResult: string, executionResult: string);
  readonly path: string;
}
export class UnmappedExecutionPathError extends Error {
  constructor(direction: "host-to-execution" | "execution-to-host", path: string);
  readonly direction: "host-to-execution" | "execution-to-host";
  readonly path: string;
}
export class ExecutionPathMapper {
  readonly filesystem: ExecutionFilesystem;
  readonly mounts: ExecutionPathMount[];
  constructor(filesystem: ExecutionFilesystem, mounts?: readonly ExecutionPathMount[]);
  static forProject(projectDir: string | undefined, filesystem: ExecutionFilesystem, projectTarget?: string): ExecutionPathMapper;
  mapPath(path: string, from: ExecutionPathSpace, to: Exclude<ExecutionPathSpace, "either">): string | undefined;
  requirePath(path: string, from: ExecutionPathSpace, to: Exclude<ExecutionPathSpace, "either">): string;
}
