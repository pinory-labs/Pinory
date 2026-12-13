import {createHash} from 'node:crypto';
import {createReadStream,mkdirSync} from 'node:fs';
import {open,rename,rm,statfs} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DownloadSpaceError} from './package-space.ts';
export const chunkSize=1048576;
const day=86400000,sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export type Artifact={digest:string;size:number;chunks?:string[]};
export type PeerSource={available:()=>boolean|undefined;read:(index:number,signal:AbortSignal)=>Promise<Buffer|null>};
type Work={users:number;controller:AbortController;promise:Promise<void>};
export class MarketCache {
  readonly root:string;readonly db:DatabaseSync;private active=new Map<string,Work>();
  private readonly operations=new Set<Promise<unknown>>();
  private readonly reservations=new Map<string,number>();
  private closing?:Promise<void>;
  private readonly authority:()=>string|undefined;
  constructor(root:string,authority:()=>string|undefined=()=>'standalone'){
    this.root=root;this.authority=authority;mkdirSync(root,{recursive:true,mode:0o700});this.db=new DatabaseSync(join(root,'index.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS objects(digest TEXT PRIMARY KEY,size INTEGER,complete INTEGER,touched INTEGER);
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),optOut INTEGER,capacity INTEGER);INSERT OR IGNORE INTO settings VALUES(1,0,2147483648);
      CREATE TABLE IF NOT EXISTS seeds(market TEXT,release TEXT,digest TEXT,lease TEXT,PRIMARY KEY(market,release));
      CREATE TABLE IF NOT EXISTS policies(scope TEXT PRIMARY KEY,optOut INTEGER,capacity INTEGER);CREATE TABLE IF NOT EXISTS seed_scope(id INTEGER PRIMARY KEY, scope TEXT);`);
    // Preserve existing opt-out and size on first upgrade only for the current authority.
    if(!this.db.prepare('SELECT 1 FROM seed_scope WHERE id=1').get()){
      const scope=authority();this.db.exec('BEGIN');try{
        if(scope)this.db.prepare('INSERT OR IGNORE INTO policies SELECT ?,optOut,capacity FROM settings WHERE id=1').run(scope);
        this.db.exec('DELETE FROM seeds');this.db.prepare('INSERT INTO seed_scope VALUES(1,?)').run(scope??null);this.db.exec('COMMIT');
      }catch(e){this.db.exec('ROLLBACK');throw e;}
    }
  }
  policy(){const scope=this.authority();const r=scope?this.db.prepare('SELECT optOut,capacity FROM policies WHERE scope=?').get(scope):undefined;
    return {scope,optOut:scope?Boolean(r?.optOut):true,capacity:scope?Number(r?.capacity??2**31):0};}
  syncSeeds(scope=this.authority()){const key=scope??null;if(this.db.prepare('SELECT scope FROM seed_scope WHERE id=1').get()?.scope!==key){this.db.exec('DELETE FROM seeds');this.db.prepare('UPDATE seed_scope SET scope=? WHERE id=1').run(key);}}
  settings(){const {optOut,capacity}=this.policy();return {optOut,capacity,used:Number(this.db.prepare('SELECT coalesce(sum(size),0) n FROM objects').get()?.n)};}
  set(optOut:boolean,capacity:number){const scope=this.authority();if(!scope)throw Error('No active download policy');if(!Number.isSafeInteger(capacity)||capacity<0||capacity>2**44)throw Error('Invalid cache capacity');this.db.prepare('INSERT OR REPLACE INTO policies VALUES(?,?,?)').run(scope,+optOut,capacity);}
  path(digest:string,partial=false){if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid archive digest');return join(this.root,digest+(partial?'.part':'.zip'));}
  private serial:Promise<unknown>=Promise.resolve();
  private exclusive<T>(fn:()=>Promise<T>){const result=this.serial.then(fn,fn);this.serial=result.catch(()=>{});return result;}
  async prune(need=0,keep='',clear=false,expectedScope?:string){return this.exclusive(async()=>{const now=Date.now();let {capacity,used}=this.settings();for(const r of this.db.prepare('SELECT * FROM objects ORDER BY touched,digest').all()){if(expectedScope && this.authority()!==expectedScope)break;const k=String(r.digest);if(k===keep||this.active.has(k))continue;if(!clear&&now-Number(r.touched)<(r.complete?14:1)*day&&used+need<=capacity)continue;await this.drop(k);used-=Number(r.size);} });}
  private async drop(k:string){await rm(this.path(k),{force:true});await rm(this.path(k,true),{force:true});this.db.prepare('DELETE FROM seeds WHERE digest=?').run(k);this.db.prepare('DELETE FROM objects WHERE digest=?').run(k);}
  async use<T>(a:Artifact,signal:AbortSignal,fill:(from:number,to:number,signal:AbortSignal)=>Promise<AsyncIterable<Uint8Array>>,install:(file:string)=>Promise<T>,peers?:PeerSource){
    if(this.closing)throw Error('Marketplace cache is closing');
    const task=this.useOpen(a,signal,fill,install,peers);
    this.operations.add(task);
    try{return await task;}finally{this.operations.delete(task);}
  }
  close():Promise<void>{
    if(!this.closing){
      // An installer can still have the ZIP open after the last byte has arrived.
      const drained=Promise.allSettled([...this.operations]);
      this.closing=drained.then(async()=>{await this.serial;this.db.close();});
      for(const job of this.active.values())job.controller.abort();
    }
    return this.closing;
  }
  private async useOpen<T>(a:Artifact,signal:AbortSignal,fill:(from:number,to:number,signal:AbortSignal)=>Promise<AsyncIterable<Uint8Array>>,install:(file:string)=>Promise<T>,peers?:PeerSource){
    const k=a.digest,file=this.path(k);if(!Number.isSafeInteger(a.size)||a.size<1||a.size>256*chunkSize||a.chunks&&(a.chunks.length!==Math.ceil(a.size/chunkSize)||a.chunks.some(x=>!/^[a-f0-9]{64}$/.test(x))))throw Error('Invalid signed archive bounds');signal.throwIfAborted();
    let job=this.active.get(k);if(!job){const controller=new AbortController();job={users:0,controller,promise:this.prepare(a,fill,controller.signal,peers)};this.active.set(k,job);}job.users++;
    let abort!:()=>void;const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});});
    try{await Promise.race([job.promise,cancelled]);signal.throwIfAborted();return await install(file);}finally{signal.removeEventListener('abort',abort);if(!--job.users){job.controller.abort();try{await job.promise;}catch{}if(!job.users&&this.active.get(k)===job){this.active.delete(k);await this.prune();}}}
  }
  private async freeBytes(){
    const {bavail,bsize}=await statfs(this.root);
    return bavail*bsize;
  }
  private async reserve(a:Artifact,received:number,signal:AbortSignal){
    const remaining=a.size-received;
    await this.exclusive(async()=>{
      // Capacity controls retention, not free disk space. Count only outstanding writes.
      const reserved=[...this.reservations.values()].reduce((n,v)=>n+v,0);
      const available=remaining ? Math.max(0,await this.freeBytes()-reserved) : 0;
      signal.throwIfAborted();
      if(remaining>available)throw new DownloadSpaceError(remaining,available);
      this.db.prepare('INSERT OR REPLACE INTO objects VALUES(?,?,0,?)').run(a.digest,received,Date.now());
      this.reservations.set(a.digest,remaining);
    });
  }
  private async prepare(a:Artifact,fill:(from:number,to:number,s:AbortSignal)=>Promise<AsyncIterable<Uint8Array>>,signal:AbortSignal,peers?:PeerSource){
    const k=a.digest,target=this.path(k),partial=this.path(k,true);let row=this.db.prepare('SELECT * FROM objects WHERE digest=?').get(k);
    if(row?.complete){const h=createHash('sha256');try{for await(const b of createReadStream(target,{signal}))h.update(b);if(h.digest('hex')===k){this.db.prepare('UPDATE objects SET touched=? WHERE digest=?').run(Date.now(),k);return;}}catch(e){signal.throwIfAborted();}await this.drop(k);row=undefined;}
    const existing=a.chunks ? await open(partial,'r+').catch(error=>{
      if(error.code!=='ENOENT')throw error;
      return undefined;
    }) : undefined;
    let handle=existing;
    try {
      const parts=Math.ceil(a.size/chunkSize),missing:number[]=[];const len=(i:number)=>Math.min(chunkSize,a.size-i*chunkSize);
      const previous=existing ? (await existing.stat()).size : 0;
      let received=0;
      // A sparse or damaged partial archive cannot be credited by file length alone.
      for(let i=0;i<parts;i++){
        signal.throwIfAborted();
        if(existing && a.chunks && previous>=i*chunkSize+len(i)){
          const b=Buffer.alloc(len(i));
          if((await existing.read(b,0,b.length,i*chunkSize)).bytesRead===b.length && sha(b)===a.chunks[i]){
            received+=b.length;
            continue;
          }
        }
        missing.push(i);
      }
      await this.prune(Math.max(0,a.size-Number(row?.size??0)),k);
      await this.reserve(a,received,signal);
      const f=handle??=await open(partial,'w+',0o600);
      const progress=this.db.prepare('UPDATE objects SET size=? WHERE digest=?');
      const record=(n:number)=>{received+=n;progress.run(received,k);this.reservations.set(k,a.size-received);};
      const write=async(i:number,b:Buffer)=>{if(b.length!==len(i)||a.chunks&&sha(b)!==a.chunks[i])throw Error('Invalid marketplace chunk');for(let at=0;at<b.length;){const {bytesWritten}=await f.write(b,at,b.length-at,i*chunkSize+at);if(!bytesWritten)throw Error('Short archive write');at+=bytesWritten;}record(b.length);};
      const origin=async(first:number,last:number)=>{const bytes=await fill(first*chunkSize,last*chunkSize+len(last)-1,signal);let i=first,b=Buffer.alloc(len(i)),used=0;for await(const raw of bytes){signal.throwIfAborted();for(let at=0;at<raw.length;){if(i>last)throw Error('Oversize archive stream');const n=Math.min(raw.length-at,b.length-used);b.set(raw.subarray(at,at+n),used);at+=n;used+=n;if(used===b.length){await write(i,b);i++;used=0;if(i<=last)b=Buffer.alloc(len(i));}}}if(i!==last+1)throw Error('Incomplete marketplace download');};
      // The origin never waits for discovery. Peers claim the opposite end of the queue.
      const retry:number[]=[],workers:Promise<void>[]=[];
      const peerWorker=async()=>{while(missing.length && peers?.available()){
        signal.throwIfAborted();const i=missing.pop()!;
        try{const b=await peers.read(i,signal);if(b){await write(i,b);continue;}}catch{signal.throwIfAborted();}
        retry.push(i);return;
      }};
      try{while(missing.length){
        signal.throwIfAborted();const i=missing.shift()!,available=a.chunks&&peers?peers.available():false;
        let j=i;while(missing[0]===j+1 && (available===false || j-i<3))j=missing.shift()!;
        if(available&&!workers.length)workers.push(peerWorker(),peerWorker());
        await origin(i,j);
      }}finally{const done=await Promise.allSettled(workers);for(const r of done)if(r.status==='rejected')throw r.reason;}
      retry.sort((x,y)=>x-y);while(retry.length){const i=retry.shift()!;let j=i;while(retry[0]===j+1)j=retry.shift()!;await origin(i,j);}
      await f.truncate(a.size);await f.sync();
    } finally {this.reservations.delete(k);await handle?.close();}
    const h=createHash('sha256');for await(const b of createReadStream(partial,{signal}))h.update(b);if(h.digest('hex')!==k){await this.drop(k);throw Error('Invalid archive digest');}await rename(partial,target);this.db.prepare('UPDATE objects SET complete=1,touched=? WHERE digest=?').run(Date.now(),k);
  }
}
