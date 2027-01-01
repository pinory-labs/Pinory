import { Menu, MessageCircle, PanelRight, PanelsTopLeft, Settings, X } from "lucide-react";
import { sdk } from "@pinory/theme-ui";
import { AppRail, PhoneLayout, ShortcutButton } from "@pinory/theme-ui";
import { Sidebar } from "./sidebar.jsx";

function PhoneBar({page,current}) {
  const s=page.snapshot;
  const app=current==="applications";
  return <nav className="workbench-toolbar" data-standalone={s.standalone || undefined} aria-label={sdk.t("web-app-navigation")}>
    <ShortcutButton id="directory" icon={<Menu/>} name={sdk.t("conversation-list")} aria-expanded={s.sidebar}
      aria-label={sdk.t("open-conversations")}
      onClick={()=>s.sidebar ? sdk.views.close("directory") : sdk.views.show("directory")}/>
    <AppRail snapshot={s} current={current} minItemWidth={52}>
      {s.hasPreviews && <ShortcutButton id="applications" name={sdk.t("applications")} icon={<PanelsTopLeft/>}
        aria-pressed={app && s.preview} onClick={()=>page.select("applications")}/>}
    </AppRail>
    {current==="conversation"
      ? <ShortcutButton id="settings" name={sdk.t("settings")} icon={<Settings/>}
          onClick={()=>s.settings ? page.select("settings") : sdk.settings.open()}/>
      : <ShortcutButton id="close" name={sdk.t("close")} icon={<X/>} onClick={()=>sdk.views.close(current)}/>}
    {app && <ShortcutButton id="conversation" name={sdk.t("current-conversation")} icon={<MessageCircle/>}
      aria-expanded={s.companion} onClick={()=>s.companion ? sdk.views.close("conversation") : sdk.views.show("conversation")}/>}
    {app && !s.standalone && (s.inspectorAvailable || s.inspector) && <ShortcutButton id="toolbar-inspector" icon={<PanelRight/>}
      name={sdk.t("auxiliary")} aria-label={sdk.t(s.inspector ? "hide-right-panel" : "show-right-panel")}
      aria-expanded={s.inspector} onClick={()=>s.inspector ? sdk.views.close("inspector") : sdk.views.show("inspector")}/>}
  </nav>;
}

export function Phone({page}) {
  return <PhoneLayout page={page} navigation={PhoneBar} chatDrawer directory={<Sidebar page={page}/>}/>;
}
