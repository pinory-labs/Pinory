import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppIcon, sdk } from "@pinory/theme-ui";

const arrows={ ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] };
const clamp=(value,max)=>Math.max(0,Math.min(value,max));

class ShortcutGrid {
  cells=new Map();
  occupied=new Set();
  constructor(area, ids, saved, size, gap) {
    this.area=area;
    this.gap=gap;
    this.width=84;
    this.height=size+24;
    this.dx=this.width+gap;
    this.dy=this.height+gap;
    this.rows=Math.max(1,Math.floor((area.height+gap)/this.dy));
    this.cols=Math.max(1,Math.floor((area.width+gap)/this.dx));
    // Claim saved positions before filling gaps. A narrower viewport never rewrites the saved layout.
    for (const id of ids) {
      const cell=saved?.[id];
      if (!Number.isSafeInteger(cell?.x) || !Number.isSafeInteger(cell.y) ||
          cell.x<0 || cell.y<0 || cell.x>=this.cols || cell.y>=this.rows) continue;
      if (this.free(cell)) this.place(id,cell);
    }
    let index=0;
    for (const id of ids) {
      if (this.cells.has(id)) continue;
      let cell;
      do {
        cell={x:Math.floor(index/this.rows),y:index%this.rows};
        index++;
      } while (!this.free(cell));
      this.place(id,cell);
      this.cols=Math.max(this.cols,cell.x+1);
    }
  }
  place(id,cell) {
    this.cells.set(id,cell);
    this.occupied.add(cell.x*this.rows+cell.y);
  }
  free({x,y},scroll=0) {
    if (this.occupied.has(x*this.rows+y)) return false;
    const left=x*this.dx-scroll, top=y*this.dy;
    return this.area.regions.every(r=>left+this.dx<=r.left || left>=r.right+this.gap ||
      top+this.dy<=r.top || top>=r.bottom+this.gap);
  }
  target(origin,x,y,scroll) {
    const cell={x:clamp(x,this.cols-1),y:clamp(y,this.rows-1)};
    return this.free(cell,scroll) && this.free(cell) ? cell : origin;
  }
}

