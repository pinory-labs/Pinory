const p=window.pinory, nav=document.querySelector("nav"), view=document.querySelector("section");
function show(id) {
  if (p.sessions.directory()) p.sessions.release();
  view.hidden=!id;
  nav.hidden=!!id;
  if (id) view.dataset.pinoryView=id;
  else delete view.dataset.pinoryView;
}
function card(title,group,open,image) {
  const button=document.createElement("button"), label=document.createElement("small");
  if (image) { const icon=new Image(); icon.src=image; icon.alt=""; button.append(icon); }
  label.textContent=p.t(group);
  button.append(label,document.createTextNode(title));
  button.onclick=open;
  return button;
}
let previous;
function render(s,event) {
  if (event?.type==="operation") return;
  const project=s.projects.find(item=>item.active);
  document.querySelector("strong").textContent=project?.name??p.t("name");
  document.querySelector("#settings").textContent=p.t("settings");
  document.querySelector("#home").textContent=p.t("home");
  const directory=s.directory;
  const owner=s.agents.find(agent=>agent.id===directory?.owner);
  if (owner) nav.replaceChildren(
    card(owner.name,"new",()=>p.sessions.create(owner.id)),
    ...(directory.previous ? [card(p.t("previous"),"recent",p.sessions.previous)] : []),
    ...directory.items.map(item=>card(item.name,"recent",()=>p.sessions.open(owner.id,item.id))),
    ...(directory.more ? [card(p.t("more"),"recent",p.sessions.more)] : []),
    ...(directory.failed ? [card(p.t("retry"),"recent",()=>p.sessions.browse(owner.id))] : [])
  );
  else nav.replaceChildren(
    card(p.t("directory"),"project",()=>show("directory")),
    card(p.t("conversation"),"agents",()=>show("conversation")),
    card(p.t("inspector"),"project",()=>{ p.views.show("inspector"); show("inspector"); }),
    ...s.panels.map(panel=>card(panel.name,"inspector",()=>{ p.panels.select(panel.id); show("inspector"); })),
    ...s.agents.map(agent=>card(agent.name,"agents",()=>agent.invitation||agent.detached
      ? p.agents.select(agent.id) : p.sessions.browse(agent.id))),
    ...s.apps.map(app=>card(app.name,"apps",()=>{ p.apps.open(app.id); if (s.tabs.some(t=>t.app===app.id)) show("applications"); },p.image(`icon:${app.id}`))),
    ...s.sessions.slice(0,6).map(session=>card(session.name,"recent",()=>p.sessions.select(session.id))),
    ...s.models.map(model=>card(model.name,"models",()=>p.models.select(model.id)))
  );
  if (event?.type==="show") show(event.id);
  if (s.settings) show("settings");
  else if (previous?.settings) show();
  else if (s.inspector && !previous?.inspector) show("inspector");
  else if (s.tabs.length> (previous?.tabs.length??0) || s.preview&&!previous?.preview) show("applications");
  else if (view.dataset.pinoryView==="applications"&&!s.tabs.length&&!s.preview || view.dataset.pinoryView==="inspector"&&!s.inspector) show();
  previous=s;
}
document.querySelector("#home").onclick=()=>p.snapshot().settings?p.views.close("settings"):show();
document.querySelector("#settings").onclick=()=>p.settings.open("appearance");
p.subscribe(render);
render(p.snapshot());
p.ready();
