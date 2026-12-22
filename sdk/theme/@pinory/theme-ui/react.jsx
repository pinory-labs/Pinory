import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { AppWindow } from "lucide-react";

// This module runs inside the theme and uses only the public SDK.
export const sdk = window.pinory;

export function AppIcon({ id }) {
  const url = useSyncExternalStore(sdk.subscribe, () => sdk.image(`icon:${id}`));
  return url ? <img src={url} alt="" draggable={false}/> : <AppWindow aria-hidden/>;
}

export function SettingsPane({ snapshot, layer }) {
  const nav = useRef(null);
  const { settingsNavigation: navigation } = snapshot;
  const label = (key, fallback) => {
    const text = sdk.t(key);
    return text === key ? fallback : text;
  };
  useLayoutEffect(() => {
    nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block:"nearest", inline:"nearest" });
  }, [snapshot.settings, snapshot.language]);
  return <section className="theme-settings">
    {navigation && <nav ref={nav} aria-label={label("settings-navigation", navigation.label)}>
      {navigation.pages.map(page => {
        const { id, active, dirty, pending } = page;
        return <button type="button" key={id} aria-current={active ? "page" : undefined}
          disabled={navigation.busy} onClick={() => { if (!active) sdk.settings.open(id); }}>
          {label(`settings-${id.toLowerCase()}`, page.label)}
          {dirty && <span aria-label={label("settings-unsaved", navigation.unsaved)} className="unsaved"/>}
          {!!pending && <span className="pending">{pending}</span>}
        </button>;
      })}
    </nav>}
    <div className="theme-settings-content" data-pinory-view="settings-content" data-pinory-layer={layer}/>
  </section>;
}

// Keep navigation events ordered even if the renderer batches several SDK messages.
export class ThemePage {
  snapshot = sdk.snapshot();
  width = document.documentElement.offsetWidth;
  height = document.documentElement.offsetHeight;
  revision = 0;
  listeners = new Set();
  root = undefined;
  viewport = undefined;
  unsubscribe = undefined;
  version = () => this.revision;
  invalidate = () => {
    this.revision++;
    for (const notify of [...this.listeners]) notify();
  };
  subscribe = notify => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };
  start(View) {
    this.dispose();
    const element = document.getElementById("root");
    if (!element) throw new Error("Theme root #root was not found");
    this.snapshot = sdk.snapshot();
    this.width = document.documentElement.offsetWidth;
    this.height = document.documentElement.offsetHeight;
    const update = (snapshot, event) => {
      if (event.type === "image" || event.type === "operation") return;
      const previous = this.snapshot;
      this.snapshot = snapshot;
      this.sync?.(event, previous);
      this.invalidate();
    };
    update(this.snapshot, { type: "init" });
    this.unsubscribe = sdk.subscribe(update);
    this.viewport = new ResizeObserver(() => {
      const { offsetWidth: width, offsetHeight: height } = document.documentElement;
      if (this.width === width && this.height === height) return;
      this.width = width;
      this.height = height;
      update(sdk.snapshot(), { type: "resize" });
    });
    this.viewport.observe(document.documentElement);
    const page = this;
    function Root() {
      useSyncExternalStore(page.subscribe, page.version);
      useLayoutEffect(() => { sdk.ready(); }, []);
      return <View page={page}/>;
    }
    this.root = createRoot(element);
    this.root.render(<Root/>);
    return this;
  }
  dispose() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.viewport?.disconnect();
    this.viewport = undefined;
    this.root?.unmount();
    this.root = undefined;
    this.listeners.clear();
  }
}
