import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {cacheDir} from '../paths.ts';
import {MarketCache} from './market-cache.ts';
import {MarketPeers} from './market-peers.ts';
import {downloadAuthority} from './download-authority.ts';
import {z} from 'zod';
const root=join(cacheDir,'market-packages');let host:{cache:MarketCache;peers:MarketPeers}|undefined;
let closing:Promise<void>|undefined;
export function marketHost(){if(closing)throw Error('Marketplace delivery is closing');if(!host){const cache=new MarketCache(root,downloadAuthority);host={cache,peers:new MarketPeers(cache)};}return host;}
export function resumeMarketSharing(){if(!closing&&existsSync(join(root,'index.sqlite'))){const {peers}=marketHost();if(peers.uploadScope())peers.start();else void peers.stop().catch(()=>{});}}
export const cachePolicy=z.strictObject({optOut:z.boolean(),capacity:z.number().int().min(0).max(2**44)});
export async function applyCachePolicy(input:unknown,scope:string){const p=cachePolicy.parse(input),{cache,peers}=marketHost(),old=cache.policy();if(!scope||old.scope!==scope)throw Error('The download administrator changed');if(p.optOut!==old.optOut||p.capacity!==old.capacity){cache.set(p.optOut,p.capacity);if(p.optOut||!p.capacity)await peers.stop();await cache.prune(0,'',false,scope);if(peers.uploadScope())peers.start();}if(cache.policy().scope!==scope)throw Error('The download administrator changed');return cache.settings();}
export function closeMarketSharing():Promise<void>{
  if(closing)return closing;
  const current=host;
  if(!current)return Promise.resolve();
  closing=(async()=>{
    try{await current.peers.close();}
    finally{await current.cache.close();}
  })().finally(()=>{host=undefined;closing=undefined;});
  return closing;
}
