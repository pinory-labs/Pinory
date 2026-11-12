import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";

export class ContainerProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "container" as const;
  private readonly target: Extract<ProcessTarget, { kind: "container" }>;
  constructor(target: Extract<ProcessTarget, { kind: "container" }>, stop: () => Promise<void>) {
    super(stop); this.target = { ...target, engine: { ...target.engine } };
  }
  async inspect(): Promise<ProcessUsage> {
    // No Docker dependency initialization on native-only runs or metadata queries.
    const [{ runContainerCommand }, { containerTaskProcessUsage }] = await Promise.all([
      import("../../security/sandbox/container-command.ts"), import("./container-sample.ts")
    ]);
    const { engine, container, taskId, node, user } = this.target;
    const result = await runContainerCommand(engine, ["exec", "--user", user, container, node, "-e", containerTaskProcessUsage, taskId], 5000);
    if (result.code !== 0 || result.timedOut) throw new Error("无法读取容器任务进程占用："
      + (result.timedOut ? "查询超时" : result.stderr.trim() || `exit ${result.code}`));
    return JSON.parse(result.stdout!.trim());
  }
}
