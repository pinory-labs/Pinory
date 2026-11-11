import { useEffect, useId, useSyncExternalStore } from "react";
import { promptKinds, promptLabels, type PromptKind, type WritablePromptScope } from "../../shared/prompt-settings";
import { inheritedPromptFile, promptEditorContent, promptDraftChanged, type PromptSettingsController } from "../app/prompt-settings";
import "./prompt-settings.css";

const placeholders: Record<PromptKind, string> = {
  agents: "可留空。填写所有 Agent 共用的工作约定；名称和职责在 Agent 设置中配置。",
  system: "可留空，使用上层基础系统规则；填写后会替换该规则。",
  append: "可留空，仅填写此范围需要补充的系统要求。"
};

export function PromptSettings({ controller, busy, canEditGlobal, onReload }: {
  controller: PromptSettingsController; busy: boolean; canEditGlobal: boolean; onReload: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const sectionId = useId();
  useEffect(() => controller.setGlobalEditable(canEditGlobal), [canEditGlobal, controller]);
  const activeFile = state.files.find(file => file.scope === state.scope && file.kind === state.expanded);
  const readOnly = state.scope === "global" && !canEditGlobal;
  function fileStatus(kind: PromptKind) {
    const file = state.files.find(file => file.scope === state.scope && file.kind === kind);
    if (!file) return "";
    if (promptDraftChanged(file)) return file.content.trim() ? "未保存" : "保存后留空";
    if (file.content.trim()) return state.scope === "project" ? "当前项目" : "全局";
    const inherited = inheritedPromptFile(state.files, file);
    return inherited ? "本层未设置" : "未设置";
  }
  return <section className="prompt-settings" aria-label="公共规则设置">
    <div className="prompt-heading"><div><strong>公共规则</strong><p className="prompt-description">供所有 Agent 共用。各层默认留空，名称和职责由各 Agent 单独配置。</p></div>
      <label><span className="sr-only">规则适用范围</span><select value={state.scope} aria-label="规则适用范围"
        disabled={busy} onChange={event => controller.setScope(event.target.value as WritablePromptScope)}>
        <option value="project">当前项目</option><option value="global">{canEditGlobal ? "全局" : "全局（只读）"}</option>
      </select></label>
    </div>
    {state.loading ? <p className="prompt-note" role="status">正在读取规则…</p>
      : state.error ? <div className="prompt-error" role="alert">{state.error} <button type="button" disabled={busy} onClick={onReload}>重试</button></div>
      : state.files.length > 0 && <>
        <div className="prompt-menu">{promptKinds.map(kind => <div key={kind} className="prompt-item">
          <button id={`${sectionId}-${kind}-toggle`} type="button" className="prompt-row" aria-label={promptLabels[kind]}
            aria-expanded={state.expanded === kind} aria-controls={`${sectionId}-${kind}-panel`} onClick={() => controller.toggle(kind)}>
            <span>{promptLabels[kind]}</span><span className="prompt-row-meta">{fileStatus(kind)}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></span>
          </button>
          {state.expanded === kind && activeFile && <div id={`${sectionId}-${kind}-panel`} className="prompt-panel" role="region" aria-labelledby={`${sectionId}-${kind}-toggle`}>
            <textarea key={`${state.scope}-${kind}`} value={promptEditorContent(state.files, activeFile)} aria-label={promptLabels[kind]}
              disabled={busy} readOnly={readOnly} rows={9} placeholder={placeholders[kind]} spellCheck={false} onChange={event => controller.edit(state.scope, kind, event.target.value)} />
            <p className="prompt-note">{readOnly ? "当前为隔离模式，全局规则只读。" : "只编辑当前范围的内容；清空保存会移除此范围的自定义规则。"} {kind === "system" ? "使用项目、全局、内置中第一份非空基础规则。" : kind === "agents" ? "全局和项目公共规则会合并，与当前 Agent 的独立职责共同生效。" : "补充规则按内置、全局、项目顺序追加。"}</p>
            {inheritedPromptFile(state.files, activeFile) && <details className="prompt-note"><summary>查看上层规则（只读）</summary><pre>{state.files.filter(file => file.kind === kind && (file.scope === "builtin" || state.scope === "project" && file.scope === "global") && file.content.trim()).map(file => (file.scope === "builtin" ? "系统内置" : "全局") + "\n" + file.content).join("\n\n")}</pre></details>}
            <p className="prompt-file-info">文件位置：<code>{activeFile.path}</code></p>
          </div>}
        </div>)}</div>
        {state.feedback && !controller.dirty && <p className="prompt-feedback" role="status">{state.feedback}</p>}
      </>}
  </section>;
}
