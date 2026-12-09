import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { resourcesDir } from "../paths.ts";
import { managedStorageLocation } from "../project-storage-location.ts";
import { BtrfsProjectStorage, type NativeProjectStorageUsage } from "./btrfs-project-storage.ts";

type Identity = {pool:string; id:string; uuid:string};
type Meter = {usedBytes:string; limitBytes:string|null};
export type PoolFormat = "btrfs" | "xfs" | "ext4";
export function poolFormat(magic: bigint): PoolFormat | undefined {
  return magic === 0x9123683en ? "btrfs" : magic === 0x58465342n ? "xfs" : magic === 0xef53n ? "ext4" : undefined;
}
function invoke<T>(root:string, pool:string, op:string, extra:Record<string,unknown> = {}) {
  return new Promise<T>((resolve,reject)=>{
    const child = execFile("/usr/bin/python3", ["-ISB", join(resourcesDir,"project-storage","linux-quota.py")],
      { env:{PATH:"/usr/sbin:/usr/bin:/sbin:/bin",LC_ALL:"C"}, timeout: op==="retire" ? 600_000 : 15_000, maxBuffer:128*1024 }, (e,out) => {
        if (e) return reject(e);
        try { resolve(JSON.parse(out)); } catch (err) { reject(err); }
      });
    child.stdin?.on("error",()=>{}); // execFile reports spawn/exit errors.
    child.stdin?.end(JSON.stringify({root,pool,op,...extra}));
  });
}
export const inspectDirectoryQuota = (root:string, pool:string) => invoke<boolean>(root,pool,"inspect");

class DirectoryProjectStorage {
  readonly root:string;
  readonly pool:string;
  constructor(root:string,pool:string) { this.root=root; this.pool=pool; }
  async prepare(key:string, bytes?:number) {
    const {workspace, privateFiles} = managedStorageLocation(this.root,key);
    await invoke(this.root,this.pool,"prepare",{key,bytes});
    return {workspace,privateFiles};
  }
  private async meter(op:string,key:string,bytes?:number):Promise<NativeProjectStorageUsage> {
    const m=await invoke<Meter>(this.root,this.pool,op,{key,bytes});
    return {usedBytes:BigInt(m.usedBytes), ...(m.limitBytes && {limitBytes:BigInt(m.limitBytes)})};
  }
  resize(key:string, bytes:number) { return this.meter("resize",key,bytes); }
  usage(key:string) { return this.meter("usage",key); }
  retirementIdentity(key:string) { return invoke<Identity>(this.root,this.pool,"identity",{key}); }
  retire(key:string,receipt:Identity) { return invoke<void>(this.root,this.pool,"retire",{key,receipt}); }
}

/** Some XFS kernels report ENOSPC for project quota exhaustion. Prove causality
 * by retrying the same write on the same mount after changing only the limit. */
export const verifyDirectoryQuota = (root:string,pool:string) => invoke<void>(root,pool,"probe");

export class NativeProjectStorage {
  private btrfs:BtrfsProjectStorage;
  private samples=new Map<string,{until:number; result:Promise<NativeProjectStorageUsage>}>();
  readonly root:string;
  constructor(root:string) { this.root=root; this.btrfs=new BtrfsProjectStorage(root); }
  location(key:string) { return managedStorageLocation(this.root,key); }
  private async driver() {
    const format=poolFormat((await statfs(this.root,{bigint:true})).type);
    if(format==="btrfs") return this.btrfs;
    if(format!=="xfs" && format!=="ext4") throw new Error("项目存储格式不支持硬限额");
    const receipt=JSON.parse(await readFile(join(this.root,".pinory-quota.json"),"utf8"));
    if(receipt.format!==format || typeof receipt.pool!=="string") throw new Error("项目存储池未启用");
    return new DirectoryProjectStorage(this.root,receipt.pool);
  }
  async prepare(key:string,bytes?:number) { return (await this.driver()).prepare(key,bytes); }
  async resize(key:string,bytes:number) {
    const result=await (await this.driver()).resize(key,bytes);
    this.samples.delete(key); return result;
  }
  async usage(key:string) { return (await this.driver()).usage(key); }
  async retirementIdentity(key:string) { return (await this.driver()).retirementIdentity(key); }
  async retire(key:string,receipt:Identity) { await (await this.driver()).retire(key,receipt); this.samples.delete(key); }
  forgetObservedUsage(key:string) { this.samples.delete(key); }
  observedUsage(key:string) {
    const cached=this.samples.get(key);
    if(cached && cached.until>Date.now()) return cached.result;
    if(this.samples.size>=128) this.samples.delete(this.samples.keys().next().value!);
    const result=this.usage(key); this.samples.set(key,{until:Date.now()+30_000,result}); return result;
  }
}
