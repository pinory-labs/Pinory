import { useUiText, type InterfaceMessage } from "../app/interface-messages";
import { useEffect, useId, useSyncExternalStore } from "react";
import { promptKinds, type PromptKind, type WritablePromptScope } from "../../shared/prompt-settings";
import { inheritedPromptFile, promptEditorContent, promptDraftChanged, type PromptSettingsController } from "../app/prompt-settings";
import "./prompt-settings.css";

const messages = {
  agents: { label: "sharedAgentRulesLabel", hint: "sharedAgentRulesPlaceholder" },
  system: { label: "baseRulesLabel", hint: "baseRulesPlaceholder" },
  append: { label: "additionalRulesLabel", hint: "additionalRulesPlaceholder" },
} as const satisfies Record<PromptKind, { label: InterfaceMessage; hint: InterfaceMessage }>;

export function PromptSettings({ controller, busy, canEditGlobal, onReload }: {
  controller: PromptSettingsController; busy: boolean; canEditGlobal: boolean; onReload: () => void;
}) {
  const text = useUiText();
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const sectionId = useId();
  useEffect(() => controller.setGlobalEditable(canEditGlobal), [canEditGlobal, controller]);
  const activeFile = state.files.find(file => file.scope === state.scope && file.kind === state.expanded);
  const readOnly = state.scope === "global" && !canEditGlobal;
  function fileStatus(kind: PromptKind) {
    const file = state.files.find(file => file.scope === state.scope && file.kind === kind);
    if (!file) return "";
    if (promptDraftChanged(file)) return file.content.trim() ? text("unsavedLabelUi") : text("savedAsEmpty");
    if (file.content.trim()) return state.scope === "project" ? text("currentProject") : text("globalScope");
    const inherited = inheritedPromptFile(state.files, file);
    return inherited ? text("notSetAtScope") : text("unset");
  }
  return <section className="prompt-settings" aria-label={text("sharedRulesSettings")}>
    <div className="prompt-heading"><div><strong>{text("agentSharedRules")}</strong><p className="prompt-description">{text("sharedRulesHint")}</p></div>
      <label><span className="sr-only">{text("ruleScope")}</span><select value={state.scope} aria-label={text("ruleScope")}
        disabled={busy} onChange={event => controller.setScope(event.target.value as WritablePromptScope)}>
        <option value="project">{text("currentProject")}</option><option value="global">{canEditGlobal ? text("globalScope") : text("readOnlyGlobal")}</option>
      </select></label>
    </div>
    {state.loading ? <p className="prompt-note" role="status">{text("rulesLoading")}</p>
      : state.error ? <div className="prompt-error" role="alert">{state.error} <button type="button" disabled={busy} onClick={onReload}>{text("retryAction")}</button></div>
      : state.files.length > 0 && <>
        <div className="prompt-menu">{promptKinds.map(kind => <div key={kind} className="prompt-item">
          <button id={`${sectionId}-${kind}-toggle`} type="button" className="prompt-row" aria-label={text(messages[kind].label)}
            aria-expanded={state.expanded === kind} aria-controls={`${sectionId}-${kind}-panel`} onClick={() => controller.toggle(kind)}>
            <span>{text(messages[kind].label)}</span><span className="prompt-row-meta">{fileStatus(kind)}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></span>
          </button>
          {state.expanded === kind && activeFile && <div id={`${sectionId}-${kind}-panel`} className="prompt-panel" role="region" aria-labelledby={`${sectionId}-${kind}-toggle`}>
            <textarea key={`${state.scope}-${kind}`} value={promptEditorContent(state.files, activeFile)} aria-label={text(messages[kind].label)}
              disabled={busy} readOnly={readOnly} rows={9} placeholder={text(messages[kind].hint)} spellCheck={false} onChange={event => controller.edit(state.scope, kind, event.target.value)} />
            <p className="prompt-note">{readOnly ? text("isolatedGlobalRulesHint") : text("editableScopeRulesHint")} {kind === "system" ? text("baseRulePrecedenceHint") : kind === "agents" ? text("sharedRuleMergeHint") : text("additionalRuleOrderHint")}</p>
            {inheritedPromptFile(state.files, activeFile) && <details className="prompt-note"><summary>{text("readParentRules")}</summary><pre>{state.files.filter(file => file.kind === kind && (file.scope === "builtin" || state.scope === "project" && file.scope === "global") && file.content.trim()).map(file => (file.scope === "builtin" ? text("builtInScope") : text("globalScope")) + "\n" + file.content).join("\n\n")}</pre></details>}
            <p className="prompt-file-info">{text("fileLocationPrefix")}<code>{activeFile.path}</code></p>
          </div>}
        </div>)}</div>
        {state.feedback && !controller.dirty && <p className="prompt-feedback" role="status">{text(state.feedback)}</p>}
      </>}
  </section>;
}
