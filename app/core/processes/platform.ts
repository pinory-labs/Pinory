import type { ProcessAdapter, ProcessAdapterProvider, ProcessTarget } from "./types.ts";
import { WindowsProcessAdapter, WindowsProcessSampler } from "./adapters/windows.ts";
import { PosixProcessAdapter, PosixProcessSampler } from "./adapters/posix.ts";
import { ContainerProcessAdapter, ContainerProcessSampler } from "./adapters/container.ts";
import { OwnedProcessAdapter } from "./adapters/owned.ts";
import { processCommand, type ProcessCommand } from "./adapters/command.ts";

class RuntimeProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "runtime" as const;
}

/** The single platform/backend dispatch point. Callers provide owned identity,
 * never choose platform commands or substitute a host PID for a container task. */
export class SystemProcessAdapters implements ProcessAdapterProvider {
  private readonly platform: NodeJS.Platform;
  private readonly run: ProcessCommand;
  private windows?: WindowsProcessSampler;
  private posix?: PosixProcessSampler;
  private containers?: ContainerProcessSampler;
  constructor(platform: NodeJS.Platform = process.platform, run: ProcessCommand = processCommand) { this.platform = platform; this.run = run; }
  bind(target: ProcessTarget, stop: () => Promise<void>): ProcessAdapter {
    if (target.kind === "container") return new ContainerProcessAdapter(target, stop, this.containers ??= new ContainerProcessSampler());
    if (target.kind === "runtime") return new RuntimeProcessAdapter(stop);
    if (this.platform === "win32") return new WindowsProcessAdapter(target, stop, this.windows ??= new WindowsProcessSampler(this.run));
    if (this.platform === "linux" || this.platform === "darwin") return new PosixProcessAdapter(target, stop, this.posix ??= new PosixProcessSampler(this.run));
    throw new Error(`不支持的本机进程平台：${this.platform}`);
  }
}
