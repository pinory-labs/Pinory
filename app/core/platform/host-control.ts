import {
  openingJobSchema,
  projectStorageBytes,
  ManagedProjectProvisioner,
  storagePoolActivation,
  resizeManagedProjectStorage,
} from "./project-provisioner.ts";
import { z } from "zod";
import { syncHosting } from "./hosting.ts";
import { isExecutionMode, type ExecutionMode } from "../../shared/execution-mode.ts";

const executionMode = z.custom<ExecutionMode>(isExecutionMode);
const openingPermission = z.object({ ok: z.literal(true) });
const executionChange = z.object({
  projectId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  revision: z.uuid(),
  mode: executionMode,
});
const computeChange = z.object({
  projectId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  revision: z.uuid(),
  cpuCores: z.number().min(0.1).max(1024).nullable(),
  memoryBytes: z.number().int().min(64 * 1024 ** 2).max(2 ** 50).nullable(),
});
const storageChange = z.object({
  projectId: z.uuid(),
  revision: z.uuid(),
  storageBytes: projectStorageBytes,
});
type ComputeChange = z.infer<typeof computeChange>;
type ComputeResult = { revision: string; error?: string };
type RuntimeSettings = {
  storageFacts?(): {id:string; managed:boolean; usedBytes?:number; measuredAt?:number}[];
  list(): { id: string; mode: ExecutionMode }[];
  apply(projectId: string, mode: ExecutionMode, signal: AbortSignal): Promise<ExecutionMode>;
};
// Keep each signed control report bounded even if the host has many projects.
const modesPerReport = 1000;

