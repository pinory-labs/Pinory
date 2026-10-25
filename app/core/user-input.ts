import { randomUUID } from "node:crypto";
import type { PendingUserInput, UserInputSpec } from "../shared/user-input.ts";
import { beginUserWait, UserWaitError, userWaitDeadline, type UserWaitOptions } from "./user-wait.ts";

type Owner = Pick<PendingUserInput, "projectId" | "extensionId" | "extensionKind" | "sessionId"> & { projectDir: string };
type Entry = { request: PendingUserInput; resolve: (values: Record<string, string>) => void; reject: (error: Error) => void; cleanup: () => void };

/** Private form values go only to the awaiting caller. Lists contain no answers. */
export class UserInputRequests {
  private entries = new Map<string, Entry>();
  request(owner: Owner, spec: UserInputSpec, options: Pick<UserWaitOptions, "signal"> & {collaboration?:import("../shared/collaboration.ts").CollaborationSelection} = {}): Promise<Record<string, string>> {
    if (options.signal?.aborted) return Promise.reject(new UserWaitError("cancelled"));
    if (this.entries.size >= 128) throw new Error("Too many pending input requests");
    if (typeof spec.title !== "string" || !spec.title.trim() || spec.title.length > 160 || spec.message !== undefined && (typeof spec.message !== "string" || spec.message.length > 2000)) throw new Error("Invalid input request text");
    if (!Array.isArray(spec.fields) || !spec.fields.length || spec.fields.length > 16) throw new Error("Expected 1–16 input fields");
    const ids = new Set<string>();
    const fields = spec.fields.map(field => {
      if (!/^[a-zA-Z][\w-]{0,63}$/.test(field.id) || ["constructor", "prototype", "__proto__"].includes(field.id) || ids.has(field.id) || typeof field.label !== "string" || !field.label.trim() || field.label.length > 120 || field.type !== undefined && !["text", "password"].includes(field.type) || field.required !== undefined && typeof field.required !== "boolean") throw new Error("Invalid input field");
      ids.add(field.id);
      const maxLength = field.maxLength ?? 4096;
      if (!Number.isSafeInteger(maxLength) || maxLength < 1 || maxLength > 131072) throw new Error("Invalid input field limit");
      return { id: field.id, label: field.label, type: field.type ?? "text", required: field.required ?? true, maxLength };
    });
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const deadline = userWaitDeadline(spec.timeoutMs, () => this.cancel(id, "expired"));
      const endWait = beginUserWait(owner, () => this.cancel(id));
      const abort = () => this.cancel(id);
      const { projectDir: _projectDir, ...publicOwner } = owner;
      this.entries.set(id, { request: { ...publicOwner, id, title: spec.title, message: spec.message, fields, createdAt: new Date().toISOString(), expiresAt: deadline.expiresAt,collaboration:options.collaboration },
        resolve, reject, cleanup: () => { deadline.dispose(); endWait(); options.signal?.removeEventListener("abort", abort); } });
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
    });
  }
  list(projectId: string): PendingUserInput[] { return [...this.entries.values()].filter(entry => entry.request.projectId === projectId).map(entry => structuredClone(entry.request)); }
  submit(projectId: string, id: string, values: unknown): void {
    const entry = this.read(projectId, id);
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("Invalid form values");
    const result: Record<string, string> = Object.create(null);
    for (const field of entry.request.fields) {
      const value = (values as Record<string, unknown>)[field.id] ?? "";
      if (typeof value !== "string" || value.length > field.maxLength! || field.required && !value) throw new Error("请填写必填项并检查输入长度。");
      result[field.id] = value;
    }
    this.entries.delete(id); entry.cleanup(); entry.resolve(result);
  }
  deny(projectId: string, id: string): void { this.read(projectId, id); this.cancel(id); }
  cancelWhere(matches: (request: PendingUserInput) => boolean): void { for (const entry of this.entries.values()) if (matches(entry.request)) this.cancel(entry.request.id); }
  private read(projectId: string, id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry || entry.request.projectId !== projectId) throw new UserWaitError("cancelled");
    if (entry.request.expiresAt && Date.parse(entry.request.expiresAt) <= Date.now()) { this.cancel(id, "expired"); throw new UserWaitError("expired"); }
    return entry;
  }
  private cancel(id: string, code: "cancelled" | "expired" = "cancelled"): void { const entry = this.entries.get(id); if (!entry) return; this.entries.delete(id); entry.cleanup(); entry.reject(new UserWaitError(code)); }
}

export const userInputs = new UserInputRequests();
