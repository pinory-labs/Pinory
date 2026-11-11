import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { locked } from "./store.ts";
import { agentRoot, forAgent } from "./context.ts";
import type { PinoryHostApi } from "../../extension-runtime/pinory-host.ts";

/** Host owns session paths; the plugin owns its per-Agent incremental FTS index. */
export async function indexAgentHistory(host: PinoryHostApi, agentId: string, signal?: AbortSignal) {
  const directory=agentRoot(forAgent(host.data,agentId)); await mkdir(directory,{recursive:true});
  return locked(join(directory,"history"),async()=>{
    const db=dbAt(directory),seen=new Set<string>(); let cursor:string|undefined,indexed=0;
    const transaction=(run:()=>void)=>{db.exec("BEGIN IMMEDIATE");try{run();db.exec("COMMIT");}catch(error){db.exec("ROLLBACK");throw error;}};
    const remove=(id:string)=>{db.prepare("DELETE FROM search WHERE id IN (SELECT id FROM messages WHERE source=?)").run(id);db.prepare("DELETE FROM messages WHERE source=?").run(id);db.prepare("DELETE FROM sources WHERE path=?").run(id);};
    const checkpoint=async(id:string,offset:number,tail:boolean,revision:string)=>{
      const part=await host.sessions.read({agentId,sessionId:id,offset:tail?Math.max(0,offset-4096):0,limit:Math.max(1,Math.min(offset,4096))});
      if(part.revision!==revision)throw new ChangedHistory();
      return hash(part.text);
    };
    try {
      do {
        signal?.throwIfAborted(); const page=await host.sessions.list({agentId,cursor}); cursor=page.nextCursor;
        for(const entry of page.entries){
          signal?.throwIfAborted();seen.add(entry.id);
          const old=db.prepare("SELECT * FROM sources WHERE path=?").get(entry.id) as SourceRow|undefined;
          if(old?.identity===entry.revision)continue;
          try {
            let offset=0,line=0;
            if(old&&entry.size>old.size&&old.offset>0&&old.head===await checkpoint(entry.id,old.offset,false,entry.revision)&&old.tail===await checkpoint(entry.id,old.offset,true,entry.revision)){offset=old.offset;line=old.line;}
            transaction(()=>{if(!offset)remove(entry.id);else db.prepare("DELETE FROM sources WHERE path=?").run(entry.id);});
            let carry="",completeOffset=offset;
            while(offset<entry.size){
              signal?.throwIfAborted();const part=await host.sessions.read({agentId,sessionId:entry.id,offset});
              if(part.revision!==entry.revision)throw new ChangedHistory();
              if(part.nextOffset<=offset)throw new Error("历史读取没有前进");offset=part.nextOffset;carry+=part.text;
              const rows:Array<{id:string;line:number;role:string;content:string}>=[];
              let newline:number;
              while((newline=carry.indexOf("\n"))>=0){
                const raw=carry.slice(0,newline);carry=carry.slice(newline+1);line++;completeOffset+=Buffer.byteLength(raw)+1;
                let record;try{record=JSON.parse(raw);}catch{if(line===1)throw new ChangedHistory();continue;}
                if(line===1&&(record?.type!=="session"||record.id!==entry.id))throw new ChangedHistory();
                const message=record?.type==="message"?record.message:undefined;
                if(!message||!["user","assistant","toolResult"].includes(message.role))continue;
                const content=typeof message.content==="string"?message.content:Array.isArray(message.content)?message.content.filter((p:any)=>p.type==="text").map((p:any)=>p.text).join("\n"):"";
                if(content.trim())rows.push({id:entry.id+":"+line,line,role:message.role,content});
              }
              transaction(()=>{for(const row of rows){
                db.prepare("INSERT OR REPLACE INTO messages VALUES(?,?,?,?,?,?)").run(row.id,entry.id,entry.id,row.line,row.role,row.content);
                db.prepare("DELETE FROM search WHERE id=?").run(row.id);db.prepare("INSERT INTO search VALUES(?,?)").run(row.id,terms(row.content,true).join(" "));indexed++;
              }});
              if(carry.length>16_000_000)throw new Error("单条历史记录过大");
            }
            const head=await checkpoint(entry.id,completeOffset,false,entry.revision),tail=await checkpoint(entry.id,completeOffset,true,entry.revision);
            db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?,?,?,?)").run(entry.id,entry.size,completeOffset,line,entry.revision,0,head,tail);
          }catch(error){transaction(()=>remove(entry.id));if(error instanceof ChangedHistory||["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code??""))continue;throw error;}
        }
      }while(cursor);
      transaction(()=>{for(const row of db.prepare("SELECT path FROM sources").all())if(!seen.has(String(row.path)))remove(String(row.path));});
      return indexed;
    }finally{db.close();}
  },signal);
}
class ChangedHistory extends Error {}

export function terms(input: string, includeCharacters = false): string[] {
  const pieces = input.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}_-]+/gu) ?? [];
  return [...new Set(pieces.flatMap(piece => /\p{Script=Han}/u.test(piece)
    ? [...piece].flatMap((c, i, chars) => i + 1 < chars.length ? (includeCharacters ? [c, c + chars[i + 1]] : [c + chars[i + 1]]) : includeCharacters || chars.length === 1 ? [c] : []) : [piece]))];
}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
function dbAt(dir: string) {
  const db = new DatabaseSync(join(dir, "history.sqlite"));
  try {
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;");
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version !== 3) {
    db.exec("DROP TABLE IF EXISTS sources; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS search; PRAGMA user_version=3;");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY, size INTEGER, offset INTEGER, line INTEGER, identity TEXT, mtime REAL, head TEXT, tail TEXT);
    CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, source TEXT, session TEXT, line INTEGER, role TEXT, content TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED, tokens, tokenize='unicode61');`);
  return db;
  } catch (error) { db.close(); throw error; }
}
type SourceRow = { size: number; offset: number; line: number; identity: string; mtime: number; head: string; tail: string };
export async function searchHistory(dir: string, query: string, limit = 5) {
  if (query.length > 500) throw new Error("检索词过长");
  const tokens = terms(query).slice(0, 16); if (!tokens.length) return [];
  await mkdir(dir, { recursive: true }); const db = dbAt(dir);
  try {
    const rows = db.prepare(`SELECT m.session,m.source,m.line,m.role,m.content FROM search s JOIN messages m ON m.id=s.id WHERE search MATCH ? ORDER BY rank LIMIT ?`)
      .all(tokens.map(word => '"' + word.replace(/"/g, '""') + '"').join(" OR "), Number.isFinite(limit) ? Math.max(1, Math.min(10, Math.floor(limit))) : 5) as {session: string; source: string; line: number; role: string; content: string}[];
    return rows.map(row => { const hits = tokens.map(token => row.content.toLowerCase().indexOf(token)).filter(at => at >= 0); const at = hits.length ? Math.min(...hits) : 0; const start = Math.max(0, at - 160); return { ...row, content: row.content.slice(start, start + 1200), truncated: row.content.length > 1200 }; });
  } finally { db.close(); }
}
