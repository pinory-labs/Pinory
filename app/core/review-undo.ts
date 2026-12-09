import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hostStateDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { fileVersion } from "../../resources/extension-runtime/server-files.ts";
import { reviewByteLimit, type ReviewBefore } from "../../resources/extension-runtime/review-file-undo.ts";

type Row = { token:string; prev:string|null; after:string; done:number };
export type ReviewWrite = {id:string; token:string};
export class ReviewUndoStore {
  private db?: DatabaseSync;
  private readonly directory:string;
  constructor(directory:string){ this.directory=directory; }
  private open(create:boolean) {
    if(this.db)return this.db;
    const path=join(this.directory,"versions.sqlite");
    if(!create&&!existsSync(path))return;
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    const db=new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS writes(token TEXT PRIMARY KEY, project TEXT, session TEXT, path TEXT, call TEXT, at INTEGER,
      prev TEXT, after TEXT, original BLOB, size INTEGER, done INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS writes_age ON writes(at);
      CREATE TABLE IF NOT EXISTS budget(id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL);
      INSERT OR IGNORE INTO budget VALUES(1,0);
      CREATE TRIGGER IF NOT EXISTS charge AFTER INSERT ON writes BEGIN UPDATE budget SET bytes=bytes+new.size WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS release AFTER DELETE ON writes BEGIN UPDATE budget SET bytes=bytes-old.size WHERE id=1; END;`);
    return this.db=db;
  }
  record(project:string,session:string,path:string,call:string,before:ReviewBefore,after:Uint8Array) {
    const bytes=before===null?null:Buffer.from(before,"base64");
    if((bytes?.length??0)>reviewByteLimit || after.length>reviewByteLimit)return;
    const db=this.open(true)!, token=randomUUID(), now=Date.now();
    db.exec("BEGIN IMMEDIATE");
    try{
      db.prepare("DELETE FROM writes WHERE at<?").run(now-7*86400000);
      db.prepare("INSERT INTO writes(token,project,session,path,call,at,prev,after,original,size) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(token,pathKey(project),session,path,call,now,bytes===null?null:fileVersion(bytes),fileVersion(after),bytes,(bytes?.length??0)+512);
      // Account for metadata too, so repeated creations cannot grow without bound.
      const {total}=db.prepare("SELECT bytes AS total FROM budget WHERE id=1").get() as {total:number};
      if(total>64*reviewByteLimit)db.prepare(`DELETE FROM writes WHERE rowid IN
        (SELECT id FROM (SELECT rowid id,SUM(size) OVER(ORDER BY at DESC,rowid DESC) running FROM writes) WHERE running>?)`).run(60*reviewByteLimit);
      db.exec("COMMIT");return token;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  chain(project:string, session:string, path:string, writes:ReviewWrite[]) {
    if(!writes.length||writes.some(w=>!w.token))return;
    const db=this.open(false);if(!db)return;
    const read=db.prepare("SELECT token,prev,after,done FROM writes WHERE token=? AND project=? AND session=? AND path=? AND call=? AND at>=?");
    let first:Row|undefined,last:Row|undefined;
    for(const w of writes){
      const row=read.get(w.token,pathKey(project),session,path,w.id,Date.now()-7*86400000) as Row|undefined;
      if(!row||last&&(last.done||last.after!==row.prev))return;
      first??=row;last=row;
    }
    return {first:first!.token,last:last!.token,expected:last!.after,done:!!last!.done};
  }
  original(token:string):ReviewBefore {
    const row=this.db?.prepare("SELECT original FROM writes WHERE token=?").get(token);
    if(!row)throw new Error("Undo expired");
    return row.original===null?null:Buffer.from(row.original as Uint8Array).toString("base64");
  }
  finish(token:string){this.db!.prepare("UPDATE writes SET done=1 WHERE token=?").run(token);}
  close(){this.db?.close();this.db=undefined;}
}
// Original contents are private host state, not a shared runtime or extension cache.
export const reviewUndo = new ReviewUndoStore(join(hostStateDir,"review-undo"));
