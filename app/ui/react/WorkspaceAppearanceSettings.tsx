import { observer } from "mobx-react-lite";
import type { CSSProperties } from "react";
import { useState } from "react";
import type { WorkspaceView } from "../app/workspace-controller";
import type { UiTheme, UiThemeSource } from "../../shared/ui-theme";

const sourceLabels: Record<UiThemeSource, string> = { builtin: "系统内置", global: "全局", project: "项目" };

function ThemeSwatch({ theme, mode }: { theme: UiTheme; mode: "light" | "dark" }) {
  const colors = theme.colors[mode];
  const style = {
    "--theme-preview-surface": colors.surface,
    "--theme-preview-sidebar": colors.sidebarSurface,
    "--theme-preview-canvas": colors.canvas,
    "--theme-preview-text": colors.text,
    "--theme-preview-accent": colors.accent,
  } as CSSProperties;
  return <span className={`appearance-theme-preview ${mode}`} style={style} aria-label={mode === "light" ? "日间配色预览" : "夜间配色预览"}>
    <span>{mode === "light" ? "日" : "夜"}</span><i /><b /><em />
  </span>;
}

function ThemeChoice({ theme, selected, disabled = false, onSelect }: {
  theme: UiTheme & { source: UiThemeSource }; selected: boolean; disabled?: boolean; onSelect: () => void;
}) {
  return <button type="button" className={`appearance-theme-choice${selected ? " selected" : ""}`} aria-pressed={selected}
    disabled={disabled} onClick={onSelect}>
    <span className="appearance-theme-choice-heading"><strong>{theme.name}</strong><small>{sourceLabels[theme.source]}</small></span>
    <span className="appearance-theme-pair"><ThemeSwatch theme={theme} mode="light" /><ThemeSwatch theme={theme} mode="dark" /></span>
    {disabled && <span className="appearance-theme-unavailable">仅当前项目可用</span>}
  </button>;
}

export const WorkspaceAppearanceSettings = observer(function WorkspaceAppearanceSettings({ v }: { v: WorkspaceView }) {
  const project = v.activeProject;
  const [requestedScope, setRequestedScope] = useState<"global" | "project">("project");
  const canEditGlobal = v.canEditGlobalSettings;
  const scope = canEditGlobal ? requestedScope : "project";
  const globalIds = new Set(v.uiThemeGlobalCatalog.map(theme => theme.id));
  const themes = scope === "global"
    ? [
      ...v.uiThemeGlobalCatalog.map(theme => ({ theme, disabled: false })),
      ...v.uiThemeProjectCatalog.filter(theme => theme.source === "project" && !globalIds.has(theme.id)).map(theme => ({ theme, disabled: true })),
    ]
    : v.uiThemeProjectCatalog.map(theme => ({ theme, disabled: false }));
  themes.sort((left, right) => left.theme.name.localeCompare(right.theme.name, "zh-CN"));
  return <div className="appearance-settings-panel">
    {v.uiThemeError && <p role="alert" className="settings-save-error">{v.uiThemeError}</p>}
    <section className="settings-section appearance-mode-section">
      <div><strong>界面模式</strong><p>当前主题同时提供日间和夜间配色。</p></div>
      <div className="appearance-mode-control" role="group" aria-label="界面模式">
        <button type="button" aria-pressed={!v.isDarkMode} onClick={() => v.setThemeMode("light")}>日间</button>
        <button type="button" aria-pressed={v.isDarkMode} onClick={() => v.setThemeMode("dark")}>夜间</button>
      </div>
    </section>

    <section className="settings-section appearance-theme-section" aria-busy={v.uiThemeLoading || v.uiThemeSaving}>
      <div className="appearance-section-heading">
        <div><strong>主题</strong><p>{scope === "global" ? "设置新项目和未单独选择主题的项目默认使用的主题。" : `设置“${project.name}”使用的主题；也可跟随全局默认。`}</p></div>
        <div className="appearance-scope-actions">
          {v.uiThemeSaving && <span role="status">正在保存…</span>}
          <div className="appearance-scope-control" role="group" aria-label="主题设置范围">
            {canEditGlobal && <button type="button" aria-pressed={scope === "global"} onClick={() => setRequestedScope("global")}>全局</button>}
            <button type="button" aria-pressed={scope === "project"} onClick={() => setRequestedScope("project")}>当前项目</button>
          </div>
        </div>
      </div>
      {v.uiThemeLoading ? <p role="status">正在读取主题…</p> : <>
        {scope === "project" && <button type="button" className={`appearance-theme-inherit${v.uiThemeProjectId === null ? " selected" : ""}`} aria-pressed={v.uiThemeProjectId === null}
          onClick={() => { void v.selectUiTheme("project", null); }}>
          <span><strong>跟随全局</strong><small>{v.uiThemeGlobalCatalog.find(theme => theme.id === v.uiThemeGlobalId)?.name ?? "Pinory"}</small></span>
          <span>此项目继承全局默认主题。</span>
        </button>}
        <div className="appearance-theme-grid" aria-label="可用主题">
          {themes.map(({ theme, disabled }) => <ThemeChoice key={theme.id} theme={theme}
            selected={scope === "global" ? theme.id === v.uiThemeGlobalId : theme.id === v.uiThemeProjectId}
            disabled={disabled} onSelect={() => { void v.selectUiTheme(scope, theme.id); }} />)}
        </div>
      </>}
    </section>
  </div>;
});
