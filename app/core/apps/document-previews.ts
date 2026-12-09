import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { siteEntryPath } from "../../../resources/extension-runtime/site-reference.ts";
import { isolatedProjectMount } from "../../shared/execution-mode.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { appPreviewsFile } from "../../shared/file-associations.ts";
import { contentType, HttpError } from "../../../resources/extension-runtime/http.ts";
import { serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { resolveExtensionPanelAsset, resolveExtensionPanelEntry } from "../extension-assets.ts";
import { agentDir } from "../paths.ts";
import { readProjectSecuritySettings } from "../project-store.ts";
import { projectUploadFolder } from "../project-file-upload.ts";
import { getSecurityRuntime } from "../security/runtime.ts";
import type { AuthorizationResult } from "../security/types.ts";
import { pathKey } from "../path-utils.ts";
import { AppUnavailable, closeAppConnection, getAppConnection, getViewLease, openPreviewLease } from "./service.ts";

const tokens = new Map<string, { grant: PreviewGrant; renderer: boolean }>();
const capability = () => randomBytes(32).toString("base64url");
const prefix = (token: string) => `/api/apps/preview-resource/${token}/`;
const encodePath = (path: string) => path.split(sep).map(encodeURIComponent).join("/");
const inside = (root: string, path: string) => { const child = relative(root, path); return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep); };
const blocked = (path: string) => path.split(/[\\/]/).some(s => s.toLowerCase() === ".pi" || s.toLowerCase() === ".git");
const privateAsset = (parts:string[]) => parts.some(s=>s.startsWith(".") || s.toLowerCase()==="node_modules");
const mediaType = (path: string) => contentType(path).split(";")[0]!;
// A normal HTML document can describe presentation assets, not publish a
// directory. Only mint URLs for static references actually seen in its markup/CSS.
class DocumentAssets {
  private paths = new Map<string,string>();
  private urls = new Map<string,string>();
  private links = new Map<string,string>();
  private linkIds = new Map<string,string>();
  readonly projectBound:boolean;
  readonly project:string;
  constructor(project:string, entry:string) { this.project=project; this.projectBound=inside(project,entry); }
  register(from:string, value:string, prefix:string, navigation=false) {
    const ref=value.trim();
    if (!ref || /^(?:#|\/\/|[a-z][\w+.-]*:)/i.test(ref)) return value;
    const unavailable=prefix+"unavailable/";
    if (ref.startsWith("/") || ref.includes("\\")) return unavailable;
    const match=/^([^?#]+)([?#].*)?$/.exec(ref);
    if(!match)return unavailable;
    let decoded:string;
    try { decoded=decodeURIComponent(match[1]!); } catch { return unavailable; }
    if(/[:\\\x00-\x1f]/.test(decoded) || decoded.startsWith("/"))return unavailable;
    const path=resolve(dirname(from),decoded,...(navigation && decoded.endsWith("/") ? ["index.html"] : []));
    if(navigation && mediaType(path)!=="text/html")return value;
    if(this.projectBound && !inside(this.project,path) || privateAsset((this.projectBound?relative(this.project,path):path).split(sep)) ||
       inside(resolve(this.project,projectUploadFolder),path) || !navigation && !/^(?:image\/|audio\/|video\/|font\/|text\/(?:css|javascript)$)/.test(mediaType(path))) return unavailable;
    if(navigation) {
      let id=this.linkIds.get(path);
      if(!id) {
        if(this.links.size>=4096)return unavailable;
        id=capability();this.links.set(id,path);this.linkIds.set(path,id);
      }
      return prefix+"links/"+id+(match[2]??"");
    }
    return this.readUrl(path,prefix)+(match[2]??"");
  }
  private readUrl(path:string,prefix:string) {
    let key=this.urls.get(path);
    if(!key){
      if(this.paths.size>=4096)return prefix+"unavailable/";
      key=capability();this.paths.set(key,path);this.urls.set(path,key);
    }
    return prefix+"assets/"+key;
  }
  follow(id:string,prefix:string) {
    const path=this.links.get(id);
    if(!path)throw new HttpError(404, "Unknown document link");
    return this.readUrl(path,prefix);
  }
  lookup(parts:string[]) { return parts.length===2 && parts[0]==="assets" ? this.paths.get(parts[1]!) : undefined; }
}
function declaredSiteRoot(project:string, entry:string, declared:unknown) {
  const within = siteEntryPath(declared);
  const root = within.split("/").reduce(dir => dirname(dir), entry);
  if (relative(root,entry).split(sep).join("/") !== within || dirname(root)===root || pathKey(root)===pathKey(homedir()) ||
      pathKey(root)!==pathKey(project) && inside(root,project)) throw new HttpError(400, "Invalid site directory");
  assertEnvironment(project,root);
  return root;
}
export const previewOwner=(token:string)=>tokens.get(token)?.grant.ownerSessionId;
/** Only the renderer knows its own key. A link in the document is not a read URL. */
export function resolvePreviewLink(token:string,id:string,owner:string|undefined,findProject:(id:string)=>{path:string}|undefined) {
  const found=tokens.get(token);
  if(!found?.renderer || !found.grant.assets)throw new HttpError(404, "Preview unavailable");
  const grant=found.grant, view=getViewLease(grant.connection), project=findProject(view.projectId);
  if(owner!==view.ownerSessionId || !project || pathKey(project.path)!==pathKey(grant.project))throw new HttpError(404, "Preview unavailable");
  return found.grant.assets.follow(id,prefix(grant.fileKey));
}
type PreviewGrant = {
  connection: string; rendererKey: string; fileKey: string; project: string; entry: string; root: string;
  site: boolean; assets?:DocumentAssets; readers: ReturnType<typeof createExtensionAuthorizer>[];
  rules:Set<string>; ownerSessionId?:string; expiresAt?:number; expiry?:ReturnType<typeof setTimeout>;
};
function retainAuthorization(grant:PreviewGrant,result:AuthorizationResult) {
  for(const id of result.matchedRuleIds)grant.rules.add(id);
  for(const rule of result.snapshot.grants){
    if(!rule.expiresAt || !grant.rules.has(rule.id))continue;
    const expires=Date.parse(rule.expiresAt);
    if(!Number.isFinite(expires)||expires>=(grant.expiresAt??Infinity))continue;
    grant.expiresAt=expires;clearTimeout(grant.expiry);
    const expire=()=>{
      const remaining=expires-Date.now();
      if(remaining<=0){closeAppConnection(grant.connection);return;}
      grant.expiry=setTimeout(expire,Math.min(remaining,2_147_483_647));grant.expiry.unref();
    };
    expire();
  }
}
function assertEnvironment(project: string, target: string) {
  if (blocked(target) || !inside(project, target) && readProjectSecuritySettings(project).executionMode !== "host-unrestricted")
    throw new HttpError(400, "Document unavailable in this project");
}
type PreviewOptions={siteEntry?:unknown;sourceConnection?:unknown};
async function checkReaders(readers:PreviewGrant["readers"],projectDir:string,path:string,signal:AbortSignal) {
  const results:AuthorizationResult[]=[];
  for(const read of readers) results.push((await read({projectDir,source:"app",capability:"file-read",operation:"app.files.preview",resourceKind:"path",resource:path,signal})).result);
  return results;
}
export async function openDocumentPreview(projectDir: string, projectId: string, key: string, reference: string, signal?: AbortSignal, options:PreviewOptions={}) {
  if (!reference || reference.length > 4096 || reference.split(/[\\/]/).includes("..") || /^[a-z][\w+-]*:\/\//i.test(reference))
    throw new HttpError(400, "Invalid preview reference");
  const project = serverFilePath(projectDir, ".");
  if(readProjectSecuritySettings(project).executionMode!=="host-unrestricted"){
    if(reference.startsWith(isolatedProjectMount+"/")) reference=reference.slice(isolatedProjectMount.length+1);
    if(/^(?:[a-z]:|[/\\])/i.test(reference)) throw new HttpError(400, "Not a project file");
  }
  // Reject foreign paths before touching the host filesystem.
  if (/^(?:[a-z]:|\\\\)/i.test(reference) && process.platform !== "win32") throw new HttpError(400, "Not a project file");
  assertEnvironment(project, resolve(project, reference));
  const entry = serverFilePath(project, reference);
  assertEnvironment(project, entry);
  const opened = openPreviewLease(project, projectId, key);
  try {
    const view = opened, definition = view.view.definition;
    const mimeType = mediaType(entry), name = basename(entry);
    if (!appPreviewsFile(definition, {name, mimeType, type:"file"})) throw new HttpError(400, "App does not preview this file type");
    const authorize = createExtensionAuthorizer({ cwd: project, agentDir, extensionId: definition.packageId, extensionKind:"app", expectedPath:view.installedPath });
    const readers:PreviewGrant["readers"]=[];
    if(options.sourceConnection!==undefined){
      if(typeof options.sourceConnection!=="string") throw new HttpError(400, "Invalid preview source");
      const source=getAppConnection(options.sourceConnection);
      if(source.ownerSessionId!==view.ownerSessionId || source.projectId!==projectId || pathKey(source.projectDir)!==pathKey(project)) throw new HttpError(400, "Invalid preview source");
      if(source.packageId!==definition.packageId) readers.push(createExtensionAuthorizer({cwd:project,agentDir,extensionId:source.packageId,extensionKind:"app",expectedPath:source.installedPath}));
    } else readers.push(request=>authorizeExecutionAsync({...request,source:"system",operation:"file.inspect"}));
    readers.push(authorize);
    const lifetime = AbortSignal.any([view.controller.signal, ...(signal ? [signal] : [])]);
    const site=options.siteEntry!==undefined;
    const root=site?declaredSiteRoot(project,entry,options.siteEntry):dirname(entry);
    if(site && mimeType!=="text/html")throw new HttpError(400, "Expected an HTML entry");
    const admitted=await checkReaders(readers,project,entry,lifetime);
    if(site)admitted.push(...await checkReaders(readers,project,root,lifetime));
    lifetime.throwIfAborted();
    const stats = statSync(serverFilePath(project, entry));
    if (!stats.isFile() || stats.nlink !== 1) throw new HttpError(400, "Select an ordinary file");
    const assets=!site && mimeType==="text/html" && !inside(resolve(project,projectUploadFolder),entry) ? new DocumentAssets(project,entry) : undefined;
    const grant: PreviewGrant = {connection:opened.token, rendererKey:capability(), fileKey:capability(), project, entry, root, site,assets,readers,rules:new Set(),ownerSessionId:view.ownerSessionId};
    tokens.set(grant.rendererKey, {grant,renderer:true}); tokens.set(grant.fileKey, {grant,renderer:false});
    const stop=getSecurityRuntime(project).broker.onGrantRevoked(rule=>{if(grant.rules.has(rule.id))closeAppConnection(opened.token);});
    view.controller.signal.addEventListener("abort", () => {stop();clearTimeout(grant.expiry);tokens.delete(grant.rendererKey); tokens.delete(grant.fileKey);}, {once:true});
    for(const result of admitted)retainAuthorization(grant,result);lifetime.throwIfAborted();
    return { token:opened.token, rendererUrl:prefix(grant.rendererKey), url:prefix(grant.fileKey)+encodePath(relative(root,entry)),
      name, mimeType, size:stats.size };
  } catch (error) { closeAppConnection(opened.token); throw error; }
}
export async function previewResource(token: string, segments: string[], owner: string | undefined, findProject: (id:string)=>{path:string}|undefined) {
  const found = tokens.get(token);
  if (!found) throw new AppUnavailable("Preview closed");
  const { grant, renderer } = found, view = getViewLease(grant.connection);
  const project=findProject(view.projectId);
  if (owner !== view.ownerSessionId || !project || pathKey(project.path) !== pathKey(grant.project))
    throw new AppUnavailable("Preview unavailable");
  if (!renderer && grant.site && (!segments.length || segments.at(-1)==="")) segments=[...segments.slice(0,-1),"index.html"];
  if (segments.some(s=>!s || s === "." || s === ".." || /[\\/:\x00-\x1f]/.test(s))) throw new HttpError(400, "Invalid resource path");
  assertEnvironment(grant.project, grant.entry);
  let path: string, mime: string;
  if (renderer) {
    const entry = view.view.definition.preview!.entry;
    if (!segments.length) { path = resolveExtensionPanelEntry(view.installedPath,entry).entryPath; mime="text/html"; }
    else { const file=resolveExtensionPanelAsset(view.installedPath,entry,segments.join("/")); path=file.filePath; mime=file.contentType; }
  } else {
    const root = grant.root, asset=grant.assets?.lookup(segments), candidate = asset ?? resolve(root,...segments);
    if (!asset && (!inside(root,candidate) || candidate !== grant.entry && (!grant.site || privateAsset(segments)))) throw new HttpError(403, "Outside preview scope");
    assertEnvironment(grant.project,candidate);
    path = serverFilePath(root, candidate);
    for(const result of await checkReaders(grant.readers,grant.project,path,view.controller.signal))retainAuthorization(grant,result);
    view.controller.signal.throwIfAborted();
    assertEnvironment(grant.project,path);
    if (serverFilePath(root,candidate)!==path) throw new HttpError(409, "File changed");
    mime = mediaType(path);
  }
  const {ino,dev}=statSync(path,{bigint:true});
  const assets=!renderer && grant.assets;
  return { path, mime, ino, dev, renderer, site:!renderer && grant.site, registerAsset:assets ? (value:string)=>assets.register(path,value,prefix(grant.fileKey)) : undefined,
    registerLink:assets ? (value:string)=>assets.register(path,value,prefix(grant.fileKey),true) : undefined,
    rendererPrefix:prefix(grant.rendererKey), filePrefix:prefix(grant.fileKey), signal:view.controller.signal };
}
