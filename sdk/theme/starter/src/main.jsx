import { MessageCircle, PanelRight, PanelsTopLeft, Settings } from "lucide-react";
import { sdk } from "@pinory/theme-ui";
import { AppRail, PhoneLayout, ShortcutButton, WorkspacePages } from "@pinory/theme-ui";
import "@pinory/theme-ui/style.css";
import "./style.css";

function Desk({ page }) {
  const s = page.snapshot;
  if (s.narrow || s.immersive) return <PhoneLayout page={page}/>;
  const current = page.page;
  return <>
    <nav className="workbench-toolbar" aria-label={sdk.t("web-app-navigation")}>
      <ShortcutButton name={sdk.t("conversations")} icon={<MessageCircle/>}
        aria-pressed={current === "conversation"} onClick={() => page.select("conversation")}/>
      {page.content && <ShortcutButton name={sdk.t("applications")} icon={<PanelsTopLeft/>}
        aria-pressed={current === "applications"} onClick={() => page.select("applications")}/>}
      <AppRail snapshot={s} current={current}/>
      <ShortcutButton name={sdk.t("settings")} icon={<Settings/>} aria-pressed={current === "settings"}
        onClick={() => s.settings ? page.select("settings") : sdk.settings.open("appearance")}/>
      {s.inspectorAvailable && <ShortcutButton name={sdk.t("auxiliary")} icon={<PanelRight/>}
        aria-expanded={s.inspector} onClick={() => s.inspector ? sdk.views.close("inspector") : sdk.views.show("inspector")}/>}
    </nav>
    <main>
      <aside data-pinory-view="directory"/>
      <section className="content" data-pinory-view={current === "conversation" ? "conversation-content" : current}/>
      {s.inspector && <aside data-pinory-view="inspector"/>}
    </main>
  </>;
}

new WorkspacePages().start(Desk);
