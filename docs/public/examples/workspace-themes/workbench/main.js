const p=window.pinory;
let page="conversation", previous;
function render(s,event) {
  const active=s.tabs.find(tab=>tab.active)?.id;
  if (event?.type==="show") page=event.id;
  if (active && active!==previous?.tabs.find(tab=>tab.active)?.id || s.preview && !previous?.preview) page="applications";
  if (s.settings) page="settings";
  if (!s.settings && page==="settings" || !s.inspector && page==="inspector" || !s.tabs.length && !s.preview && page==="applications") page="conversation";
  if (s.inspector && !previous?.inspector && !s.settings) page="inspector";
  previous=s;
  document.querySelector("strong").textContent=s.projects.find(project=>project.active)?.name;
  const sidebar=document.querySelector("aside");
  sidebar.hidden=s.narrow || page==="settings";
  if (!sidebar.hidden && page==="directory") page="conversation";
  sidebar.toggleAttribute("data-pinory-view",!sidebar.hidden);
  if (!sidebar.hidden) sidebar.dataset.pinoryView="directory";
  document.querySelector("section").dataset.pinoryView=page;
  const pages=["directory","conversation",...(s.tabs.length || s.preview?["applications"]:[]),"inspector","settings"];
  document.querySelector("nav").replaceChildren(...pages.map(id=>{
    const button=document.createElement("button");
    button.textContent=p.t(id);
    button.setAttribute("aria-pressed",String(page===id));
    button.onclick=()=>{
      if (id==="settings") return p.settings.open("appearance");
      if (s.settings) p.views.close("settings");
      else if (id==="inspector" && !s.inspector) p.views.show(id);
      page=id;
      if (!s.settings) render(s);
    };
    return button;
  }));
}
p.subscribe(render);
render(p.snapshot());
p.ready();
