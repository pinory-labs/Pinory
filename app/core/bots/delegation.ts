import { controlPlane } from "../control-plane/index.ts";
import { workspaceShellPolicy } from "../workspace-policy.ts";
import { BotAccountPlatform } from "./account-platform.ts";
import { BotInvocationTransport } from "./invocation.ts";
import type { TaskFile } from "./task-files.ts";
import { localBots } from "./service.ts";
import type { BotRunProgress } from "../../shared/bots.ts";

type Destination = { id: string; kind: "own" | "external"; name: string; description: string; free: boolean };

/** The calling Agent gets one result interface for both destinations. */
export class BotDelegation {
  private readonly account = new BotAccountPlatform();
  private readonly transport = new BotInvocationTransport();
  private readonly projectPath: string;

  constructor(projectPath: string) { this.projectPath = projectPath; }
  private project() { return controlPlane().projects.findByPath(this.projectPath)?.id; }

  async directory(): Promise<Destination[]> {
    const policy = workspaceShellPolicy(), project = this.project();
    const directory = project && policy.privateBots ? localBots.directory(project) : undefined;
    const own = directory && (!policy.hostedBots || !directory.sourceProjectIssue)
      ? directory.bots.filter(bot => bot.shortcut && (!directory.sourceProjectIssue || !bot.hosted)) : [];
    const external = policy.externalBots ? await this.account.directory().catch(() => []) : [];
    return [
      ...own.map(bot => ({ ...bot, kind: "own" as const, free: true })),
      ...external.filter(item => item.shortcut && item.service_state === "live" && (item.source === "purchase" || item.accepted_at)).map(item => ({
        id: item.id, kind: "external" as const, name: item.name, description: item.summary, free: item.source === "invitation",
      })),
    ];
  }

  async dispatch(bot: Destination, requestId: string, text: string, files: TaskFile[], maximum: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (bot.kind === "own") return { run: await localBots.submit(this.ownProject(), bot.id, requestId, { text, attachments: files }) };
    return this.transport.run(bot.id, { operation: "run", requestId, text, maximum, freeOnly: bot.free }, files, signal);
  }
  status(kind: Destination["kind"], botId: string, runId: string, after?: BotRunProgress, signal?: AbortSignal) {
    return kind === "own" ? localBots.runStatus(this.ownProject(), botId, runId, after, signal)
      : this.transport.status(botId, runId, after, signal);
  }
  async cancel(kind: Destination["kind"], botId: string, runId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (kind === "own") localBots.cancel(this.ownProject(), botId, runId);
    else await this.transport.run(botId, { operation: "cancel", runId }, [], signal);
  }
  private ownProject() {
    const project = this.project();
    if (!project) throw new Error("Bot 的项目不可用");
    return project;
  }
}
