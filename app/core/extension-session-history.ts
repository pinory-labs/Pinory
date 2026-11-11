import { open, readdir, stat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { projectSessionDir } from "./paths.ts";
import { resolveProjectAgent } from "./project-agents.ts";
import { pathInside } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";
import type { SessionHistoryQuery, SessionHistoryPage, SessionHistoryRead, SessionHistoryChunk } from "../../resources/extension-runtime/host-contract.ts";

const filesById=new Map<string,string>();
function rememberFile(directory:string,id:string,name:string){const key=pathKey(directory)+"\0"+id;filesById.delete(key);filesById.set(key,name);while(filesById.size>4096)filesById.delete(filesById.keys().next().value!);}
const revision = (info: {size:number;mtimeMs:number}) => `${info.size}:${info.mtimeMs}`;
const sessionName = (name:string) => name.endsWith(".jsonl") && !/[\\/]/.test(name);
const idOf = (name:string) => name.slice(0,-6).split("_").at(-1)!;
async function authorizedDirectory(projectDir:string,agentId:string) {
  resolveProjectAgent(projectDir,agentId);
  const directory=projectSessionDir(projectDir,agentId);
  const actual=await realpath(directory);
  const expected=join(await realpath(projectDir),".pi","agents",agentId,"sessions");
  if(pathKey(expected)!==pathKey(actual)) throw new Error("会话目录超出所属 Agent");
  return actual;
}
export async function listExtensionHistory(projectDir:string,query:SessionHistoryQuery):Promise<SessionHistoryPage> {
  const limit=query.limit??100;
  if(!Number.isSafeInteger(limit)||limit<1||limit>200||query.cursor&&!sessionName(query.cursor)) throw new Error("会话分页参数无效");
  let directory:string;
  try{directory=await authorizedDirectory(projectDir,query.agentId);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return{entries:[]};throw error;}
  const names=(await readdir(directory,{withFileTypes:true})).filter(item=>item.isFile()&&sessionName(item.name)&&(!query.cursor||item.name>query.cursor))
    .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).slice(0,limit+1);
  const entries:SessionHistoryPage["entries"]=[];
  for(const item of names.slice(0,limit)){
    try{const info=await stat(join(directory,item.name));rememberFile(directory,idOf(item.name),item.name);entries.push({id:idOf(item.name),size:info.size,revision:revision(info)});}
    catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  }
  return {entries,...(names.length>limit?{nextCursor:names[limit-1]!.name}:{})};
}
export async function readExtensionHistory(projectDir:string,input:SessionHistoryRead):Promise<SessionHistoryChunk> {
  if(!/^[\w-]{1,180}$/.test(input.sessionId))throw new Error("会话标识无效");
  const directory=await authorizedDirectory(projectDir,input.agentId);
  const key=pathKey(directory)+"\0"+input.sessionId;
  let name=filesById.get(key);
  if(name){try{await stat(join(directory,name));}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;filesById.delete(key);name=undefined;}}
  if(!name){
    // Names only on cache miss; never parse every transcript to locate a session.
    const matches=(await readdir(directory,{withFileTypes:true})).filter(item=>item.isFile()&&sessionName(item.name)&&idOf(item.name)===input.sessionId);
    if(matches.length!==1)throw Object.assign(new Error("会话不存在或标识不唯一"),{code:"ENOENT"});
    name=matches[0]!.name;rememberFile(directory,input.sessionId,name);
  }
  const file=await realpath(join(directory,name));
  if(!pathInside(directory,file))throw new Error("会话文件超出所属 Agent");
  return readHistoryChunk(file,input);
}
/** Internal file reader. Callers must establish project/Agent ownership first. */
export async function readHistoryChunk(file:string,input:Pick<SessionHistoryRead,"offset"|"limit">):Promise<SessionHistoryChunk> {
  const requested=input.offset??0,limit=input.limit??262144;
  if(!Number.isSafeInteger(requested)||requested<0||!Number.isSafeInteger(limit)||limit<1||limit>262144)throw new Error("会话读取参数无效");
  const handle=await open(file,"r");
  try{
    const info=await handle.stat(),position=Math.min(requested,info.size),buffer=Buffer.alloc(Math.min(limit+6,info.size-position));
    let length=0;
    while(length<buffer.length){const part=await handle.read(buffer,length,buffer.length-length,position+length);if(!part.bytesRead)break;length+=part.bytesRead;}
    // Arbitrary tail offsets skip a partial initial character. Normal sequential
    // reads remain exact; small limits still return one complete UTF-8 character.
    let start=0;while(start<length&&(buffer[start]!&0xc0)===0x80)start++;
    let end=Math.min(start+limit,length);while(end<length&&(buffer[end]!&0xc0)===0x80)end++;
    return {text:buffer.subarray(start,end).toString("utf8"),offset:position+start,nextOffset:position+end,size:info.size,revision:revision(info)};
  }finally{await handle.close();}
}
