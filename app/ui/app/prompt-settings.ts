import { type PromptKind, type PromptSettingsFile, type PromptSettingsChange, type WritablePromptScope } from "../../shared/prompt-settings.ts";
import { currentInterfaceText, type InterfaceMessage } from "./interface-messages.ts";

export interface PromptSettingsDraft extends PromptSettingsFile { savedContent: string; editing: boolean }
export function promptDraftChanged(file: PromptSettingsDraft): boolean {
  return file.scope !== "builtin" && (file.content !== file.savedContent || file.exists && !file.content.trim());
}

/** Read an upper layer for the separate preview; never copy it into the draft. */
export function inheritedPromptFile(files: readonly PromptSettingsFile[], file: PromptSettingsFile): PromptSettingsFile | undefined {
  const scopes = file.scope === "project" ? ["global", "builtin"] : file.scope === "global" ? ["builtin"] : [];
  return scopes.map(scope => files.find(item => item.scope === scope && item.kind === file.kind)).find(item => item?.content.trim());
}
export function promptEditorContent(_files: readonly PromptSettingsDraft[], file: PromptSettingsDraft): string {
  return file.content;
}
export function editPromptDraft(_files: readonly PromptSettingsDraft[], file: PromptSettingsDraft, content: string): void {
  file.editing = content !== file.savedContent;
  file.content = content;
}

export type PromptSettingsState = {
  files: readonly PromptSettingsDraft[];
  projectId: string;
  scope: WritablePromptScope;
  expanded: PromptKind | null;
  loading: boolean;
  error: string;
  feedback: InterfaceMessage | "";
};

function emptyState(): PromptSettingsState {
  return { files: [], projectId: "", scope: "project", expanded: null, loading: false, error: "", feedback: "" };
}

/** Owns drafts and requests independently of the host UI framework. */
export class PromptSettingsController {
  private current = emptyState();
  private listeners = new Set<() => void>();
  private sequence = 0;
  private loadingController?: AbortController;
  private savingController?: AbortController;
  private saving?: Promise<boolean>;
  private globalEditable = true;

  private request: typeof fetch;
  constructor(request: typeof fetch = (input, init) => fetch(input, init)) { this.request = request; }
  get state(): PromptSettingsState { return this.current; }
  get dirty(): boolean { return this.current.files.some(promptDraftChanged); }
  getSnapshot = (): PromptSettingsState => this.current;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(patch: Partial<PromptSettingsState>): void {
    this.current = { ...this.current, ...patch };
    for (const listener of this.listeners) listener();
  }
  setGlobalEditable = (allowed: boolean): void => {
    if (allowed === this.globalEditable) return;
    this.globalEditable = allowed;
    if (allowed) return;
    const discarded = this.current.files.some(file => file.scope === "global" && promptDraftChanged(file));
    this.update({
      files: this.current.files.map(file => file.scope === "global" ? { ...file, content: file.savedContent, editing: false } : file),
      feedback: discarded ? "rulesEditDiscarded" : this.current.feedback
    });
  };
  setScope = (scope: WritablePromptScope): void => {
    this.update({ scope });
  };
  toggle = (kind: PromptKind): void => { this.update({ expanded: this.current.expanded === kind ? null : kind }); };
  edit = (scope: WritablePromptScope, kind: PromptKind, content: string): void => {
    if (scope === "global" && !this.globalEditable) return;
    const files = this.current.files.map(file => ({ ...file }));
    const file = files.find(file => file.scope === scope && file.kind === kind);
    if (!file) return;
    editPromptDraft(files, file, content);
    this.update({ files });
  };
  reset = (): void => {
    ++this.sequence;
    this.loadingController?.abort();
    this.savingController?.abort();
    this.loadingController = this.savingController = undefined;
    this.saving = undefined;
    this.update(emptyState());
  };
  load = async (projectId: string): Promise<void> => {
    this.reset();
    if (!projectId) return;
    const revision = this.sequence;
    const controller = this.loadingController = new AbortController();
    this.update({ projectId, loading: true });
    try {
      const response = await this.request('/api/prompt-settings?' + new URLSearchParams({ projectId }), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
      });
      const data = await response.json() as { files: PromptSettingsFile[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? currentInterfaceText()("rulesReadFailed"));
      if (revision !== this.sequence) return;
      this.update({ files: data.files.map(file => ({ ...file, savedContent: file.content, editing: false })) });
    } catch (error) {
      if (revision === this.sequence) this.update({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (revision === this.sequence) { this.loadingController = undefined; this.update({ loading: false }); }
    }
  };
  save = (projectId: string): Promise<boolean> => {
    if (projectId !== this.current.projectId || this.current.loading)
      return Promise.reject(new Error(currentInterfaceText()("rulesWaitForLoad")));
    if (this.saving) return this.saving;
    if (!this.dirty) {
      this.update({ files: this.current.files.map(file => ({ ...file, editing: false })) });
      return Promise.resolve(false);
    }
    const controller = this.savingController = new AbortController();
    const revision = this.sequence;
    const submittedFiles = this.current.files;
    const changes: PromptSettingsChange[] = submittedFiles.filter(promptDraftChanged).map(file => ({
      kind: file.kind, scope: file.scope as WritablePromptScope, content: file.content, revision: file.revision
    }));
    this.update({ feedback: "" });
    const pending = (async () => {
      const response = await this.request('/api/prompt-settings', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, changes }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
      });
      const data = await response.json() as { files: PromptSettingsFile[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? currentInterfaceText()("rulesWriteFailed"));
      if (revision === this.sequence) {
        this.update({ files: data.files.map(file => {
          const submitted = submittedFiles.find(item => item.scope === file.scope && item.kind === file.kind);
          const latest = this.current.files.find(item => item.scope === file.scope && item.kind === file.kind);
          const editedDuringSave = latest && submitted && (latest.content !== submitted.content || latest.editing !== submitted.editing);
          return { ...file, content: editedDuringSave ? latest.content : file.content,
            savedContent: file.content, editing: editedDuringSave ? latest.editing : false };
        }), feedback: "rulesSaved" });
      }
      return true;
    })().finally(() => {
      if (this.saving === pending) { this.saving = undefined; this.savingController = undefined; }
    });
    this.saving = pending;
    return pending;
  };
}
