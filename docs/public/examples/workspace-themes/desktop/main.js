const p=window.pinory, left=document.querySelector("#left"), right=document.querySelector("#right");
const divider=document.querySelector("input"), area=document.querySelector("main");
let selected="conversation", previous, dragging=false;
function position(value) {
  divider.value=String(value);
  area.style.setProperty("--divider",`${divider.value}%`);
}
divider.onpointerdown=e=>{
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  dragging=true;
};
divider.onpointermove=e=>{
  if (!dragging) return;
  const r=area.getBoundingClientRect();
  position(Math.round((e.clientX-r.x)*100/r.width));
};
divider.oninput=()=>position(divider.value);
divider.onchange=()=>p.state.set("divider",Number(divider.value));
divider.onlostpointercapture=()=>{ dragging=false; divider.onchange(); };
function render(s,event) {
  if (!dragging) position(s.state.divider??38);
  divider.setAttribute("aria-label",p.t("divider"));
  if (event?.type==="show") selected=event.id;
  if (s.settings) selected="settings";
  else if (s.inspector&&!previous?.inspector) selected="inspector";
  else if (s.tabs.length>(previous?.tabs.length??0) || s.preview&&!previous?.preview) selected="applications";
  const pages=["directory","conversation",...s.tabs.length||s.preview?["applications"]:[],"inspector","settings"];
  if (!pages.includes(selected) || selected==="settings"&&!s.settings || selected==="inspector"&&!s.inspector) selected="conversation";
  left.hidden=divider.hidden=s.narrow||selected==="settings";
  left.dataset.pinoryView=selected==="conversation"?"directory":"conversation";
  right.dataset.pinoryView=selected;
  document.querySelector("nav").replaceChildren(...pages.map(id=>{
    const button=document.createElement("button");
    button.textContent=p.t(id);
    button.setAttribute("aria-pressed",String(id===selected));
    button.onclick=()=>{
      if (id==="settings") return p.settings.open("appearance");
      selected=id;
      if (s.settings) return p.views.close("settings");
      if (id==="inspector"&&!s.inspector) return p.views.show(id);
      render(s);
    };
    return button;
  }));
  previous=s;
}
p.subscribe(render);
render(p.snapshot());
p.ready();
