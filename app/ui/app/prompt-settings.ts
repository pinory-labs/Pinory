import { computed, reactive } from "vue";
import { type PromptKind, type PromptSettingsFile, type PromptSettingsChange, type WritablePromptScope } from "../../shared/prompt-settings.ts";

export interface PromptSettingsDraft extends PromptSettingsFile { savedContent: string }
export function promptDraftChanged(file: PromptSettingsDraft): boolean {
  return file.scope !== "builtin" && (file.content !== file.savedContent || file.exists && !file.content.trim());
}

export function usePromptSettings(request: typeof fetch = fetch) {
  const state = reactive({ files: [] as PromptSettingsDraft[], projectId: "", scope: "project" as WritablePromptScope,
    expanded: null as PromptKind | "preview" | null, previewKind: "agents" as PromptKind, previewSource: "merged" as "merged" | "builtin",
    loading: false, error: "", feedback: "" });
  const dirty = computed(() => state.files.some(promptDraftChanged));
  let sequence = 0;
  let controller: AbortController | undefined;

  function reset() {
    ++sequence; controller?.abort();
    state.files = []; state.projectId = ""; state.scope = "project"; state.loading = false; state.error = ""; state.feedback = "";
    state.expanded = null; state.previewKind = "agents"; state.previewSource = "merged";
  }
  async function load(projectId: string) {
    reset();
    if (!projectId) return;
    const revision = sequence;
    controller = new AbortController();
    state.projectId = projectId; state.loading = true;
    try {
      const response = await request(`/api/prompt-settings?${new URLSearchParams({ projectId })}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]) });
      const data = await response.json() as { files: PromptSettingsFile[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "无法读取规则文件。");
      if (revision !== sequence) return;
      state.files = data.files.map(file => ({ ...file, savedContent: file.content }));
    } catch (error) {
      if (revision === sequence) state.error = error instanceof Error ? error.message : String(error);
    } finally { if (revision === sequence) state.loading = false; }
  }
  async function save(projectId: string): Promise<boolean> {
    if (!dirty.value) return false;
    if (projectId !== state.projectId || state.loading) throw new Error("规则仍在读取，请稍后保存。");
    const revision = sequence;
    const changes: PromptSettingsChange[] = state.files.filter(promptDraftChanged).map(file => ({
      kind: file.kind, scope: file.scope as PromptSettingsChange["scope"], content: file.content, revision: file.revision
    }));
    state.feedback = "";
    const response = await request("/api/prompt-settings", { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, changes }), signal: AbortSignal.timeout(20_000) });
    const data = await response.json() as { files: PromptSettingsFile[]; error?: string };
    if (!response.ok) throw new Error(data.error ?? "规则保存失败。");
    if (revision === sequence) {
      state.files = data.files.map(file => ({ ...file, savedContent: file.content }));
      state.feedback = "已保存，下一轮回答生效。";
    }
    return true;
  }
  return { state, dirty, load, save, reset };
}
