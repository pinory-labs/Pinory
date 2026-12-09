/** Opt in before setting the iframe src. Never send a read URL back to the
 * displayed page. Changing pages replaces the child document, not the App. */
export function enableHtmlPreviewNavigation(frame, entry, onHistory) {
  const initial=new URL(entry);
  const prefix=initial.pathname.match(/^\/api\/apps\/preview-resource\/[^/]+\//)?.[0];
  const history=[initial.href];
  let cursor=0, request=0;
  frame.name="pinory-html-preview";
  const notify=()=>onHistory({back:cursor>0,forward:cursor<history.length-1});
  const show=()=>{frame.src=history[cursor];notify();};
  function permitted(url) {
    return prefix && url.origin===initial.origin && url.pathname.startsWith(prefix);
  }
  const follow=async event=>{
    if(event.source!==frame.contentWindow || event.data?.type!=="pinory/document-link" ||
       !navigator.userActivation?.isActive || document.activeElement!==frame || typeof event.data.url!=="string")return;
    const sequence=++request;
    let target=new URL(event.data.url);
    if(!permitted(target))return;
    const ticket=/^links\/([A-Za-z0-9_-]{43})$/.exec(target.pathname.slice(prefix.length));
    if(ticket){
      const broker=new URL(location.href);
      broker.search=new URLSearchParams({follow:ticket[1]}).toString();
      const result=await fetch(broker,{credentials:"omit",referrerPolicy:"no-referrer"});
      if(!result.ok)throw new Error("Document link unavailable");
      const next=new URL((await result.json()).url,initial);
      if(!permitted(next))return;
      next.search=target.search;next.hash=target.hash;target=next;
    }
    if(sequence!==request)return;
    history.splice(cursor+1);history.push(target.href);cursor++;
    if(history.length>128){history.shift();cursor--;}
    show();
  };
  const listener=event=>{void follow(event).catch(()=>{if(frame.isConnected)onHistory({back:cursor>0,forward:cursor<history.length-1,error:true});});};
  window.addEventListener("message",listener);
  return {
    back(){if(cursor>0){request++;cursor--;show();}},
    forward(){if(cursor<history.length-1){request++;cursor++;show();}},
    dispose(){request++;window.removeEventListener("message",listener);},
  };
}
