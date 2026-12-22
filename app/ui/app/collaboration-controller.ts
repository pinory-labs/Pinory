import { currentInterfaceText, type InterfaceMessage } from "./interface-messages.ts";
import type { CollaborationTask } from "../../shared/collaboration";
import type { CollaborationActivity } from "./tool-activity";

export type CollaborationTaskSummary = Omit<CollaborationTask, "branches" | "instruction" | "fingerprint"> & {
  branchCount: number; completedBranchCount: number;
};
export type CollaborationContext = { projectId: string; agentId: string; sessionId: string; hasActivities: boolean; agentRunning: boolean };
export type CollaborationDetail = { task: CollaborationTask | null; loading: boolean; error: string; revision: number };
export type CollaborationState = { tasks: CollaborationTaskSummary[]; details: Record<string, CollaborationDetail>; busy: boolean; error: string };
const initialState = (): CollaborationState => ({ tasks: [], details: {}, busy: false, error: "" });
export const collaborationFinished = (task: { status: string }) => ["completed", "failed", "cancelled", "needs_attention"].includes(task.status);
const statusKeys: Record<string, InterfaceMessage> = {
  preparing: "collabPreparing", queued: "queued", running: "activityRunning", completed: "activityCompleted",
  failed: "collabIncomplete", cancelled: "collabStopped", needs_attention: "collabAttention"
};
export const collaborationStatus = (status: string) => Object.hasOwn(statusKeys, status) ? currentInterfaceText()(statusKeys[status]) : status;

