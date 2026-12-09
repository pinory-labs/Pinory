import { parse, serialize } from 'parse5';
import { parse as parseCss, walk, generate } from 'css-tree';
import parseSrcset from 'parse-srcset';

// A site is mounted under a lease, not at the Pinory server root. Scope static
// URL tokens using their own document's URL; never rewrite script or prose.
function mountUrl(value, base, prefix) {
  const trimmed = value.trim();
  if (!trimmed || /^(?:#|\/\/|[a-z][\w+.-]*:)/i.test(trimmed)) return value;
  const url = new URL(trimmed,base);
  if (url.origin !== base.origin) return url.href;
  if (!trimmed.startsWith('/') && new URL(trimmed,new URL(prefix+base.pathname.slice(1),base)).pathname === prefix+url.pathname.slice(1)) return value;
  return prefix + url.pathname.slice(1) + url.search + url.hash;
}
function stylesheet(source, context, rewrite) {
  let changed = false;
  const ast = parseCss(source, {context, parseCustomProperty:true});
  const replace = node => {const next = rewrite(node.value); if(next !== node.value){node.value=next;changed=true;}};
  walk(ast,node=>{
    if(node.type==='Url') replace(node);
    else if(node.type==='Atrule' && node.name.toLowerCase()==='import' && node.prelude?.children.first?.type==='String') replace(node.prelude.children.first);
  });
  return changed ? generate(ast) : source;
}
const urlAttrs = new Set(['href','src','poster','action','formaction','cite','background']);
export function mountSiteDocument(source, mime, resource, prefix) {
  const base = new URL('https://preview.invalid/'+resource);
  return transformDocument(source,mime,value=>mountUrl(value,base,prefix),false,value=>mountUrl(value,base,prefix));
}

// Ordinary documents describe individual assets. Navigation, forms and script
// text never register additional filesystem references.
const assetAttributes = {
  img:['src'], source:['src'], audio:['src'], video:['src','poster'],
  track:['src'], script:['src'], image:['href'], use:['href'],
};
export function transformDocument(source, mime, rewrite, assetsOnly=true, link) {
  if(mime==='text/css') return stylesheet(source,'stylesheet',rewrite);
  const document=parse(source);
  let changed=false, navigation=false;
  function visit(node){
    for(const attr of node.attrs??[]){
      const original=attr.value;
      const sheet=node.tagName==='link' && node.attrs.some(a=>a.name==='rel' && /(?:^|\s)(?:stylesheet|icon|preload|modulepreload)(?:\s|$)/i.test(a.value));
      if(link && (node.tagName==='a'||node.tagName==='area') && attr.name==='href' &&
          !node.attrs.some(a=>a.name==='download') && /^(?![#?]|\/\/|[a-z][\w+.-]*:).+/i.test(original.trim())) {
        attr.value=link(original);
        if(!assetsOnly || attr.value!==original && attr.value.includes('/links/'))navigation=true;
      } else if(urlAttrs.has(attr.name) && (!assetsOnly || assetAttributes[node.tagName]?.includes?.(attr.name) || sheet && attr.name==='href')) attr.value=rewrite(original);
      else if(attr.name==='style') attr.value=stylesheet(original,'declarationList',rewrite);
      else if(attr.name==='srcset'||attr.name==='imagesrcset'){
        const items=parseSrcset(original);
        const urls=items.map(item=>rewrite(item.url));
        if(items.some((item,i)=>urls[i]!==item.url)) attr.value=items.map((item,i)=>[urls[i],...['w','h','d'].filter(k=>item[k]!==undefined).map(k=>String(item[k])+(k==='d'?'x':k))].join(' ')).join(', ');
      }
      changed ||= attr.value!==original;
    }
    for(const child of node.childNodes??[]){
      if(node.tagName==='style' && child.nodeName==='#text'){
        const next=stylesheet(child.value,'stylesheet',rewrite);changed ||= next!==child.value;child.value=next;
      } else visit(child);
    }
    if(node.content)visit(node.content);
  }
  visit(document);
  if(navigation){
    const head=document.childNodes.find(n=>n.tagName==='html')?.childNodes.find(n=>n.tagName==='head');
    if(head){
      const script={nodeName:'script',tagName:'script',namespaceURI:'http://www.w3.org/1999/xhtml',attrs:[],childNodes:[],parentNode:head};
      script.childNodes.push({nodeName:'#text',value:navigationBridge,parentNode:script});
      head.childNodes.unshift(script);changed=true;
    }
  }
  return changed?serialize(document):source;
}

// Only cooperating renderers intercept navigation. The parent validates the
// sender, browser activation and lease; this untrusted script grants no access.
const navigationBridge = `if(window.name==="pinory-html-preview")window.addEventListener("click",e=>{
  if(!e.isTrusted||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  const a=e.target.closest?.("a[href],area[href]");
  if(!a||a.hasAttribute("download")||a.getAttribute("href").trim().startsWith("#"))return;
  const u=new URL(a.getAttribute("href"),location.href),p=location.pathname.split("/").slice(0,5).join("/")+"/";
  if(!p||u.origin!==location.origin||!u.pathname.startsWith(p))return;
  e.preventDefault();parent.postMessage({type:"pinory/document-link",url:u.href},"*");
});`;
