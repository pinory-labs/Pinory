import { useLayoutEffect, useRef } from "react";
import { Menu, MessageCircle, PanelRight, PanelsTopLeft, Settings, X } from "lucide-react";
import { AppIcon, SettingsPane, ThemePage, sdk } from "./react.jsx";

export const activeTab = s => s.tabs.find(tab => tab.active);

// A page switch changes presentation only. The host owns the open tabs and drafts.
export class WorkspacePages extends ThemePage {
  page = "conversation";
  get mobile() { return this.snapshot.narrow; }
  get content() { return !!(this.snapshot.tabs.length || this.snapshot.hasPreviews); }
  get selection() { return this.settings && this.snapshot.settings ? "settings" : this.content ? "applications" : "conversation"; }
  select(id) {
    if (this.mobile && this.snapshot.sidebar) sdk.views.close("directory");
    else if (this.mobile && this.snapshot.inspector) sdk.views.close("inspector");
    if (id === "settings" || id === "applications") this.settings = id === "settings";
    this.page = id;
    this.invalidate();
  }
  sync(event, previous) {
    const s = this.snapshot;
    const active = activeTab(s);
    if (event.type === "init" || active && !previous.tabs.some(t => t.id === active.id) || s.preview && !previous.preview) {
      this.settings = false;
      this.page = this.selection;
    }
    if (s.settings && (event.type === "init" || s.settingsRequest !== previous.settingsRequest ||
        !this.content && (previous.tabs.length || previous.hasPreviews))) {
      this.settings = true;
      this.page = "settings";
    }
    if (event.type === "show") {
      if (event.id === "applications" || event.id === "settings") this.settings = event.id === "settings";
      if (event.id === "conversation" && s.standalone && this.selection === "applications") this.page = "applications";
      else if (event.id !== "directory" && event.id !== "inspector") this.page = event.id;
    }
    if (!s.settings && this.page === "settings" || !this.content && this.page === "applications") this.page = this.selection;
  }
}

export function ShortcutButton({ name, icon, ...props }) {
  return <button title={name} {...props}>{icon}<span>{name}</span></button>;
}

export function AppRail({ snapshot, current, minItemWidth, children }) {
  const active = current === "applications" && !snapshot.preview ? activeTab(snapshot)?.app : undefined;
  const pins = useRef(null);
  const shortcuts = snapshot.apps.filter(item => item.pinned || item.running);
  useLayoutEffect(() => {
    const rail = pins.current;
    const reveal = () => {
      if (minItemWidth > 0 && rail.clientWidth) {
        const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
        const count = Math.max(1, Math.floor((rail.clientWidth + gap) / (minItemWidth + gap)));
        rail.style.setProperty("--pin-width", `${(rail.clientWidth + gap) / count - gap}px`);
      } else rail.style.removeProperty("--pin-width");
      const selected = rail.querySelector('[aria-pressed="true"]');
      if (!selected) return;
      // Only move the shortcut rail, never the enclosing Web App viewport.
      const bounds = rail.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.right > bounds.right) rail.scrollLeft += item.right - bounds.right;
      else if (item.left < bounds.left) rail.scrollLeft += item.left - bounds.left;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    reveal();
    return () => observer.disconnect();
  }, [active, current, snapshot.preview, shortcuts.length, minItemWidth]);
  return <div id="pins" ref={pins} role="group" tabIndex={0} aria-label={sdk.t("scrollable-pins")}>
    {shortcuts.map(item => <ShortcutButton key={item.id} name={item.name} icon={<AppIcon id={item.id}/>}
      aria-pressed={item.id === active} disabled={item.loading} onClick={() => sdk.apps.open(item.id)}/>)}
    {children}
  </div>;
}

