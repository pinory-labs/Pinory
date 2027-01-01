import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { svgImageMimeType, svgImagePreviewMaxBytes } from "../../resources/extension-runtime/browser-image-formats.ts";
import { ServerFilePathError } from "../../resources/extension-runtime/server-files.ts";
import { SiteReferenceError } from "../../resources/extension-runtime/site-reference.ts";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { openDocumentPreview, previewResource, resolvePreviewLink } from "../core/apps/document-previews.ts";
import { closeAppConnection } from "../core/apps/service.ts";
import { previewResourceRoute } from "../shared/preview-route.ts";
import { createRequestLifetime } from "./request-lifecycle.ts";
import { readByteRange } from "./file-range.ts";
import { HttpError, sendJson, svgImageResponseHeaders } from "./http.ts";

type Options = { request:IncomingMessage; response:ServerResponse; url:URL; findProject:(id:string)=>{id:string;path:string}|undefined; readBody:(request:IncomingMessage)=>Promise<Record<string,unknown>> };
export async function handleDocumentPreview({ request,response,url,findProject,readBody }: Options) {
  const route = previewResourceRoute.exec(url.pathname);
  if (!route && url.pathname !== "/api/apps/document-preview") return false;
  if (!route) {
    if (request.method !== "POST") { sendJson(response,405,{}); return true; }
    const body = await readBody(request), project = findProject(String(body.projectId ?? ""));
    if (!project) { sendJson(response,404,{}); return true; }
    const lifetime = createRequestLifetime(request,response);
    try {
      const lease = await openDocumentPreview(project.path,project.id,String(body.key ?? ""),String(body.path ?? ""),lifetime.signal,{siteEntry:body.siteEntry,sourceConnection:body.sourceConnection});
      if (lifetime.signal.aborted) closeAppConnection(lease.token);
      else sendJson(response,200,lease,{"Cache-Control":"no-store"});
    } catch (error) {
      if (response.headersSent || response.destroyed) {}
      else if (error instanceof HttpError && error.statusCode < 500) sendJson(response, error.statusCode, { error: error.message });
      else if (error instanceof SiteReferenceError || error instanceof ServerFilePathError) sendJson(response, 400, { error: error.message });
      else { console.error("[Pinory] App API failed for POST /api/apps/document-preview", error); sendJson(response, 500, { error: "服务器内部错误" }); }
    } finally { lifetime.dispose(); }
    return true;
  }
  if (request.method !== "GET" && request.method !== "HEAD") { sendJson(response,405,{}); return true; }
  try {
    if(route[2]==="" && url.searchParams.has("follow")){
      const path=resolvePreviewLink(route[1]!,url.searchParams.get("follow")!,currentRequestIdentity()?.ownerSessionId,findProject);
      sendJson(response,200,{url:path},{"Cache-Control":"no-store","Access-Control-Allow-Origin":"*"});return true;
    }
    const info = await previewResource(route[1]!,route[2] ? route[2].split("/").map(decodeURIComponent) : [],currentRequestIdentity()?.ownerSessionId,findProject);
    const file = await open(info.path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let streaming = false;
    try {
      const s = await file.stat({bigint:true});
      if (!s.isFile() || !info.renderer && s.nlink!==1n || s.ino!==info.ino || s.dev!==info.dev) throw new Error("File changed");
      info.signal.throwIfAborted();
      if (info.mime === svgImageMimeType && s.size > BigInt(svgImagePreviewMaxBytes)) {
        sendJson(response,413,{error:"SVG exceeds the preview limit"});return true;
      }
      let representation:Buffer|undefined;
      if((info.site || info.registerAsset) && (info.mime==="text/html" || info.mime==="text/css")) {
        const {mountSiteDocument,transformDocument}=await import("./site-document.mjs");
        if(s.size>4n*1024n*1024n){sendJson(response,413,{error:"Static HTML or CSS exceeds the preview limit"});return true;}
        const bytes=Buffer.alloc(Number(s.size));
        let read=0;while(read<bytes.length){const n=await file.read(bytes,read,bytes.length-read,read);if(!n.bytesRead)break;read+=n.bytesRead;}
        info.signal.throwIfAborted();
        const source=bytes.toString("utf8",0,read);
        representation=Buffer.from(info.registerAsset ? transformDocument(source,info.mime,info.registerAsset,true,info.registerLink) : mountSiteDocument(source,info.mime,route[2]!,info.filePrefix));
      }
      const size=representation?.length??Number(s.size), range = readByteRange(request.headers.range,size);
      if (range === false) {response.writeHead(416,{"Content-Range":`bytes */${size}`});response.end();return true;}
      const host = new URL("http://"+request.headers.host).host;
      const files = `${host}${info.filePrefix}`, own = info.renderer ? `${host}${info.rendererPrefix}` : files;
      // The renderer remains host-managed. The opened document behaves like
      // browser content: direct Internet access is not an App background
      // capability, while its local files still pass through App file policy.
      const csp = info.renderer
        ? `sandbox allow-scripts; default-src 'none'; script-src ${own}; style-src 'unsafe-inline' ${own}; img-src data: blob: ${own} ${files}; media-src blob: ${files}; font-src ${own}; connect-src ${own} ${files}; frame-src ${files}; object-src 'none'; base-uri 'none'; form-action 'none'`
        : `sandbox allow-scripts allow-forms allow-downloads; default-src 'none'; script-src ${files} http: https: blob: 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline' ${files} http: https:; img-src data: blob: ${files} http: https:; media-src data: blob: ${files} http: https:; font-src data: ${files} http: https:; connect-src ${files} http: https: ws: wss:; frame-src ${files} http: https:; worker-src blob: ${files} http: https:; object-src 'none'; base-uri 'none'; form-action http: https:`;
      response.writeHead(range ? 206 : 200,{"Content-Type":info.mime,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":"*",
        "Referrer-Policy":"no-referrer","Content-Security-Policy":csp,...svgImageResponseHeaders(info.mime),"Permissions-Policy":"camera=(), microphone=(), geolocation=(), display-capture=()",
        "Accept-Ranges":"bytes","Content-Length":range ? range.end-range.start+1 : size,...(range && {"Content-Range":`bytes ${range.start}-${range.end}/${size}`})});
      if (request.method==="HEAD") response.end();
      else if(representation)response.end(range?representation.subarray(range.start,range.end+1):representation);
      else {
        const stream=file.createReadStream(range || {}); streaming=true;
        const stop=()=>stream.destroy(); info.signal.addEventListener("abort",stop,{once:true}); response.once("close",stop);
        stream.on("close",()=>{info.signal.removeEventListener("abort",stop);response.off("close",stop);if (!response.writableEnded) response.destroy();});
        stream.on("error",err=>response.destroy(err)); stream.pipe(response);
      }
    } finally { if (!streaming) await file.close(); }
  } catch {
    if (!response.headersSent) sendJson(response,404,{error:"Preview resource unavailable"},{"Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; sandbox"});
    else response.destroy();
  }
  return true;
}
