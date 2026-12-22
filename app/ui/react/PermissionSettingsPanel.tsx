import { useTrustedUiText, type InterfaceMessage } from "../app/interface-messages";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { permissionSettings, type PermissionSetting } from "../../shared/permission-settings";
import { sourceKey, type WorkspaceSource } from "../../shared/workspace-access";
import { displayText, type DisplayLocales } from "../../shared/extension-display";
import { useInterfaceLanguage } from "../app/interface-language";
import "./permission-settings-panel.css";

type Permission = { category: string; allowed: boolean; blocked: boolean; unavailable: boolean };
type Source = { source: WorkspaceSource; name: string; displayLocales?: DisplayLocales; permissions: Permission[] };

const messages = {
  "project-config": { label: "appPermissionProjectConfig", hint: "appPermissionProjectConfigHint" },
  "agent-use": { label: "appPermissionAgentUse", hint: "appPermissionAgentUseHint" },
  "agent-cooperation": { label: "appPermissionAgentCooperation", hint: "appPermissionAgentCooperationHint" },
  "network": { label: "appPermissionNetwork", hint: "appPermissionNetworkHint" },
  "credentials": { label: "appPermissionCredentials", hint: "appPermissionCredentialsHint" },
  "execution": { label: "appPermissionExecution", hint: "appPermissionExecutionHint" },
  "external-tools": { label: "appPermissionExternalTools", hint: "appPermissionExternalToolsHint" },
} as const satisfies Record<PermissionSetting["id"], { label: InterfaceMessage; hint: InterfaceMessage }>;

export type PermissionSettingsPanelProps = {
  sources: Source[];
  busy: boolean;
  sourceOnly?: WorkspaceSource;
  onChange: (source: WorkspaceSource, setting: string, allowed: boolean) => void;
};

export function PermissionSettingsPanel(props: PermissionSettingsPanelProps) {
  const text = useTrustedUiText();
  const language = useInterfaceLanguage();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const categoryButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterRender = useRef<{ kind: "back" } | { kind: "category"; id: string } | null>(null);
  const sourceOnlyKey = props.sourceOnly ? sourceKey(props.sourceOnly) : undefined;
  const selected = permissionSettings.find(setting => setting.id === selectedId);

  useEffect(() => { setSelectedId(null); }, [sourceOnlyKey]);
  useLayoutEffect(() => {
    const target = focusAfterRender.current;
    if (!target) return;
    focusAfterRender.current = null;
    const element = target.kind === "back" ? backButton.current : categoryButtons.current.get(target.id);
    if (!element) return;
    element.focus();
    const frame = requestAnimationFrame(() => { if (element.isConnected) element.focus(); });
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  const rows = useMemo(() => {
    const settings = props.sourceOnly ? permissionSettings : selected ? [selected] : [];
    return settings.flatMap(setting => props.sources
      .filter(item => item.source.kind !== "agent" && (!props.sourceOnly || sourceKey(item.source) === sourceOnlyKey))
      .map(item => {
        const name=displayText(item.displayLocales,language,"name")??item.name;
        const permissions = item.permissions.filter(permission => (setting.categories as readonly string[]).includes(permission.category));
        const allowed = permissions.length > 0 && permissions.every(permission => permission.allowed);
        const blocked = permissions.some(permission => permission.blocked);
        const unavailable = permissions.some(permission => permission.unavailable);
        return {
          key: `${sourceKey(item.source)}:${setting.id}`,
          source: item.source,
          name,
          setting,
          allowed,
          blocked,
          unavailable,
          title: props.sourceOnly ? text(messages[setting.id].label) : name,
          description: blocked ? text("blockedBySystemSecurity")
            : unavailable ? text("credentialServiceDisabled")
              : props.sourceOnly ? text(messages[setting.id].hint)
                : ({ app: text("apps"), plugin: text("plugin"), agent: "Agent" } as Record<string, string>)[item.source.kind],
        };
      }));
  }, [props.sources, props.sourceOnly, selected, sourceOnlyKey, text, language]);

  function selectSetting(id: string | null) {
    focusAfterRender.current = id ? { kind: "back" } : { kind: "category", id: selectedId ?? "" };
    setSelectedId(id);
  }

  return <section className="privacy-settings" aria-label={text("appPermissions")}>
    {!props.sourceOnly && !selected ? <>
      <h3>{text("appPermissions")}</h3>
      <p>{text("chooseAppPermissionHint")}</p>
      <div className="privacy-list">
        {permissionSettings.map(setting => <button key={setting.id} ref={element => {
          if (element) categoryButtons.current.set(setting.id, element);
          else categoryButtons.current.delete(setting.id);
        }} type="button" className="privacy-category" data-permission={setting.id} onClick={() => selectSetting(setting.id)}>
          <span>{text(messages[setting.id].label)}</span><small>{props.sources.filter(source => source.source.kind !== "agent").length}</small><span className="privacy-chevron" aria-hidden="true">›</span>
        </button>)}
      </div>
      <p className="privacy-note">{text("permissionChangesHint")}</p>
    </> : <>
      {!props.sourceOnly && <button ref={backButton} type="button" className="privacy-back" onClick={() => selectSetting(null)}>{text("allPermissionsBack")}</button>}
      <h3>{props.sourceOnly ? text("permissions") : selected && text(messages[selected.id].label)}</h3>
      <p>{props.sourceOnly ? text("syncedPermissionsHint") : selected && text(messages[selected.id].hint)}</p>
      {rows.length > 0 ? <div className="privacy-list">
        {rows.map(row => <div key={row.key} className="privacy-row">
          <div><strong>{row.title}</strong><small>{row.description}</small></div>
          <button type="button" role="switch" aria-label={`${row.name} · ${text(messages[row.setting.id].label)}`} aria-checked={row.allowed}
            aria-disabled={props.busy || row.blocked || row.unavailable && !row.allowed}
            disabled={row.blocked || row.unavailable && !row.allowed} className="privacy-switch"
            onClick={() => !props.busy && props.onChange(row.source, row.setting.id, !row.allowed)}><span /></button>
        </div>)}
      </div> : <p className="privacy-note">{text("noAppsOrPlugins")}</p>}
    </>}
  </section>;
}
