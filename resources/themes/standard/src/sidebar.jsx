import { AgentNavigation, AppsLauncher, ConversationList, DirectoryBrand, SidebarDivider, WorkspaceSidebar,
  directoryControls, sdk, useDirectoryMenus } from "@pinory/theme-ui";
import "./sidebar.css";

export function Sidebar({ page }) {
  const s = page.snapshot;
  const data = s.directoryControls;
  if (!data) return <div data-pinory-view="directory" data-pinory-layer="2" style={{height:"100%"}}/>;
  return <Directory page={page} data={data}/>;
}
function Directory({ page, data }) {
  const s = page.snapshot;
  const settings = useDirectoryMenus(data.menu);
  const { text, sidebar, agents, conversations, apps } = directoryControls(s);
  const share = page.sessionShare ?? 50;

  return <div className="theme-directory" data-narrow={s.narrow} data-standalone={s.standalone} data-compact={data.compact}
    style={{ "--directory-session-track": `${share}fr`, "--directory-app-track": `${100 - share}fr` }}>
    <WorkspaceSidebar {...sidebar} onSettingsNav={element => { settings.current = element; }}
      logo={<DirectoryBrand/>}
      pages={sidebar.pages.map(item => ({...item, open: () => { if (settings.current) settings.current.open = false; item.open(); }}))}
      guide={dismiss => <button type="button" onClick={() => { dismiss(); sdk.system.homeScreen(); }}>{text("addToHomeScreen")}</button>}
      project={<section className="sidebar-section project-picker-section">
        <AgentNavigation {...agents}/>
        {data.menu && <div className="directory-menu-position" data-pinory-view="directory-menu" data-pinory-layer="3"/>}
      </section>}
      sessions={<>
        <ConversationList {...conversations} renderEditor={() => <div className="directory-session-position"
          data-pinory-view="directory-session-editor" data-pinory-layer="3"/>}/>
        {apps.expanded && <SidebarDivider label={text("sessionList")} share={share}
          onResize={value => { page.sessionShare = value; page.invalidate(); }}/>}
      </>}
      apps={<AppsLauncher {...apps}/>}/>
  </div>;
}
