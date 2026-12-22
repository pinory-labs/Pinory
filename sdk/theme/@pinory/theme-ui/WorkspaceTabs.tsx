import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Settings, X } from "lucide-react";

export type WorkspaceTabItem = {
  id: string;
  name: string;
  active: boolean;
  dirty?: boolean;
  kind?: "app" | "preview" | "settings";
  icon?: ReactNode;
  closeLabel: string;
  busy?: boolean;
  select: () => void;
  close: () => void;
};

export function WorkspaceTabs({ tabs, label, dirtyLabel, before, after }: {
  tabs: readonly WorkspaceTabItem[]; label: string; dirtyLabel: string; before?: ReactNode; after?: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const active = tabs.find(tab => tab.active)?.id;
  useLayoutEffect(() => {
    strip.current?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return <nav aria-label={label} className="app-workspace-tabs">
    {before}
    <div ref={strip} className="app-tab-list">
      {tabs.map(tab => <div key={tab.id}
        className={`app-tab${tab.kind === "settings" ? " settings-tab" : ""}${tab.active ? " active" : ""}`}>
        <button type="button" aria-pressed={tab.active} onClick={tab.select}>
          {tab.icon ?? (tab.kind === "settings" && <Settings size={14} aria-hidden/>)}
          <span>{tab.name}</span>
          {tab.dirty && <span title={dirtyLabel}>{"\u25cf"}</span>}
        </button>
        <button type="button" className="app-tab-close" aria-label={tab.closeLabel} title={tab.closeLabel}
          disabled={tab.busy} onClick={tab.close}><X size={14} aria-hidden/></button>
      </div>)}
    </div>
    {after}
  </nav>;
}
