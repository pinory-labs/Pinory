import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {open} from 'node:fs/promises';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {chunkSize,type MarketCache} from './market-cache.ts';
const DHT=createRequire(import.meta.url)('hyperdht');
type Entry={release:string;digest:string;market:string;lease:string};
export class MarketPeers {
  readonly cache:MarketCache;readonly pair:{publicKey:Buffer;secretKey:Buffer};private options:object;private dht:any;private server:any;private timer?:NodeJS.Timeout;private incoming=new Set<any>();private listening?:Promise<void>;private keys=new Map<string,ReturnType<typeof createRemoteJWKSet>>();
  private heartbeat?:Promise<void>;
  private stopping?:Promise<void>;
  private closed=false;
  uploadScope(){if(this.closed)return;const p=this.cache.policy();this.cache.syncSeeds(p.scope);return !p.optOut && p.capacity>0 ? p.scope : undefined;}
  canUpload(){return !this.stopping && !!this.uploadScope();}
  constructor(cache:MarketCache,options:object={}){this.cache=cache;this.options=options;cache.db.exec('CREATE TABLE IF NOT EXISTS transport_key(id INTEGER PRIMARY KEY,seed BLOB)');cache.db.prepare('INSERT OR IGNORE INTO transport_key VALUES(1,?)').run(randomBytes(32));this.pair=DHT.keyPair(Buffer.from(cache.db.prepare('SELECT seed FROM transport_key WHERE id=1').get()!.seed as Uint8Array));}
  get receiver(){return this.pair.publicKey.toString('hex');}
  private network(){return this.dht??=new DHT({...this.options,keyPair:this.pair});}
  async chunk(node:string,index:number,grant:string,signal:AbortSignal):Promise<Buffer>{if(!/^[a-f0-9]{64}$/.test(node)||node===this.receiver)throw Error('Invalid seed');signal.throwIfAborted();const s=this.network().connect(Buffer.from(node,'hex'),{keyPair:this.pair});const stop=()=>s.destroy();signal.addEventListener('abort',stop,{once:true});const t=setTimeout(stop,3500);try{return await new Promise<Buffer>((resolve,reject)=>{let n=0;const parts:Buffer[]=[];s.on('error',reject);s.once('close',()=>reject(Error('Peer disconnected')));s.on('data',(b:Buffer)=>{n+=b.length;if(n>chunkSize)s.destroy(Error('Oversize peer response'));else parts.push(b);});s.once('end',()=>resolve(Buffer.concat(parts,n)));s.write(Buffer.from(JSON.stringify({grant,index})+'\n'));});}finally{clearTimeout(t);signal.removeEventListener('abort',stop);s.destroy();}}
  async accept(s:any){const scope=this.uploadScope();if(!scope||this.stopping||this.incoming.size>=6){s.destroy();return;}this.incoming.add(s);s.on('error',()=>{});const t=setTimeout(()=>s.destroy(),6000);s.once('close',()=>{clearTimeout(t);this.incoming.delete(s);});let input=Buffer.alloc(0);const read=async(data:Buffer)=>{try{if(input.length+data.length>8192)throw Error();input=Buffer.concat([input,data]);if(!input.includes(10))return;s.off('data',read);const {grant,index}=JSON.parse(input.toString());if(typeof grant!=='string'||!Number.isInteger(index)||index<0||index>=256)throw Error();const fields=JSON.parse(Buffer.from(grant.split('.')[1],'base64url').toString());if(typeof fields.iss!=='string'||typeof fields.release!=='string')throw Error();const entry=this.cache.db.prepare('SELECT digest FROM seeds WHERE market=? AND release=?').get(fields.iss,fields.release);if(!entry)throw Error();let key=this.keys.get(fields.iss);if(!key){key=createRemoteJWKSet(new URL('/.well-known/pinory-market-jwks.json',fields.iss),{timeoutDuration:3000});this.keys.set(fields.iss,key);}const {payload}=await jwtVerify(grant,key,{issuer:fields.iss,audience:'pinory-market-peer',typ:'pinory-artifact+jwt',algorithms:['EdDSA'],requiredClaims:['exp','iat'],maxTokenAge:120});if(payload.receiver!==s.remotePublicKey.toString('hex')||payload.sha256!==entry.digest||this.uploadScope()!==scope||this.stopping||s.destroyed)throw Error();const f=await open(this.cache.path(String(entry.digest)),'r');try{const b=Buffer.alloc(chunkSize),{bytesRead}=await f.read(b,0,b.length,index*chunkSize);if(!bytesRead||this.uploadScope()!==scope||this.stopping||s.destroyed)throw Error();s.end(b.subarray(0,bytesRead));}finally{await f.close();}}catch{s.destroy();}};s.on('data',read);}
  private entries(){return this.cache.db.prepare('SELECT * FROM seeds').all() as unknown as Entry[];}
  private async announce(e:Entry,online:boolean){const r=await fetch(new URL('/api/peer-presence',e.market),{method:'POST',redirect:'error',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(4000),body:JSON.stringify({lease:e.lease,release:e.release,node:this.receiver,online})});await r.body?.cancel();if(r.status===403)this.cache.db.prepare('DELETE FROM seeds WHERE market=? AND release=? AND lease=?').run(e.market,e.release,e.lease);}
  pulse(){
    if(!this.canUpload())return Promise.resolve();
    return this.heartbeat??=this.advertise().finally(()=>{this.heartbeat=undefined;});
  }
  private async advertise(){
    await this.cache.prune();
    const scope=this.uploadScope();if(!scope || this.stopping)return;
    const entries=this.entries();if(!entries.length)return;
    if(!this.server){
      this.server=this.network().createServer((s:any)=>{if(this.canUpload())void this.accept(s);else s.destroy();});
      this.listening=this.server.listen(this.pair);
    }
    await this.listening;
    for(let i=0;i<entries.length && !this.stopping && this.uploadScope()===scope;i+=4)
      await Promise.allSettled(entries.slice(i,i+4).map(e=>this.announce(e,true)));
  }
  start(){if(this.stopping){void this.stopping.then(()=>this.start(),()=>{});return;}if(this.timer||!this.canUpload()||!this.entries().length)return;this.timer=setInterval(()=>void this.pulse().catch(()=>{}),45000);this.timer.unref();void this.pulse().catch(()=>{});}
  remember(e:Entry,scope:string){if(!scope||this.uploadScope()!==scope)return;this.cache.db.prepare('INSERT OR REPLACE INTO seeds(market,release,digest,lease) VALUES(?,?,?,?)').run(e.market,e.release,e.digest,e.lease);this.start();void this.pulse().catch(()=>{});}
  stop(){
    if(this.stopping)return this.stopping;
    clearInterval(this.timer);this.timer=undefined;
    for(const s of this.incoming)s.destroy();
    return this.stopping=(async()=>{
      await this.heartbeat?.catch(()=>{});
      const server=this.server;this.server=undefined;this.listening=undefined;
      const entries=this.entries();
      try{await server?.close();}finally{
        for(let i=0;i<entries.length;i+=4)
          await Promise.allSettled(entries.slice(i,i+4).map(e=>this.announce(e,false)));
      }
    })().finally(()=>{this.stopping=undefined;});
  }
  async close(){this.closed=true;try{await this.stop();}finally{await this.dht?.destroy({force:true});}}
}