export function Navigation({ page, current, launcher }) {
  const s = page.snapshot;
  const standalone = s.standalone;
  const chat = page.mobile && !standalone ? current === "conversation" : s.companion;
  const settings = page.selection === "settings";
  const app = page.selection === "applications";
  const rightLabel = sdk.t(s.inspector ? "hide-right-panel" : "show-right-panel");
  return <nav className="workbench-toolbar" data-standalone={standalone || undefined} aria-label={sdk.t("web-app-navigation")}>
    <ShortcutButton id="directory" icon={<Menu/>} name={sdk.t(standalone ? "settings" : "directory")}
      aria-label={sdk.t(standalone ? "open-settings-nav" : "project-conversations")} aria-expanded={s.sidebar}
      onClick={() => s.sidebar ? sdk.views.close("directory") : sdk.views.show("directory")}/>
    {launcher}
    <AppRail snapshot={s} current={current}>
      {!launcher && standalone && !page.content && !s.apps.some(item => item.pinned) && <ShortcutButton icon={<PanelsTopLeft/>}
        name={sdk.t("applications")} onClick={()=>sdk.views.show("directory")}/>}
    </AppRail>
    {page.content && (s.hasPreviews || !standalone && !launcher) && <ShortcutButton id="applications" name={sdk.t("applications")}
      icon={<PanelsTopLeft/>} aria-pressed={current === "applications"} onClick={()=>page.select("applications")}/>}
    {standalone && (app || settings) && <ShortcutButton id="close" icon={<X/>} name={sdk.t("close")}
      onClick={()=>sdk.views.close(page.selection)}/>}
    {(!standalone || app) && <ShortcutButton id="conversation" name={sdk.t("conversations")} icon={<MessageCircle/>}
      aria-pressed={chat} onClick={() => {
        if (standalone) return chat ? sdk.views.close("conversation") : sdk.views.show("conversation");
        page.select("conversation");
      }}/>}
    {!standalone && <ShortcutButton id="settings" name={sdk.t("settings")} icon={<Settings/>}
      aria-pressed={current === "settings"} onClick={()=>s.settings ? page.select("settings") : sdk.settings.open()}/>}
    {page.mobile && (s.inspectorAvailable || s.inspector) && <ShortcutButton id="toolbar-inspector" name={sdk.t("auxiliary")}
      icon={<PanelRight/>} aria-label={rightLabel} aria-expanded={s.inspector}
      onClick={()=>s.inspector ? sdk.views.close("inspector") : sdk.views.show("inspector")}/>}
  </nav>;
}

export function Drawer({ id, directory }) {
  const side = id === "directory" ? "left" : "right";
  const composed = side === "left" && directory;
  return <>
    <div className="drawer-backdrop" data-pinory-view={side === "left" ? "directory-backdrop" : "inspector-backdrop"} data-pinory-layer="1"/>
    {composed ? <div className="drawer drawer-left" data-pinory-cover="" data-pinory-layer="2">
      {directory}
    </div> : <aside className={`drawer drawer-${side}`} data-pinory-view={id} data-pinory-layer="2"/>}
  </>;
}

export function PhoneLayout({ page, launcher, navigation: Toolbar = Navigation, chatDrawer = false, directory }) {
  const s = page.snapshot;
  const immersive = s.immersive && !s.settings;
  const current = immersive ? "applications" : page.page;
  const single = s.standalone || chatDrawer;
  const tab = single && !s.hasPreviews && !immersive && activeTab(s);
  const drawer = !immersive && s.sidebar ? "directory" : s.inspector ? "inspector"
    : (single || immersive) && current === "applications" && s.companion ? "conversation-content" : null;
  return <>
    <main>
      {current === "settings" ? <SettingsPane snapshot={s}/> :
        <section className="content" data-pinory-view={current === "conversation" ? "conversation-content" : tab ? tab.id : "applications"}/>}
      {drawer && <Drawer id={drawer} directory={directory}/>}
    </main>
    {!immersive && Toolbar && <Toolbar page={page} current={current} launcher={launcher}/>}
  </>;
}
