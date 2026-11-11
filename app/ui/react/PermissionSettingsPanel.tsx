import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { permissionSettings } from "../../shared/permission-settings";
import { sourceKey, type WorkspaceSource } from "../../shared/workspace-access";
import "./permission-settings-panel.css";

type Permission = { category: string; allowed: boolean; blocked: boolean; unavailable: boolean };
type Source = { source: WorkspaceSource; name: string; permissions: Permission[] };

export type PermissionSettingsPanelProps = {
  sources: Source[];
  busy: boolean;
  sourceOnly?: WorkspaceSource;
  onChange: (source: WorkspaceSource, setting: string, allowed: boolean) => void;
};

export function PermissionSettingsPanel(props: PermissionSettingsPanelProps) {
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
        const permissions = item.permissions.filter(permission => (setting.categories as readonly string[]).includes(permission.category));
        const allowed = permissions.length > 0 && permissions.every(permission => permission.allowed);
        const blocked = permissions.some(permission => permission.blocked);
        const unavailable = permissions.some(permission => permission.unavailable);
        return {
          key: `${sourceKey(item.source)}:${setting.id}`,
          source: item.source,
          name: item.name,
          setting,
          allowed,
          blocked,
          unavailable,
          title: props.sourceOnly ? setting.label : item.name,
          description: blocked ? "此操作已被系统安全规则禁用"
            : unavailable ? "凭据服务未启用"
              : props.sourceOnly ? setting.description
                : ({ app: "应用", plugin: "插件", agent: "Agent" } as Record<string, string>)[item.source.kind],
        };
      }));
  }, [props.sources, props.sourceOnly, selected, sourceOnlyKey]);

  function selectSetting(id: string | null) {
    focusAfterRender.current = id ? { kind: "back" } : { kind: "category", id: selectedId ?? "" };
    setSelectedId(id);
  }

  return <section className="privacy-settings" aria-label="应用权限">
    {!props.sourceOnly && !selected ? <>
      <h3>应用权限</h3>
      <p>选择一项权限，查看哪些应用和插件可以使用。</p>
      <div className="privacy-list">
        {permissionSettings.map(setting => <button key={setting.id} ref={element => {
          if (element) categoryButtons.current.set(setting.id, element);
          else categoryButtons.current.delete(setting.id);
        }} type="button" className="privacy-category" data-permission={setting.id} onClick={() => selectSetting(setting.id)}>
          <span>{setting.label}</span><small>{props.sources.filter(source => source.source.kind !== "agent").length}</small><span className="privacy-chevron" aria-hidden="true">›</span>
        </button>)}
      </div>
      <p className="privacy-note">修改立即生效。后台运行在对应应用或插件中单独开启。</p>
    </> : <>
      {!props.sourceOnly && <button ref={backButton} type="button" className="privacy-back" onClick={() => selectSetting(null)}>‹ 所有权限</button>}
      <h3>{props.sourceOnly ? "权限" : selected?.label}</h3>
      <p>{props.sourceOnly ? "与权限设置同步，修改立即生效。" : selected?.description}</p>
      {rows.length > 0 ? <div className="privacy-list">
        {rows.map(row => <div key={row.key} className="privacy-row">
          <div><strong>{row.title}</strong><small>{row.description}</small></div>
          <button type="button" role="switch" aria-label={`${row.name} · ${row.setting.label}`} aria-checked={row.allowed}
            aria-disabled={props.busy || row.blocked || row.unavailable && !row.allowed}
            disabled={row.blocked || row.unavailable && !row.allowed} className="privacy-switch"
            onClick={() => !props.busy && props.onChange(row.source, row.setting.id, !row.allowed)}><span /></button>
        </div>)}
      </div> : <p className="privacy-note">尚未安装应用或插件。</p>}
    </>}
  </section>;
}
