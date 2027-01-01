import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";
import type { RunContainerCommand } from "../../security/sandbox/container-command.ts";

type Target = Extract<ProcessTarget, { kind: "container" }>;
type Waiter = { resolve: (usage: ProcessUsage) => void; reject: (error: unknown) => void };
type Batch = { target: Target; tasks: Map<string, Waiter[]> };
const batchSize = 24;

/** Concurrent reads of one container share a /proc walk and one Docker exec. */
export class ContainerProcessSampler {
  private readonly pending = new Map<string, Batch>();
  private readonly run?: RunContainerCommand;
  private active = 0;
  private scheduled = false;
  constructor(run?: RunContainerCommand) { this.run = run; }

  sample(target: Target): Promise<ProcessUsage> {
    const { engine, container, node, user, taskId } = target;
    const key = JSON.stringify([engine.name, engine.executable, engine.distribution, container, node, user]);
    let batch = this.pending.get(key);
    if (!batch) { batch = { target, tasks: new Map() }; this.pending.set(key, batch); }
    const tasks = batch.tasks;
    return new Promise((resolve, reject) => {
      const waiters = tasks.get(taskId) ?? [];
      waiters.push({ resolve, reject });
      tasks.set(taskId, waiters);
      if (!this.scheduled && this.active < 4) {
        this.scheduled = true;
        queueMicrotask(() => { this.scheduled = false; this.drain(); });
      }
    });
  }

  private drain() {
    while (this.active < 4 && this.pending.size) {
      const [key, batch] = this.pending.entries().next().value!;
      const tasks = [...batch.tasks.entries()].slice(0, batchSize);
      this.pending.delete(key);
      for (const [id] of tasks) batch.tasks.delete(id);
      if (batch.tasks.size) this.pending.set(key, batch);
      this.active++;
      void this.read(batch.target, tasks).finally(() => { this.active--; this.drain(); });
    }
  }

  private async read({ engine, container, node, user }: Target, tasks: [string, Waiter[]][]) {
    try {
      const [run, { containerTaskProcessUsage }] = await Promise.all([
        this.run ?? import("../../security/sandbox/container-command.ts").then(module => module.runContainerCommand),
        import("./container-sample.ts")
      ]);
      const result = await run(engine, ["exec", "--user", user, container, node, "-e", containerTaskProcessUsage, ...tasks.map(([id]) => id)], 5000);
      if (result.code !== 0 || result.timedOut) throw new Error("Unable to sample container tasks");
      const usages = JSON.parse(result.stdout!.trim()) as Record<string, ProcessUsage | null>;
      for (const [id, waiters] of tasks) {
        const usage = usages[id];
        for (const waiter of waiters) {
          if (usage) waiter.resolve(usage); else waiter.reject(new Error("Unable to sample this container task"));
        }
      }
    } catch (error) {
      for (const [, waiters] of tasks) for (const waiter of waiters) waiter.reject(error);
    }
  }
}

export class ContainerProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "container" as const;
  private readonly target: Target;
  private readonly sampler: ContainerProcessSampler;
  constructor(target: Target, stop: () => Promise<void>, sampler: ContainerProcessSampler) {
    super(stop); this.target = { ...target, engine: { ...target.engine } }; this.sampler = sampler;
  }
  inspect() { return this.sampler.sample(this.target); }
}
