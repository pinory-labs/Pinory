import { currentInterfaceText } from "./interface-messages.ts";
import type { ActivityItem } from "../../../resources/extension-runtime/platform-contract";

export type WorkspaceActivityItem = ActivityItem & { remindersEnabled: boolean };

/** Badge and visible work history share an in-flight read. The coordinator is
 * scoped to the signed-in workspace and discarded when that workspace closes. */
export class WorkspaceActivity {
  private pending?: Promise<WorkspaceActivityItem[]>;
  private readonly lifetime = new AbortController();

  read(): Promise<WorkspaceActivityItem[]> {
    this.lifetime.signal.throwIfAborted();
    return this.pending ??= this.load().finally(() => { this.pending = undefined; });
  }

  private async load() {
    const response = await fetch("/api/apps/activity", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "list" }), signal: this.lifetime.signal,
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? currentInterfaceText()("activityLoadFailed"));
    return value.items as WorkspaceActivityItem[];
  }

  dispose() { this.lifetime.abort(); }
}