export interface HostControlTransport {
  connected(): boolean;
  unavailable?(): void;
  request(
    action: "control" | "complete",
    payload: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown>;
  release(): Promise<unknown>;
}
/** One request at a time, one cancellable timer. No per-user background loops. */
export class HostControlAgent {
  private controller?: AbortController;
  private task?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private polling = false;
  private reportedModes = false;
  private pendingModes?: ReturnType<RuntimeSettings["list"]>;
  private failures = 0;
  private nextStorageReport = 0;
  private storageBatch?: ReturnType<NonNullable<RuntimeSettings["storageFacts"]>>;
  private readonly transport: HostControlTransport;
  private readonly projects: Pick<ManagedProjectProvisioner, "provision"> & Partial<Pick<ManagedProjectProvisioner,"retire">>;
  private readonly execution?: RuntimeSettings;
  private readonly applyCompute?: (change: ComputeChange, signal: AbortSignal) => Promise<void>;
  constructor(
    transport: HostControlTransport,
    projects: Pick<ManagedProjectProvisioner, "provision"> & Partial<Pick<ManagedProjectProvisioner,"retire">> = new ManagedProjectProvisioner(),
    execution?: RuntimeSettings,
    applyCompute?: (change: ComputeChange, signal: AbortSignal) => Promise<void>,
  ) {
    this.transport = transport;
    this.projects = projects;
    this.execution = execution;
    this.applyCompute = applyCompute;
  }
  start(): void {
    if (this.controller) return;
    this.reportedModes = false;
    this.nextStorageReport = 0;
    this.storageBatch = undefined;
    this.pendingModes = undefined;
    this.controller = new AbortController();
    this.schedule(0, this.controller);
  }
  private schedule(ms: number, controller: AbortController): void {
    this.timer = setTimeout(() => {
      this.task = this.tick(controller.signal).finally(() => {
        if (this.controller !== controller) return;
        this.task = undefined;
        if (
          this.controller &&
          !this.controller.signal.aborted &&
          this.transport.connected()
        )
          this.schedule(Math.min(60000, 15000 * 2 ** Math.min(this.failures, 2)), controller);
        else this.controller = undefined;
      });
    }, ms);
    this.timer.unref();
  }
  async tick(
    signal = this.controller?.signal ?? new AbortController().signal,
  ): Promise<void> {
    if (this.polling || !this.transport.connected()) return;
    this.polling = true;
    try {
      if (!this.reportedModes && this.execution)
        this.pendingModes ??= this.execution.list();
      const modes = this.pendingModes?.slice(0, modesPerReport);
      const storagePool = await storagePoolActivation.status();
      const managedStorage = storagePool.state === "enabled" ? storagePool.bytes : undefined;
      if(this.execution?.storageFacts && this.nextStorageReport <= Date.now())
        this.storageBatch ??= this.execution.storageFacts();
      const storageFacts=this.storageBatch?.slice(0,modesPerReport);
      const response = z
        .object({ release: z.boolean(), job: openingJobSchema.nullable(), executionChange: executionChange.nullish(),
          hosting:z.array(z.object({projectId:z.uuid(),until:z.iso.datetime()})).max(100000).optional(),
          computeChanges: z.array(computeChange).max(8).optional(), storageChanges: z.array(storageChange).max(8).optional(),
          enableStoragePool: z.object({revision:z.uuid(),pool:z.uuid(),bytes:z.number().int().min(1024**2).max(2**50)}).optional(),
          retirements:z.array(z.object({projectId:z.uuid(),revision:z.uuid()})).max(8).optional() })
        .parse(await this.transport.request("control", {
          openingProtocol: "reserve-begin",
          acceptHosting:true,
          storagePool,
          ...(modes && { projectModes: modes }),
          ...(storageFacts?.length && { storageFacts }),
          ...(this.applyCompute && { acceptProjectCompute: true }),
          ...(managedStorage && { projectStoragePoolBytes: managedStorage }),
          ...(this.projects.retire && {acceptRetirements:true}),
        }, signal));
      signal.throwIfAborted();
      if(this.storageBatch){
        this.storageBatch=this.storageBatch.slice(modesPerReport);
        if(!this.storageBatch.length){this.storageBatch=undefined;this.nextStorageReport=Date.now()+5*60_000;}
      }
      if ((this.pendingModes?.length ?? 0) > modesPerReport) {
        this.pendingModes = this.pendingModes!.slice(modesPerReport);
      } else {
        this.pendingModes = undefined;
        this.reportedModes = true;
      }
      this.failures = 0;
      if (response.release) {
        await this.transport.release();
        return;
      }
      if(response.hosting)syncHosting(response.hosting);
      if (response.enableStoragePool) {
        const { revision, pool, bytes } = response.enableStoragePool;
        const actual = await storagePoolActivation.enable(pool, bytes);
        signal.throwIfAborted();
        await this.transport.request("complete", {storagePoolResult:{revision, ...actual}}, signal);
      }
      if (response.job) await this.provision(response.job, signal);
      if(response.retirements?.length&&this.projects.retire){
        const results:ComputeResult[]=[];
        for(const r of response.retirements){
          try{signal.throwIfAborted();await this.projects.retire(r.projectId,r.revision,signal);results.push({revision:r.revision});}
          catch(e){signal.throwIfAborted();results.push({revision:r.revision,error:(e instanceof Error?e.message:"退役失败").slice(0,300)});}
        }
        await this.transport.request("complete",{retirementResults:results},signal);
      }
      if (response.executionChange && this.execution) {
        const { projectId, mode, revision } = response.executionChange;
        let result: { executionRevision: string } & ({ outcome: "applied"; mode: ExecutionMode } | { outcome: "failed"; error: string });
        try {
          const applied = await this.execution.apply(projectId, mode, signal);
          signal.throwIfAborted();
          const pending = this.pendingModes?.findIndex(row => row.id === projectId) ?? -1;
          if (pending >= 0) this.pendingModes![pending] = { id: projectId, mode: applied };
          result = { executionRevision: revision, outcome: "applied", mode: applied };
        } catch (error) {
          if (signal.aborted) return;
          result = { executionRevision: revision, outcome: "failed", error: (error instanceof Error && error.message || "切换执行模式失败").slice(0, 300) };
        }
        await this.transport.request("complete", result, signal);
      }
      if (response.computeChanges?.length && this.applyCompute) {
        const results: ComputeResult[] = [];
        for (const change of response.computeChanges) {
          signal.throwIfAborted();
          try {
            await this.applyCompute(change, signal);
            results.push({ revision: change.revision });
          } catch (error) {
            signal.throwIfAborted();
            results.push({ revision: change.revision, error: (error instanceof Error && error.message || "应用项目资源上限失败").slice(0, 300) });
          }
        }
        signal.throwIfAborted();
        await this.transport.request("complete", { projectComputeResults: results }, signal);
      }
      if (managedStorage && response.storageChanges?.length) {
        const results: ComputeResult[] = [];
        for (const change of response.storageChanges) {
          signal.throwIfAborted();
          try {
            await resizeManagedProjectStorage(change.projectId, change.storageBytes);
            results.push({ revision: change.revision });
          } catch (error) {
            signal.throwIfAborted();
            results.push({ revision: change.revision, error: (error instanceof Error && error.message || "应用项目存储上限失败").slice(0, 300) });
          }
        }
        signal.throwIfAborted();
        await this.transport.request("complete", { projectStorageResults: results }, signal);
      }
    } catch (e) {
      if (!signal.aborted) {
        if (++this.failures === 1)
          console.warn(
            "账号系统管理连接暂不可用：",
            e instanceof Error ? e.message : "连接失败",
          );
        this.transport.unavailable?.();
      }
    } finally {
      this.polling = false;
    }
  }
  private async provision(job: z.infer<typeof openingJobSchema>, signal: AbortSignal): Promise<void> {
    const claim = { id: job.id, claimToken: job.claimToken };
    openingPermission.parse(await this.transport.request("complete", { phase: "begin", ...claim }, signal));
    signal.throwIfAborted();
    let error: string | undefined;
    try {
      await this.projects.provision(job);
    } catch (e) {
      error = (e instanceof Error ? e.message : "系统创建失败").slice(0, 1000);
    }
    await this.transport.request("complete", { ...claim, ...(error ? { error } : {}) }, signal);
  }
  stop(): void {
    this.controller?.abort();
    clearTimeout(this.timer);
    this.controller = undefined;
    this.pendingModes = undefined;
  }
  async close(): Promise<void> {
    this.stop();
    await this.task;
    this.task = undefined;
  }
}
