import type { CapabilityItem, Model, ModelCapabilityKind, ThinkingLevelId } from "../app/types";
import { AnchoredPopover } from "./AnchoredPopover";

export type ComposerPopoverMode = "model" | "thinking" | "capability-quick" | "capability-picker";
export type ComposerQuickCapabilityKind = Exclude<ModelCapabilityKind, "embedding">;
export type ComposerQuickCapabilityItem = {
  kind: ComposerQuickCapabilityKind;
  label: string;
  enabled: boolean;
  configured: boolean;
  defaultModel: string;
  statusLabel: string;
  modelOptions: Array<{ key: string; label: string }>;
};
export type ComposerThinkingOption = { id: "auto" | ThinkingLevelId; label: string; description: string };

export type ComposerPopoverProps = {
  anchor: HTMLElement | null;
  mobile: boolean;
  dark: boolean;
  label: string;
  width: number;
  mode: ComposerPopoverMode;
  models: readonly Model[];
  sendModelId: string;
  thinkingOptions: readonly ComposerThinkingOption[];
  sendThinkingLevel: string;
  capabilityQuickItems: readonly ComposerQuickCapabilityItem[];
  isSavingCapabilityModels: boolean;
  capabilitySearch: string;
  visibleCapabilities: readonly CapabilityItem[];
  selectedCapabilityIds: ReadonlySet<string>;
  isCapabilitiesLoading: boolean;
  onClose: () => void;
  onSelectModel: (id: string) => void;
  onSelectThinking: (id: "auto" | ThinkingLevelId) => void;
  onOpenCapabilitySettings: () => void;
  onSetToolEnabled: (kind: ComposerQuickCapabilityKind, enabled: boolean) => void;
  onSetDefaultModel: (kind: ComposerQuickCapabilityKind, model: string) => void;
  onManageCapability: (kind: ComposerQuickCapabilityKind) => void;
  onSearchChange: (value: string) => void;
  onSelectCapability: (item: CapabilityItem) => void;
};

export function ComposerPopover(props: ComposerPopoverProps) {
  const menu = props.mode === "model" ? <>
    {props.models.map(model => <button
      key={model.id}
      className={`composer-menu-item${model.id === props.sendModelId ? " active" : ""}`}
      type="button"
      onClick={() => props.onSelectModel(model.id)}
    ><span>{model.label}</span><em>{model.providerLabel || model.provider}</em></button>)}
    {props.models.length === 0 && <div className="composer-menu-empty">未配置模型</div>}
  </> : props.mode === "thinking" ? <>
    {props.thinkingOptions.map(level => <button
      key={level.id}
      className={`composer-menu-item${level.id === props.sendThinkingLevel ? " active" : ""}`}
      type="button"
      onClick={() => props.onSelectThinking(level.id)}
    ><span>{level.label}</span><em>{level.description}</em></button>)}
  </> : props.mode === "capability-quick" ? <>
    <div className="capability-quick-head">
      <strong>功能模型</strong>
      <button type="button" onClick={props.onOpenCapabilitySettings}>完整设置</button>
    </div>
    {props.capabilityQuickItems.map(item => <section
      key={item.kind}
      className={`capability-quick-item${item.enabled ? "" : " disabled"}${item.configured ? "" : " missing"}`}
    >
      <label className="capability-quick-toggle">
        <input type="checkbox" checked={item.enabled} disabled={props.isSavingCapabilityModels} onChange={event => props.onSetToolEnabled(item.kind, event.currentTarget.checked)} />
        <span><strong>{item.label}</strong><em>{item.statusLabel}</em></span>
      </label>
      <div className="capability-quick-controls">
        <select value={item.defaultModel} disabled={!item.configured || props.isSavingCapabilityModels} onChange={event => props.onSetDefaultModel(item.kind, event.currentTarget.value)}>
          {!item.configured && <option value="">未配置</option>}
          {item.modelOptions.map(model => <option key={model.key} value={model.key}>{model.label}</option>)}
        </select>
        <button type="button" onClick={() => props.onManageCapability(item.kind)}>{item.configured ? "管理" : "配置"}</button>
      </div>
    </section>)}
    {props.isSavingCapabilityModels && <span className="capability-quick-saving">保存中...</span>}
  </> : <>
    <input className="capability-picker-search" type="search" placeholder="搜索 Skill 或能力" value={props.capabilitySearch} onChange={event => props.onSearchChange(event.currentTarget.value)} />
    {props.visibleCapabilities.map(item => <button
      key={item.id}
      className={`capability-picker-item${props.selectedCapabilityIds.has(item.id) ? " active" : ""}${item.availability === "unavailable" ? " disabled" : ""}`}
      type="button"
      disabled={item.availability === "unavailable"}
      onClick={() => props.onSelectCapability(item)}
    >
      <span><strong>{item.label}</strong><em>{item.description}</em></span>
      {item.availability === "plugin-disabled" ? <small>插件未启用</small>
        : item.availability === "metadata-pending" ? <small>发送时加载</small>
          : item.manualOnly ? <small>手动调用</small> : null}
    </button>)}
    {props.isCapabilitiesLoading && <div className="composer-menu-empty">加载中...</div>}
    {!props.isCapabilitiesLoading && props.visibleCapabilities.length === 0 && <div className="composer-menu-empty">没有匹配的能力</div>}
  </>;

  return <AnchoredPopover
    anchor={props.anchor}
    mobile={props.mobile}
    dark={props.dark}
    label={props.label}
    width={props.width}
    onClose={props.onClose}
  >{menu}</AnchoredPopover>;
}