/** One owner for the current conversation. No project-wide list, per-row poller or model call. */
export class CollaborationController {
  private state = initialState();
  private listeners = new Set<() => void>();
  private context?: CollaborationContext;
  private active = false;
  private visible = true;
  private generation = 0;
  private opened = new Map<string, { activity: CollaborationActivity; controller: AbortController }>();
  private timer?: ReturnType<typeof setTimeout>;
  private requests = new Set<AbortController>();
  private refreshing?: Promise<void>;
  private readonly request: typeof fetch;
  constructor(request: typeof fetch = (input, init) => fetch(input, init)) { this.request = request; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<CollaborationState>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  private valid(generation: number) { return this.active && this.visible && generation === this.generation; }
  private invalidate() {
    ++this.generation; clearTimeout(this.timer);
    for (const controller of this.requests) controller.abort();
    this.requests.clear(); this.refreshing = undefined;
  }
  start = () => { this.active = true; };
  stop = () => { this.active = false; this.invalidate(); this.opened.clear(); this.context = undefined; };
  setContext = (context: CollaborationContext) => {
    const previous = this.context; this.context = context;
    if (context.projectId !== previous?.projectId || context.agentId !== previous?.agentId || context.sessionId !== previous?.sessionId) {
      this.invalidate(); this.opened.clear(); this.update(initialState());
    }
    if (context.projectId !== previous?.projectId || context.agentId !== previous?.agentId || context.sessionId !== previous?.sessionId
      || context.hasActivities !== previous?.hasActivities || context.agentRunning !== previous?.agentRunning) void this.refresh();
  };
  setVisible = (visible: boolean) => {
    this.visible = visible;
    if (visible) void this.refresh();
    else { this.invalidate(); this.update({ busy: false, details: Object.fromEntries(Object.entries(this.state.details).map(([id, detail]) => [id, { ...detail, loading: false }])) }); }
  };
  private async json(url: string, init?: RequestInit): Promise<any> {
    const controller = new AbortController(); this.requests.add(controller);
    try {
      const response = await this.request(url, { ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000), ...(init?.signal ? [init.signal] : [])]) });
      const body = await response.json();
      if (!response.ok || body.error) throw new Error(body.error ?? currentInterfaceText()("collabReadFailed"));
      return body;
    } finally { this.requests.delete(controller); }
  }
  refresh = (): Promise<void> => {
    clearTimeout(this.timer);
    const context = this.context;
    if (!this.active || !this.visible || !context?.projectId || !context.sessionId || !context.hasActivities) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const pending = (async () => {
      try {
        const query = new URLSearchParams({ projectId: context.projectId, agentId: context.agentId, sessionId: context.sessionId, limit: "256" });
        const body = await this.json(`/api/workspace/tasks?${query}`);
        if (!this.valid(generation)) return;
        this.update({ tasks: body.tasks, error: "" });
        await Promise.all([...this.opened].map(([callId, entry]) => {
          const detail = this.state.details[callId];
          return detail?.task && !collaborationFinished(detail.task) || !detail?.task && !detail?.loading
            ? this.readActivity(entry, generation) : Promise.resolve();
        }));
      } catch (error) { this.report(error, generation); }
      finally {
        if (this.valid(generation) && (this.context?.agentRunning || this.state.tasks.some(task => !collaborationFinished(task)))) this.timer = setTimeout(this.refresh, 5000);
      }
    })().finally(() => { if (this.refreshing === pending) this.refreshing = undefined; });
    return this.refreshing = pending;
  };
  closeDetail = (callId: string) => {
    this.opened.get(callId)?.controller.abort(); this.opened.delete(callId);
    const { [callId]: _, ...details } = this.state.details;
    this.update({ details });
  };
  openActivity = async (activity: CollaborationActivity): Promise<void> => {
    const context = this.context;
    if (!context || !this.active || !this.visible) return;
    this.update({ error: "" });
    this.opened.get(activity.callId)?.controller.abort();
    const entry = { activity, controller: new AbortController() };
    this.opened.set(activity.callId, entry);
    this.setDetail(activity.callId, { task: null, loading: true, error: "", revision: 0 });
    if (!activity.taskId && !this.state.tasks.some(task => task.messageId === activity.callId)) await this.refresh();
    if (this.opened.get(activity.callId) !== entry || !this.valid(this.generation)) return;
    await this.readActivity(entry, this.generation);
  };
  private setDetail(callId: string, detail: CollaborationDetail) {
    this.update({ details: { ...this.state.details, [callId]: detail } });
  }
  private async readActivity(entry: { activity: CollaborationActivity; controller: AbortController }, generation: number): Promise<void> {
    const { activity } = entry, context = this.context!;
    const valid = () => this.valid(generation) && this.opened.get(activity.callId) === entry && !entry.controller.signal.aborted;
    try {
      let taskId = activity.taskId;
      if (!taskId) {
        taskId = this.state.tasks.find(task => task.messageId === activity.callId)?.id;
        if (!valid()) return;
      }
      if (!taskId) throw new Error(currentInterfaceText()("collabMissing"));
      const body = await this.json(`/api/workspace/tasks?projectId=${encodeURIComponent(context.projectId)}&id=${encodeURIComponent(taskId)}`, { signal: entry.controller.signal });
      if (!valid()) return;
      if (body.task.sourceSessionId !== context.sessionId || body.task.sourceAgentId !== context.agentId) throw new Error(currentInterfaceText()("collabWrongSession"));
      this.setDetail(activity.callId, { task: body.task, loading: false, error: "", revision: (this.state.details[activity.callId]?.revision ?? 0) + 1 });
    } catch (error) {
      if (valid()) this.setDetail(activity.callId, { ...this.state.details[activity.callId], loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  cancel = async (callId: string, branchId: string) => {
    const detail = this.state.details[callId]?.task, entry = this.opened.get(callId);
    if (!detail || !this.active || this.state.busy) return;
    const generation = this.generation;
    this.update({ busy: true, error: "" });
    try {
      const body = await this.json("/api/workspace/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: detail.sourceProjectId, action: "cancel", id: detail.id, branchId }) });
      if (this.valid(generation) && this.opened.get(callId) === entry && this.state.details[callId]) this.setDetail(callId, { ...this.state.details[callId], task: body.task, revision: this.state.details[callId].revision + 1 });
      if (this.valid(generation)) await this.refresh();
    } catch (error) { if (this.opened.get(callId) === entry) this.report(error, generation); }
    finally { if (this.valid(generation)) this.update({ busy: false }); }
  };
  private report(error: unknown, generation: number) {
    if (this.valid(generation) && !(error instanceof DOMException && error.name === "AbortError")) this.update({ error: error instanceof Error ? error.message : String(error) });
  }
}
