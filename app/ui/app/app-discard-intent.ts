import { appUiDiscardIntentMs, type AppUiCloseEvent } from "../../shared/app-ui-navigation.ts";
import type { AppDiscardDraft } from "./app-workspace-controller.ts";

type TurnLocation = { projectId: string; agentId: string; sessionId: string };

/** Authority is kept in this window. The chat request carries only an opaque correlation ID. */
export class AppDiscardIntent {
  private typed?: string;
  private grant?: TurnLocation & { id: string; key: string; draft: AppDiscardDraft; expiresAt: number };

  input(previous: string, value: string, trusted: boolean) {
    this.typed = trusted && (!previous || previous === this.typed) ? value : undefined;
  }
  clearInput() { this.typed = undefined; }
  readCommand(value: string, trusted: boolean): string | undefined {
    const proven = trusted && this.typed?.trim() === value;
    this.clearInput();
    if (!proven) return;
    return /^\/discard-and-close[ \t]+([\w.-]+:[\w.-]+)$/.exec(value.trim())?.[1];
  }
  issue(location: TurnLocation, id: string, key: string, draft: AppDiscardDraft) {
    this.grant = { ...location, id, key, draft, expiresAt: Date.now() + appUiDiscardIntentMs };
  }
  revoke(id?: string) {
    if (id === undefined || this.grant?.id === id) this.grant = undefined;
  }
  consume(request: AppUiCloseEvent, key: string): AppDiscardDraft | undefined {
    const grant = this.grant;
    if (!grant) return;
    if (grant.expiresAt <= Date.now()) { this.revoke(); return; }
    if (request.mode !== "discard" || request.discardIntentId !== grant.id ||
      request.target.projectId !== grant.projectId || request.agentId !== grant.agentId || request.sessionId !== grant.sessionId || key !== grant.key) return;
    this.revoke();
    return grant.draft;
  }
}
