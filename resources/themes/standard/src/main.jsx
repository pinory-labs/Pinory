import { useRef } from "react";
import { PanelLeft, PanelRight, Settings } from "lucide-react";
import { Navigation, PhoneLayout, SettingsPane, WorkspacePages, sdk } from "@pinory/theme-ui";
import "./theme.css";
import "@pinory/theme-ui/style.css";
import { Sidebar } from "./sidebar.jsx";

const defaults = { left: 264, middle: 340, right: 330 };

class Workbench extends WorkspacePages {
  widths = { ...defaults };
  rightView = "conversation";
  sync(event, previous) {
    const s = this.snapshot;
    if (event.type === "focus") return;
    super.sync(event, previous);
    if (s.inspector) this.rightView = "inspector";
    else if (s.companion) this.rightView = "conversation";
    if (!this.resizing && s.writable && (event.type === "init" || event.type === "snapshot")) {
      const saved = sdk.state.get("panel-widths");
      for (const [key, fallback] of Object.entries(defaults)) {
        const size = saved?.[key];
        this.widths[key] = Number.isFinite(size) && size >= 220 && size <= 32768 ? size : fallback;
      }
    }
  }
  resize(edge, start, delta, limit) {
    this.widths[edge] = Math.max(220, Math.min(limit, start + (edge === "left" ? delta : -delta)));
    this.invalidate();
  }
  save() {
    this.resizing = false;
    if (this.snapshot.writable) sdk.state.set("panel-widths", this.widths);
  }
}

function Divider({ page, edge, visible, width, limit }) {
  const drag = useRef(null);
  const label = { left:"project-conversations", middle:"conversations", right:"auxiliary" }[edge];
  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    page.save();
  };
  return <div hidden={!visible} data-edge={edge} tabIndex={0} role="separator" aria-orientation="vertical"
    data-pinory-cover={edge === "left" ? "" : undefined} data-pinory-layer={edge === "left" ? 1 : undefined}
    aria-label={sdk.t(label)} aria-valuenow={width} aria-valuemin={220} aria-valuemax={limit}
    onPointerDown={event => {
      if (event.button || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      page.resizing = true;
      drag.current = { start: width, x: event.clientX };
    }}
    onPointerMove={event => {
      if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
        page.resize(edge, drag.current.start, event.clientX - drag.current.x, limit);
    }}
    onLostPointerCapture={finish} onPointerUp={finish}
    onKeyDown={event => {
      if (!["ArrowRight","ArrowLeft"].includes(event.key)) return;
      event.preventDefault();
      page.resizing = true;
      page.resize(edge, width, event.key === "ArrowLeft" ? -16 : 16, limit);
    }}
    onKeyUp={() => { if (page.resizing) page.save(); }}
    onBlur={() => { if (page.resizing && !drag.current) page.save(); }}/>;
}

function TabBar({ page }) {
  const { sidebar, companion, inspector } = page.snapshot;
  const rightOpen = companion || inspector;
  const directoryLabel = sdk.t(sidebar ? "hide-directory" : "show-directory");
  const rightLabel = sdk.t(rightOpen ? "hide-right-panel" : "show-right-panel");
  const settingsLabel = sdk.t("settings");
  return <div className="strip">
    <button type="button" id="tab-directory" title={directoryLabel} aria-label={directoryLabel} aria-expanded={sidebar}
      onClick={() => sidebar ? sdk.views.close("directory") : sdk.views.show("directory")}>
      <PanelLeft aria-hidden/>
    </button>
    <div data-pinory-view="tabs"/>
    <button type="button" id="tab-settings" title={settingsLabel} aria-label={settingsLabel} aria-pressed={page.selection === "settings"}
      onClick={() => page.selection === "settings" ? sdk.settings.close() : sdk.settings.open()}>
      <Settings aria-hidden/>
    </button>
    <button type="button" id="tab-right-panel" title={rightLabel} aria-label={rightLabel} aria-expanded={rightOpen}
      onClick={() => rightOpen ? sdk.views.close(inspector ? "inspector" : "conversation") : sdk.views.show(page.rightView)}>
      <PanelRight aria-hidden/>
    </button>
  </div>;
}

function Layout({ page }) {
  if (page.mobile) return <PhoneLayout page={page} directory={<Sidebar page={page}/>}/>;
  const s = page.snapshot;
  const immersive = s.immersive && !s.settings;
  const current = immersive ? "applications" : page.selection;
  const center = current === "settings" || current === "applications";
  const directory = s.sidebar && !immersive;
  const inspector = !immersive && s.inspector;
  const chat = !immersive && (!center || !inspector && s.companion);
  const companion = center && chat;
  const sideCount = Number(directory) + Number(inspector || companion);
  const limit = Math.max(220, Math.floor((page.width - 360) / Math.max(1, sideCount)) - 6);
  const size = edge => Math.round(Math.min(limit, page.width * .6, page.widths[edge]));
  const divider = (edge,visible) => <Divider page={page} edge={edge} visible={visible} limit={limit} width={size(edge)}/>;
  return <>
    <main>
      {directory && <div style={{width:size("left")}}><Sidebar page={page}/></div>}
      {divider("left",directory)}
      {center && <section className="center">
        {!immersive && <TabBar page={page}/>}
        {current === "settings" ? <SettingsPane snapshot={s}/> :
          <div className="content" data-pinory-view={immersive ? current : "applications-content"}/>}
      </section>}
      {divider("middle",companion)}
      {chat && <section data-pinory-view={companion ? "conversation-content" : "conversation"}
        style={companion ? {width:size("middle")} : {flex:1}}/>}
      {divider("right",inspector)}
      {inspector && <aside data-pinory-view="inspector" style={{width:size("right")}}/>}
    </main>
    {!immersive && s.standalone && <Navigation page={page} current={current}/>}
  </>;
}

new Workbench().start(Layout);
