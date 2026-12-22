import type { CSSProperties } from "react";
import { useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, Download, PanelsTopLeft, Trash2 } from "lucide-react";
import { fallbackUiColors } from "../../shared/ui-theme";
import { workspaceThemeName, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import { workspaceThemeTranslator } from "../../../resources/extension-runtime/workspace-theme-text";
import { builtinWorkspaceThemes, type WorkspacePreset } from "../../shared/workspace-presentation";
import {
  WorkspaceThemeSettingsContext, themeChoiceNeedsProjectScope, workspaceThemeChoiceKey, workspaceThemeOf, type WorkspaceThemeChoice,
} from "./workspace-theme-settings-context";
import { useWorkspaceThemeImage } from "./useWorkspaceThemeResources";
import { useUiText } from "../app/interface-messages";
import { useInterfaceLanguage } from "../app/interface-language";
import { useThemeTranslation } from "./workspace-theme-text";
import { ResourceLanguage } from "./ResourceLanguage";

const builtinChoices = (Object.keys(builtinWorkspaceThemes) as WorkspacePreset[]).map(preset => ({ preset }));

function ThemeCardPreview({ candidate, narrow }: { candidate: WorkspaceThemeChoice; narrow: boolean }) {
  const text = useUiText();
  const loadPreview = useContext(WorkspaceThemeSettingsContext)?.loadPreview;
  const theme = workspaceThemeOf(candidate);
  const translate = useThemeTranslation(theme);
  const preferred = narrow ? "narrow" : "wide";
  const side = theme.previews?.[preferred] ? preferred : narrow ? "wide" : "narrow";
  const path = theme.previews?.[side];
  const { preset, installed } = candidate;
  const themeKey = installed?.key;
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const load = useCallback((path: string, signal: AbortSignal) =>
    loadPreview?.(preset, themeKey, path, signal) ?? Promise.reject(new Error(text("themeNoPreview"))), [loadPreview, preset, themeKey, installed?.installation, installed?.version]);
  const preview = useWorkspaceThemeImage(visible ? path : undefined, load);
  useEffect(() => {
    if (visible || !path || !ref.current) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: "100px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [path, visible]);
  const deviceLabel = text(side === "wide" ? "desktopPreview" : "mobilePreview");
  return <div ref={ref} className="workspace-theme-card-preview" data-screen={preview.value ? side : undefined}>
    {preview.value ? <img alt={`${translate(theme.name)} · ${deviceLabel}`} src={preview.value} decoding="async" />
      : <><PanelsTopLeft aria-hidden="true" size={18}/><small>{text(path && preview.failed === undefined ? "loadingPreview" : "noPreview")}</small></>}
  </div>;
}

function WorkspaceThemeLibrary({ narrow }: { narrow: boolean }) {
  const text = useUiText();
  const language = useInterfaceLanguage();
  const settings = useContext(WorkspaceThemeSettingsContext);
  const library = settings?.library;
  const refresh = library?.refresh;
  const fileInput = useRef<HTMLInputElement>(null);
  const [installLayer, setInstallLayer] = useState<"project" | "global">("project");
  const remove = (themeKey: string, name: string, global: boolean) => {
    if (window.confirm(text(global ? "removeGlobalThemeConfirm" : "removeThemeConfirm", { name })))
      void library?.change({ themeKey });
  };
  useEffect(() => { void refresh?.(); }, [refresh]);
  if (!settings) return null;

  const choices: WorkspaceThemeChoice[] = [...builtinChoices, ...(library?.themes ?? [])
    .flatMap(installed => installed.theme ? [{ preset: "standard" as const, installed }] : [])];
  const rows = choices.map(candidate => {
    const key = workspaceThemeChoiceKey(candidate);
    const { installed } = candidate;
    return { candidate, key, installed, name: workspaceThemeName(workspaceThemeOf(candidate), language),
      source: installed ? `${text(installed.layer === "system" ? "systemThemeLayer" : installed.layer === "global" ? "globalThemeLayer" : "projectThemeLayer")}${installed.version ? ` · v${installed.version}` : ""}`
        : text("builtinTheme") };
  });
  const names = new Map<string, number>();
  const versions = new Map<string, number>();
  for (const { name, source } of rows) {
    names.set(name, (names.get(name) ?? 0) + 1);
    const identity = `${name}\0${source}`;
    versions.set(identity, (versions.get(identity) ?? 0) + 1);
  }
  return <section className="settings-section" aria-labelledby="workspace-theme-library-heading">
    <div className="appearance-section-heading workspace-theme-library-heading">
      <h2 id="workspace-theme-library-heading">{text("availableThemes")}</h2>
      {library && <div className="workspace-theme-install">
        {library.canManageGlobalThemes && <label className="workspace-theme-install-layer">
          <span>{text("themeInstallLocation")}</span>
          <select aria-label={text("themeInstallLocation")} value={installLayer} disabled={library.busy}
            onChange={event => setInstallLayer(event.currentTarget.value as "project" | "global")}>
            <option value="project">{text("projectThemeLayer")}</option>
            <option value="global">{text("globalThemeLayer")}</option>
          </select>
        </label>}
        <button type="button" className="workspace-theme-setting-button" disabled={library.busy}
          onClick={() => fileInput.current?.click()}>{text("installTheme")}</button>
        <input ref={fileInput} type="file" accept=".zip,application/zip" hidden disabled={library.busy}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void library.change({ file, layer: library.canManageGlobalThemes ? installLayer : "project" });
          }} />
      </div>}
    </div>
    {library?.notice && <p className="workspace-theme-library-notice" role="status">{library.notice}</p>}
    {!library && <p className="workspace-theme-library-notice">{text("themeLibraryUnavailable")}</p>}
    <ul className="workspace-theme-library-list" role="list" aria-label={text("availableThemes")} aria-busy={library?.busy}>
      {rows.map(({ candidate, key, installed, name, source }) => {
        const detail = (versions.get(`${name}\0${source}`) ?? 0) > 1 ? `${source} · ${installed?.theme.id ?? key}` : source;
        const label = (names.get(name) ?? 0) > 1 ? `${name} · ${detail}` : name;
        const current = workspaceThemeChoiceKey(settings.current) === key;
        const projectOnly = themeChoiceNeedsProjectScope(settings.scope, candidate);
        return <li className="workspace-theme-library-item" key={key} data-layer={installed?.layer ?? "system"} aria-current={current ? "true" : undefined}>
          <div className="workspace-theme-card-cover">
            <ThemeCardPreview candidate={candidate} narrow={narrow} />
            {current ? <span className="workspace-theme-current"><Check size={11} aria-hidden="true" />{text(settings.pendingScope ? "themeSelected" : "themeInUse")}</span>
              : <button type="button" className="workspace-theme-use" aria-label={text("useThemeName", { name: label })}
                aria-description={projectOnly ? text("themeThisProject") : undefined} disabled={!settings.canChange(candidate)}
                onClick={() => void settings.apply(candidate)}><span>{text(projectOnly ? "themeThisProject" : "useTheme")}</span></button>}
          </div>
          <div className="workspace-theme-card-caption">
            <div className="workspace-theme-card-label" title={`${name} · ${detail}`}>
              <strong>{name}</strong>
              <small>{detail}</small>
            </div>
            {installed && library && <>
              <button type="button" className="workspace-theme-setting-button workspace-theme-card-icon" aria-label={text("downloadThemeName", { name: label })}
                title={text("downloadTheme")} disabled={library.busy} onClick={() => void library.change({ download: installed })}><Download size={14} /></button>
              {(installed.layer === "project" || installed.layer === "global" && library.canManageGlobalThemes) && <button type="button" className="workspace-theme-setting-button workspace-theme-card-icon" aria-label={text("removeName", { name: label })}
                title={text("remove")} disabled={library.busy || current} onClick={() => remove(key, label, installed.layer === "global")}><Trash2 size={14} /></button>}
            </>}
          </div>
        </li>;
      })}
      {library?.themes.map(entry => !entry.theme && <li className="workspace-theme-library-item workspace-theme-card-unavailable" key={entry.key}>
        <div className="workspace-theme-library-description">
          <strong>{text("unusableTheme")}</strong>
          <small>{entry.version ? `v${entry.version} · ` : ""}{entry.key} · {text("reinstallTheme")}</small>
        </div>
      </li>)}
    </ul>
  </section>;
}

function ThemeCustomization({ narrow }: { narrow: boolean }) {
  const text = useUiText();
  const language = useInterfaceLanguage();
  const settings = useContext(WorkspaceThemeSettingsContext);
  const wallpaperInput = useId();
  if (!settings) return null;
  const { current, preferences = {}, canCustomize, customize } = settings;
  const theme = workspaceThemeOf(current);
  const translate = workspaceThemeTranslator(theme.localization, preferences.language ?? language);
  const side = narrow ? "narrow" : "wide";
  const variant = theme[side];
  const { palettes, customization } = theme;
  const languages = Object.keys(theme.localization?.catalogs ?? {});
  if (!palettes?.length && !customization && !variant?.layoutOptions && languages.length < 2) return null;
  const activePalette = palettes?.find(item => item.id === preferences.palette) ?? palettes?.[0];
  const patch = (delta: WorkspaceThemePreferences) => customize(previous => ({ ...previous, ...delta }));
  const hasCustomization = Object.values(preferences).some(value => value !== undefined);
  return <section className="settings-section workspace-customization" aria-label={text("customizeTheme")}>
    <div className="appearance-section-heading">
      <h2>{text("customizeTheme")}</h2>
      {hasCustomization && <button type="button" className="workspace-theme-setting-button" disabled={!canCustomize}
        onClick={() => customize(() => ({}))}>{text("resetTheme")}</button>}
    </div>
    <ResourceLanguage label={text("themeLanguage")} languages={languages} value={preferences.language}
      disabled={!canCustomize} change={language => patch({ language })} />
    {variant?.layoutOptions?.map(option => {
      const current = preferences.layout?.[side]?.[option.id] ?? option.choices[0].id;
      return <label className="workspace-customization-row" key={option.id}>
        {translate(option.name)}
        <select value={current} disabled={!canCustomize} onChange={event => {
          const value = event.currentTarget.value;
          customize(previous => {
            const choices = { ...previous.layout?.[side], [option.id]: value };
            if (value === option.choices[0].id) delete choices[option.id];
            const layout = { ...previous.layout };
            if (Object.keys(choices).length) layout[side] = choices;
            else delete layout[side];
            return { ...previous, layout: Object.keys(layout).length ? layout : undefined };
          });
        }}>{option.choices.map(choice => <option value={choice.id} key={choice.id}>{translate(choice.name)}</option>)}</select>
      </label>;
    })}
    {palettes && <div className="workspace-palette-picker" role="group" aria-label={text("palette")}>
      {palettes.map(item => {
        const colors = { ...fallbackUiColors[item.mode], ...item.colors, ...item[narrow ? "narrow" : "wide"] };
        return <button key={item.id} type="button" className="workspace-theme-setting-button" disabled={!canCustomize}
          aria-pressed={activePalette?.id === item.id} onClick={() => {
            if (activePalette?.id !== item.id) patch({ palette: item.id === palettes[0]?.id ? undefined : item.id });
          }}>
          <span className="workspace-palette-swatches" aria-hidden="true" style={{ "--swatch": colors.canvas, "--swatch-accent": colors.accent } as CSSProperties}/>
          {translate(item.name)}
        </button>;
      })}
    </div>}
    {palettes && customization?.wallpapers && <p className="workspace-theme-library-notice">{text("separateWallpaper")}</p>}
    {customization?.wallpapers && <div className="workspace-customization-row">
      <label htmlFor={wallpaperInput}>{text("wallpaper")}</label>
      <select id={wallpaperInput} disabled={!canCustomize} value={preferences.wallpaper === undefined ? "" : preferences.wallpaper ?? "!none"}
        onChange={event => patch({ wallpaper: event.target.value === "!none" ? null : event.target.value || undefined })}>
        <option value="">{text("themeDefault")}</option><option value="!none">{text("noWallpaper")}</option>
        {customization.wallpapers.map(item => <option key={item.id} value={item.id}>{translate(item.name)}</option>)}
      </select>
    </div>}
    {customization?.backgroundColor && <div className="workspace-customization-row">
      <label>{text("backgroundColor")} <input type="color"
        value={preferences.backgroundColor ?? activePalette?.[narrow ? "narrow" : "wide"]?.canvas ?? activePalette?.colors?.canvas ?? fallbackUiColors[activePalette?.mode ?? "light"].canvas}
        disabled={!canCustomize} onChange={event => patch({ backgroundColor: event.currentTarget.value })} /></label>
      <button type="button" className="workspace-theme-setting-button" disabled={!canCustomize || !preferences.backgroundColor}
        onClick={() => patch({ backgroundColor: undefined })}>{text("resetBackground")}</button>
    </div>}
  </section>;
}

export function WorkspaceThemeSettings({ personalLayout, narrow }: { personalLayout?: ReactNode; narrow: boolean }) {
  const text = useUiText();
  const language = useInterfaceLanguage();
  const settings = useContext(WorkspaceThemeSettingsContext);
  const scopeActions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (settings?.pendingScope) scopeActions.current?.scrollIntoView({ block: "nearest" });
  }, [settings?.pendingScope]);
  return <div className="appearance-settings-panel">
    {settings?.notice && <p className="workspace-theme-library-notice" role="status">{settings.notice}</p>}
    {settings?.canChooseScope && <section className="settings-section workspace-theme-scope" aria-label={text("themeScope")}>
      <div className="appearance-section-heading">
        <div>
          <h2>{text("themeScope")}</h2>
          <p>{text(settings.scope === "global" ? "themeFollowGlobalHint" : "themeProjectScopeHint")}</p>
        </div>
        <div className="segmented-control" role="group" aria-label={text("themeScope")}>
          <button type="button" aria-pressed={settings.scope === "global"} disabled={settings.scopeBusy}
            onClick={() => void settings.changeScope("global")}>{text("themeFollowGlobal")}</button>
          <button type="button" aria-pressed={settings.scope === "project"} disabled={settings.scopeBusy}
            onClick={() => void settings.changeScope("project")}>{text("themeThisProject")}</button>
        </div>
      </div>
      {settings.pendingScope && <div className="workspace-theme-scope-actions" ref={scopeActions}>
        <span role="status">{text("themePendingChoice", { name: workspaceThemeName(workspaceThemeOf(settings.current), language) })}</span>
        <button type="button" className="workspace-theme-setting-button" disabled={settings.scopeBusy}
          onClick={settings.cancelScope}>{text("cancel")}</button>
        <button type="button" className="manager-primary" disabled={settings.scopeBusy}
          onClick={() => void settings.saveScope()}>{text("saveAction")}</button>
      </div>}
    </section>}
    <WorkspaceThemeLibrary narrow={narrow} />
    <ThemeCustomization narrow={narrow} />
    {personalLayout}
  </div>;
}
