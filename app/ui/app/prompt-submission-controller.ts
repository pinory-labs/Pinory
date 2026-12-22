import type { ComposerDraftSnapshot } from "./composer-draft.ts";
import type { PromptModelSelection } from "./model-selection.ts";
import type { PreparedCapability } from "./types.ts";
import type { PreparedPromptMessage, SendThinkingLevelId } from "./workspace-types.ts";

export type SubmissionView = { projectId: string; agentId: string; sessionId: string; revision: number };
export type PromptSubmissionRequest = {
  view: SubmissionView; draft: ComposerDraftSnapshot; rawMessage: string; model: PromptModelSelection;
  thinking: SendThinkingLevelId; cwd: string; blank: boolean; clientSessionId: string;
  targetId: string | null; contextTargetId: string | null; compressOldToolResults: boolean;
};
type CreatedSession = { sessionId: string; sessionPath?: string };
type PreparationStage = "message" | "capabilities" | "context";
export type PromptSubmissionPorts = {
  prepare: {
    message(text: string, model: PromptModelSelection): Promise<PreparedPromptMessage>;
    capabilities(draft: ComposerDraftSnapshot): Promise<PreparedCapability[]>;
    context(sessionId: string, targetId: string): Promise<void>;
  };
  transport: {
    create(request: PromptSubmissionRequest): Promise<CreatedSession>;
    send(request: PromptSubmissionRequest, sessionId: string, message: PreparedPromptMessage, capabilities: PreparedCapability[]): Promise<void>;
  };
  display: {
    preparing(): void;
    preparationFailed(stage: PreparationStage, error: unknown): void;
    optimistic(request: PromptSubmissionRequest, message: PreparedPromptMessage): string;
    created(request: PromptSubmissionRequest, session: CreatedSession, message: PreparedPromptMessage, current: boolean): void;
    connect(sessionId: string): void;
    sent(message: PreparedPromptMessage): void;
    failed(request: PromptSubmissionRequest, sessionId: string, optimisticId: string, error: unknown, current: boolean): void;
  };
};
export type PromptSubmission = {
  current(): boolean;
  setSession(sessionId: string): void;
  dispatched(): void;
};
type Work = { view: SubmissionView; promise: Promise<boolean>; finish(value: boolean): void; dispatched: boolean };

/** Owns in-flight submission identities, duplicate suppression and stop/reconcile waits. */
export class PromptSubmissionController {
  private work = new Map<number, Work>();
  private disposed = false;
  private readonly currentView: () => SubmissionView;
  constructor(currentView: () => SubmissionView) { this.currentView = currentView; }
  pending(revision: number): Promise<boolean> | undefined { return this.work.get(revision)?.promise; }
  async submit(request: PromptSubmissionRequest, ports: PromptSubmissionPorts): Promise<void> {
    await this.run(request.view, async submission => {
      ports.display.preparing();
      let message: PreparedPromptMessage, capabilities: PreparedCapability[];
      let stage: PreparationStage = "message";
      try {
        message = request.rawMessage ? await ports.prepare.message(request.rawMessage, request.model)
          : { message: "", readProjectImages: false, recentMediaCount: 0 };
        if (!submission.current()) return;
        stage = "capabilities"; capabilities = await ports.prepare.capabilities(request.draft);
        if (!submission.current()) return;
        if (request.contextTargetId && request.view.sessionId && !request.blank) {
          stage = "context";
          await ports.prepare.context(request.view.sessionId, request.contextTargetId);
          if (!submission.current()) return;
        }
      } catch (error) {
        if (submission.current()) ports.display.preparationFailed(stage, error);
        return;
      }
      const optimisticId = ports.display.optimistic(request, message);
      let sessionId = request.view.sessionId;
      try {
        if (request.blank) {
          const created = await ports.transport.create(request);
          sessionId = created.sessionId;
          const current = submission.current();
          ports.display.created(request, created, message, current);
          if (current) submission.setSession(sessionId);
        }
        if (!sessionId) throw new Error("No active session");
        if (submission.current()) ports.display.connect(sessionId);
        await ports.transport.send(request, sessionId, message, capabilities);
        submission.dispatched();
        if (submission.current()) ports.display.sent(message);
      } catch (error) {
        ports.display.failed(request, sessionId, optimisticId, error, submission.current());
      }
    });
  }
  async run(view: SubmissionView, execute: (submission: PromptSubmission) => Promise<void>): Promise<void> {
    if (this.disposed || this.work.has(view.revision)) return;
    let finish!: (value: boolean) => void;
    const work: Work = { view: { ...view }, promise: new Promise(resolve => { finish = resolve; }), finish: value => finish(value), dispatched: false };
    this.work.set(view.revision, work);
    const current = () => {
      const now = this.currentView();
      return !this.disposed && now.revision === work.view.revision && now.projectId === work.view.projectId
        && now.agentId === work.view.agentId && now.sessionId === work.view.sessionId;
    };
    try {
      await execute({ current, setSession: sessionId => { work.view.sessionId = sessionId; }, dispatched: () => { work.dispatched = true; } });
    } finally {
      work.finish(work.dispatched);
      if (this.work.get(view.revision) === work) this.work.delete(view.revision);
    }
  }
  dispose(): void {
    this.disposed = true;
    for (const work of this.work.values()) work.finish(false);
    this.work.clear();
  }
}
