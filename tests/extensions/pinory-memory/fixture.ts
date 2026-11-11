import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { readHistoryChunk } from "../../../app/core/extension-session-history.ts";
import type { PinoryHostApi } from "../../../resources/extension-runtime/pinory-host.ts";
export const identityFixture = { runtime:{context:async()=>({projectId:"fixture-project",agentId:"agent-a"})},agent:{list:async()=>[{id:"agent-a",name:"A",isDefault:true},{id:"agent-b",name:"B"}]} };
/** Session ownership is supplied by the fixture; byte reads use Core's real reader. */
export function historyFixture(directories:Record<string,string>):PinoryHostApi["sessions"] {
  return {
    async list({agentId,cursor,limit=100}) {
      const directory=directories[agentId];if(!directory)throw new Error("未知 Agent");
      let names:string[];try{names=(await readdir(directory)).filter(n=>n.endsWith(".jsonl")&&(!cursor||n>cursor)).sort();}catch(error){if((error as any).code==="ENOENT")return{entries:[]};throw error;}
      const entries=await Promise.all(names.slice(0,limit).map(async name=>{const info=await stat(join(directory,name));return{id:name.slice(0,-6),size:info.size,revision:`${info.size}:${info.mtimeMs}`};}));
      return{entries,...(names.length>limit?{nextCursor:names[limit-1]}:{})};
    },
    async read({agentId,sessionId,...options}) {
      if(!directories[agentId]||!/^[-\w]+$/.test(sessionId))throw new Error("未知会话");
      return readHistoryChunk(join(directories[agentId]!,sessionId+".jsonl"),options);
    }
  };
}