// During a gesture only the dragged element moves. Persist a single layout on release.
class ShortcutMove {
  constructor(grid,id,button,pointer) {
    this.grid=grid;
    this.id=id;
    this.button=button;
    this.viewport=button.parentElement;
    this.origin=this.target=this.result=grid.cells.get(id);
    if (pointer) {
      this.pointer=pointer.pointerId;
      this.start={x:pointer.clientX,y:pointer.clientY,scroll:this.viewport.scrollLeft};
      this.bounds=this.viewport.getBoundingClientRect();
      button.setPointerCapture(this.pointer);
    }
  }
  preview(x,y) {
    const {grid,origin,button,viewport}=this;
    this.target={x:clamp(x,grid.cols-1),y:clamp(y,grid.rows-1)};
    this.result=grid.target(origin,this.target.x,this.target.y,viewport.scrollLeft);
    this.moved=true;
    button.dataset.moving="true";
    button.style.translate=`${(this.result.x-origin.x)*grid.dx}px ${(this.result.y-origin.y)*grid.dy}px`;
  }
  pointerMove(event) {
    const {start,viewport,bounds,grid,origin}=this;
    const dx=event.clientX-start.x, dy=event.clientY-start.y;
    if (!this.moved && Math.hypot(dx,dy)<6) return;
    viewport.scrollLeft+=event.clientX>bounds.right-24 ? 16 : event.clientX<bounds.left+24 ? -16 : 0;
    this.preview(origin.x+Math.round((dx+viewport.scrollLeft-start.scroll)/grid.dx),origin.y+Math.round(dy/grid.dy));
  }
  step([x,y],fast) {
    const by=fast ? 4 : 1;
    this.preview(this.target.x+x*by,this.target.y+y*by);
    this.button.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  end(save) {
    this.button.style.removeProperty("translate");
    delete this.button.dataset.moving;
    if (!save || this.origin===this.result || !sdk.snapshot().writable) return;
    const positions=Object.fromEntries(this.grid.cells);
    positions[this.id]=this.result;
    sdk.state.set("shortcut-positions",positions);
  }
}

function useGrid(page) {
  const ref=useRef(null);
  const [area,resize]=useState(null);
  useLayoutEffect(()=>{
    const viewport=ref.current;
    const widgets=[...viewport.parentElement.querySelectorAll("#agents")];
    const measure=()=>{
      const bounds=viewport.getBoundingClientRect();
      const regions=widgets.filter(widget=>widget.offsetWidth).map(widget=>{
        const r=widget.getBoundingClientRect();
        return {left:r.left-bounds.left,right:r.right-bounds.left,top:r.top-bounds.top,bottom:r.bottom-bounds.top};
      });
      resize({width:viewport.clientWidth,height:viewport.clientHeight,regions});
    };
    const observer=new ResizeObserver(measure);
    for (const node of [viewport,...widgets]) observer.observe(node);
    measure();
    return ()=>observer.disconnect();
  },[]);
  const options=page.snapshot.preferences.layout?.wide;
  const size=({large:52,compact:32})[options?.["icon-size"]] ?? 42;
  const gap=options?.["icon-spacing"]==="dense"?4:9;
  const apps=page.snapshot.apps.filter(app=>app.pinned);
  const ids=JSON.stringify(apps.map(app=>app.id));
  const saved=JSON.stringify(sdk.state.get("shortcut-positions") ?? {});
  const grid=useMemo(()=>area && new ShortcutGrid(area,JSON.parse(ids),JSON.parse(saved),size,gap),
    [area,ids,saved,size,gap]);
  return {ref,apps,grid,size};
}

export function Shortcuts({ page }) {
  const {ref,apps,grid,size}=useGrid(page);
  const edit=useRef(null);
  const suppress=useRef(false);
  const finish=save=>{
    const action=edit.current;
    if (!action) return;
    edit.current=null;
    suppress.current=action.pointer!==undefined && action.moved;
    action.end(save);
  };
  useLayoutEffect(()=>()=>{
    if (edit.current?.grid===grid) finish(false);
  },[grid,page.snapshot.writable]);
  const pointer=(event,save)=>{
    if (edit.current?.pointer!==event.pointerId) return;
    if (save) edit.current.pointerMove(event);
    finish(save);
  };
  const keyboard=(e,id)=>{
    if (!page.snapshot.writable || edit.current?.pointer!==undefined) return;
    const direction=arrows[e.key];
    if (direction && (e.altKey || edit.current)) {
      edit.current ??= new ShortcutMove(grid,id,e.currentTarget);
      edit.current.step(direction,e.shiftKey);
    } else if (edit.current && (e.key==="Escape" || e.key==="Enter")) {
      finish(e.key==="Enter");
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return <div id="icons" ref={ref} style={{"--size":`${size}px`}} role="group"
    aria-label={sdk.t("desktop-shortcuts")} aria-description={sdk.t("move-icons")}>
    {grid && apps.map(app=>{
      const {x,y}=grid.cells.get(app.id);
      return <button key={app.id} title={app.name} disabled={app.loading}
        style={{left:x*grid.dx,top:y*grid.dy,width:grid.width,height:grid.height}}
        onClick={e=>{ if (!suppress.current || !e.detail) page.launch(app); suppress.current=false; }}
        onPointerDown={e=>{
          if (!e.isPrimary || e.button) return;
          finish(false);
          suppress.current=false;
          if (page.snapshot.writable) edit.current=new ShortcutMove(grid,app.id,e.currentTarget,e);
        }}
        onPointerMove={e=>{ if (edit.current?.pointer===e.pointerId) edit.current.pointerMove(e); }}
        onPointerUp={e=>pointer(e,true)} onPointerCancel={e=>pointer(e,false)}
        onLostPointerCapture={e=>pointer(e,false)}
        onKeyDown={e=>keyboard(e,app.id)}
        onBlur={()=>{ if (edit.current?.pointer===undefined) finish(false); }}>
        <AppIcon id={app.id}/><span>{app.name}</span>
      </button>;
    })}
  </div>;
}
