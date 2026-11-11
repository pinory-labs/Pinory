import type { CollaborationTask } from "../../shared/collaboration";
import type { ProjectAgent } from "../../shared/agents";
type CollaborationAgent = Pick<ProjectAgent, "id" | "name"> & Partial<Pick<ProjectAgent, "description" | "model">>;

export type CollaborationTaskSummary = Omit<CollaborationTask, "branches" | "instruction" | "fingerprint"> & {
  branchCount: number; completedBranchCount: number;
};
export type CollaborationContext = {
  projectId: string; agentId?: string; agents?: CollaborationAgent[]; sessionId: string; view: "tasks" | null;
  agentRunning?: boolean;
};
export type CollaborationState = {
  tasks: CollaborationTaskSummary[]; detail: CollaborationTask | null;
  agents: Array<{ id: string; name: string; modelLabel: string }>;
  all: boolean;
  error: string; busy: boolean; confirmDelete: boolean; hasMore: boolean;
  cleanupDays: string; confirmCleanup: boolean; cleanupNotice: string;
};
const initialState = (): CollaborationState => ({ tasks: [], detail: null, agents: [], all: false,
  error: "", busy: false, confirmDelete: false, hasMore: false, cleanupDays: "30", confirmCleanup: false, cleanupNotice: "" });
export const collaborationFinished = (task: CollaborationTaskSummary) => ["completed", "failed", "cancelled"].includes(task.status);
export const collaborationStatus = (status: string) => ({ preparing: "等待分工", queued: "排队中", running: "处理中", completed: "已完成",
  failed: "未完成", cancelled: "已停止", needs_attention: "需要处理" } as Record<string, string>)[status] ?? status;
export const collaborationProgress = (task: CollaborationTaskSummary) => task.branchCount
  ? `已完成 ${task.completedBranchCount} / ${task.branchCount} 个分工` : `${task.members.length} 个 Agent`;

