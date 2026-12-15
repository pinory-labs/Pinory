import { useEffect,useState } from "react";
import type { AuthStatus } from "../../shared/identity";
export type ManagedBrand={name:string;logo?:string;icon?:string;touch?:string;help?:string;color:string};
export function useManagedBrand(status:AuthStatus){
  const [brand,set]=useState<ManagedBrand>();
  const revision=status.managedAccess?.brandRevision;
  useEffect(()=>{
    if(!revision)return;
    const controller=new AbortController(),root=document.documentElement;
    const title=document.title,accent=root.style.getPropertyValue("--ui-accent");
    const icons=Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="icon"],link[rel="apple-touch-icon"]')).map(el=>({el,href:el.href,type:el.type}));
    void fetch("/api/delivery/brand",{signal:controller.signal}).then(r=>r.ok?r.json():undefined).then((profile:ManagedBrand|undefined)=>{
      if(!profile||controller.signal.aborted)return;
      set(profile);document.title=profile.name;root.style.setProperty("--ui-accent",profile.color);
      for(const {el} of icons){
        const url=(el.rel==="icon"?profile.icon:profile.touch)||profile.logo;
        if(url){el.href=url;el.type="image/png";}
      }
    }).catch(()=>{});
    return ()=>{controller.abort();document.title=title;root.style.setProperty("--ui-accent",accent);
      for(const {el,href,type} of icons){el.href=href;el.type=type;}};
  },[revision]);
  return brand;
}
