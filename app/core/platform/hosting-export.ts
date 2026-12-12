import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { controlPlane } from "../control-plane/index.ts";
import { pathsEqual } from "../path-utils.ts";
import { isProjectTaskActive } from "../project-execution-gate.ts";

const exporting=new Set<string>();

/** Only the registered workspace is archived, never application state or shared mounts. */
export async function exportExpiredWorkspace(id:string,response:ServerResponse) {
  const plane=controlPlane(), project=plane.projects.find(id);
  const check=plane.database.sql.prepare("SELECT 1 FROM project_hosting WHERE project_id=? AND deadline>0 AND deadline<=?");
  const expired=()=>check.get(id,Date.now());
  if(!project || !expired() || exporting.has(id) || isProjectTaskActive(project.path))throw new Error("项目暂不可导出");
  exporting.add(id);
  const zip=new ZipFile(),output=zip.outputStream as PassThrough;
  const controller=new AbortController(),cancel=()=>controller.abort();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15*60_000)]);
  response.once("close",cancel);
  let count=0;
  try {
    const root=await realpath(project.path);
    if(!pathsEqual(root,project.path))throw new Error("项目路径已改变");
    const device=(await lstat(root)).dev;
    async function visit(dir:string,prefix:string,depth:number) {
      if(depth>128 || !pathsEqual(await realpath(dir),dir))throw new Error("项目目录无效");
      for await(const entry of await opendir(dir)) {
        signal.throwIfAborted();
        if(++count>100000)throw new Error("项目文件过多");
        if(entry.name.startsWith(".") || entry.name==="node_modules" || /[:\\]/.test(entry.name))continue;
        const file=join(dir,entry.name),name=prefix+entry.name;
        const stat=await lstat(file);
        if(stat.dev!==device || stat.isSymbolicLink())continue;
        if(stat.isDirectory()) {
          zip.addEmptyDirectory(name);
          await visit(file,name+"/",depth+1);
        } else if(stat.isFile() && stat.nlink===1) {
          zip.addReadStreamLazy(name,{size:stat.size,compress:false},callback=>{
            void (async()=>{
              signal.throwIfAborted();
              if(!expired() || !pathsEqual(await realpath(file),file))throw new Error("项目已改变");
              const handle=await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
              try {
                const actual=await handle.stat();
                if(!actual.isFile() || actual.nlink!==1 || actual.dev!==device || actual.ino!==stat.ino || actual.size!==stat.size)
                  throw new Error("文件已改变");
                return handle.createReadStream({signal});
              }catch(error){await handle.close();throw error;}
            })().then(stream=>callback(null,stream),error=>callback(error,output));
          });
        }
      }
    }
    await visit(root,"",0);
    if(!expired())throw new Error("项目已恢复");
    response.writeHead(200,{"Content-Type":"application/zip","Content-Disposition":`attachment; filename="project-${id}.zip"`,
      "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"});
    zip.on("error",error=>output.destroy(error));
    zip.end();
    await pipeline(output,response,{signal});
  }finally{
    exporting.delete(id);
    controller.abort();
    output.destroy();
    response.off("close",cancel);
  }
}