/** Owns request generations and polling. Rendering never starts a request. */
export class CollaborationController {
  private state = initialState();
  private listeners = new Set<() => void>();
  private context?: CollaborationContext;
  private active = false;
  private visible = true;
  private generation = 0;
  private detailGeneration = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private requests = new Set<AbortController>();
  private refreshing?: Promise<void>;
  private pageSize = 64;
  private loadingProjects?: Promise<void>;
  private request: typeof fetch;
  private onDeleted: (sessions: string[]) => void;
  constructor(onDeleted: (sessions: string[]) => void, request: typeof fetch = (input, init) => fetch(input, init)) {
    this.onDeleted = onDeleted; this.request = request;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<CollaborationState>) {
    this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener();
  }
  private valid(generation: number) { return this.active && generation === this.generation; }
  private invalidate() {
    ++this.generation; ++this.detailGeneration; clearTimeout(this.timer);
    for (const controller of this.requests) controller.abort();
    this.requests.clear(); this.refreshing = this.loadingProjects = undefined;
  }
  start = () => { this.active = true; };
  stop = () => { this.active = false; this.invalidate(); this.context = undefined; };
  setContext = (context: CollaborationContext) => {
    const previous = this.context;
    this.context = context;
    if (context.projectId !== previous?.projectId || context.agentId !== previous?.agentId) {
      this.pageSize = 64;
      this.invalidate(); this.update(initialState());
    }
    if (context.view !== previous?.view) {
      this.update({ error: "", confirmCleanup: false, cleanupNotice: "" });
      if (!context.view) this.back();
    }
    if (context.projectId !== previous?.projectId || context.agentId !== previous?.agentId || context.view && context.view !== previous?.view) void this.loadProjects();
    if (context.projectId !== previous?.projectId || context.agentId !== previous?.agentId || context.sessionId !== previous?.sessionId
      || context.view !== previous?.view || context.agentRunning !== previous?.agentRunning) void this.refresh();
  };
  setVisible = (visible: boolean) => {
    this.visible = visible;
    if (visible) { if (!this.state.agents.length) void this.loadProjects(); void this.refresh(); }
    else { this.invalidate(); this.update({ busy: false }); }
  };
  setAll = (all: boolean) => { if (this.state.all === all || this.state.busy) return; this.invalidate(); this.update({ all, busy: false, confirmCleanup: false, cleanupNotice: "" }); void this.refresh(); };
  loadMore = () => { if (!this.state.hasMore || this.refreshing) return; this.pageSize = Math.min(256, this.pageSize + 64); void this.refresh(); };
  setConfirmDelete = (confirmDelete: boolean) => { this.update({ confirmDelete }); };
  setConfirmCleanup = (confirmCleanup: boolean) => { this.update({ confirmCleanup, cleanupNotice: "" }); };
  setCleanupDays = (cleanupDays: string) => { this.update({ cleanupDays }); };
  back = () => { ++this.detailGeneration; this.update({ detail: null, confirmDelete: false }); };
  private async json(url: string, init?: RequestInit): Promise<any> {
    const controller = new AbortController(); this.requests.add(controller);
    try {
      const response = await this.request(url, { ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]) });
      const body = await response.json();
      if (!response.ok || body.error) throw new Error(body.error ?? "读取合作记录失败");
      return body;
    } finally { this.requests.delete(controller); }
  }
  private loadProjects(): Promise<void> {
    const context = this.context;
    if (!this.active || !context?.projectId) return Promise.resolve();
    if (this.loadingProjects) return this.loadingProjects;
    const generation = this.generation;
    const pending = (async () => {
      try {
        const body = context.agents ? { agents: context.agents } : await this.json(`/api/agents?projectId=${encodeURIComponent(context.projectId)}`);
        if (this.valid(generation)) this.update({ agents: (body.agents as CollaborationAgent[]).map(agent => ({
          id: agent.id, name: agent.name,
          modelLabel: agent.model?.mode === "select" ? `${agent.model.provider} / ${agent.model.modelId}` : "使用项目默认模型"
        })) });
      } catch (error) { this.report(error, generation); }
    })().finally(() => { if (this.loadingProjects === pending) this.loadingProjects = undefined; });
    return this.loadingProjects = pending;
  }
  refresh = (): Promise<void> => {
    clearTimeout(this.timer);
    const context = this.context;
    if (!this.active || !this.visible || !context?.projectId) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const pending = (async () => {
      try {
        const body = await this.json(`/api/workspace/tasks?projectId=${encodeURIComponent(context.projectId)}&limit=${this.pageSize}${!this.state.all && context.agentId ? `&agentId=${encodeURIComponent(context.agentId)}` : ""}`);
        if (!this.valid(generation)) return;
        this.update({ tasks: body.tasks, hasMore: body.tasks.length >= this.pageSize && this.pageSize < 256 });
        const detail = this.state.detail, detailGeneration = this.detailGeneration;
        if (detail) {
          const body = await this.json(`/api/workspace/tasks?projectId=${encodeURIComponent(detail.sourceProjectId)}&id=${encodeURIComponent(detail.id)}`);
          if (this.valid(generation) && detailGeneration === this.detailGeneration) this.update({ detail: body.task });
        }
      } catch (error) { this.report(error, generation); }
      finally {
        if (this.valid(generation) && this.visible && (this.context?.view || this.context?.agentRunning
          || this.state.tasks.some(task => ["preparing", "queued", "running"].includes(task.status)))) this.timer = setTimeout(this.refresh, 5000);
      }
    })().finally(() => { if (this.refreshing === pending) this.refreshing = undefined; });
    return this.refreshing = pending;
  };
  openTask = async (task: CollaborationTaskSummary): Promise<void> => {
    const generation = this.generation, detailGeneration = ++this.detailGeneration;
    this.update({ error: "", confirmDelete: false });
    try {
      const body = await this.json(`/api/workspace/tasks?projectId=${encodeURIComponent(task.sourceProjectId)}&id=${encodeURIComponent(task.id)}`);
      if (this.valid(generation) && detailGeneration === this.detailGeneration) { this.update({ detail: body.task }); await this.refresh(); }
    } catch (error) { if (detailGeneration === this.detailGeneration) this.report(error, generation); }
  };
  cancel = (branchId?: string) => this.mutate("cancel", branchId);
  remove = () => this.mutate("delete");
  cleanup = async () => {
    const context = this.context, days = Number(this.state.cleanupDays);
    if (!context || !this.active || this.state.busy || !this.state.confirmCleanup) return;
    if (!Number.isSafeInteger(days) || days < 1 || days > 36500) { this.update({ error: "请输入 1–36500 的整数天数" }); return; }
    const generation = this.generation;
    this.update({ busy: true, error: "", cleanupNotice: "" });
    try {
      const body = await this.json("/api/workspace/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: context.projectId, action: "cleanup", days, ...(!this.state.all && context.agentId ? { agentId: context.agentId } : {}) }) });
      if (!this.valid(generation)) return;
      this.onDeleted(body.sessionIds);
      this.update({ confirmCleanup: false, cleanupNotice: `已清理 ${body.deleted} 项已结束记录`,
        error: body.failed.length ? `${body.failed.length} 项未能清理，记录已保留，可稍后重试。` : "" });
      await this.refresh();
    } catch (error) { this.report(error, generation); }
    finally { if (this.valid(generation)) this.update({ busy: false }); }
  };
  private async mutate(action: "cancel" | "delete", branchId?: string) {
    const detail = this.state.detail;
    if (!detail || this.state.busy || !this.active) return;
    const generation = this.generation, detailGeneration = ++this.detailGeneration;
    this.update({ busy: true });
    try {
      const body = await this.json("/api/workspace/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: detail.sourceProjectId, action, id: detail.id, ...(branchId ? { branchId } : {}) }) });
      if (!this.valid(generation)) return;
      if (detailGeneration === this.detailGeneration) {
        if (action === "delete") {
          this.back(); this.onDeleted([...new Set(detail.branches.map(branch => branch.sessionId))]);
        } else this.update({ detail: body.task });
      }
      await this.refresh();
    } catch (error) { if (detailGeneration === this.detailGeneration) this.report(error, generation); }
    finally { if (this.valid(generation)) this.update({ busy: false }); }
  }
  private report(error: unknown, generation: number) {
    if (this.valid(generation) && !(error instanceof DOMException && error.name === "AbortError"))
      this.update({ error: error instanceof Error ? error.message : String(error) });
  }
}
