import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ContainerEngine } from "./container-engine.ts";
import { runContainerCommand } from "./container-command.ts";
import { normalizeProjectResourceBudget, projectResourceBudgetKey, type ProjectResourceBudget, type ProjectResourceBudgetProvider } from "./project-resource-budget.ts";

const exec = promisify(execFile);
async function localCommand(engine: ContainerEngine, binary: string, args: string[]) {
  const wsl = Boolean(engine.distribution);
  return (await exec(wsl ? engine.executable : binary,wsl
    ? ["--distribution",engine.distribution!,"--user","root","--exec",binary,...args] : args,
  {timeout:10000,windowsHide:true,maxBuffer:32768})).stdout.trim();
}
const limited = (b:ProjectResourceBudget) => b.cpuCores!==undefined || b.memoryBytes!==undefined;

/** One kernel parent for all container pools that execute for one source project. */
export class ProjectComputeGroups {
  private probes=new Map<string,Promise<boolean>>();
  private queues=new Map<string,Promise<void>>();
  private applied=new Map<string,string>();
  private machines=new Map<string,Promise<void>>();
  private pressure=new Map<string,{until:number;sample:Promise<boolean>}>();
  private readonly policy:ProjectResourceBudgetProvider;
  constructor(policy:ProjectResourceBudgetProvider) {this.policy=policy;}
  private available(engine:ContainerEngine) {
    const key=JSON.stringify(engine);
    let probe=this.probes.get(key);
    if(!probe){
      probe=(async()=>{
        if(engine.name!=="docker" || !engine.distribution && (process.platform!=="linux" ||
          process.env.DOCKER_CONTEXT && process.env.DOCKER_CONTEXT!=="default" ||
          process.env.DOCKER_HOST && process.env.DOCKER_HOST!=="unix:///var/run/docker.sock")) return false;
        const info=await runContainerCommand(engine,["info","--format","{{.CgroupDriver}}/{{.CgroupVersion}}"],10000);
        if(info.code!==0||info.stdout?.trim()!=="systemd/2") return false;
        return (await localCommand(engine,"systemctl",["show","--property=Version","--value"])).length>0;
      })().catch(()=>false);
      this.probes.set(key,probe);
      void probe.then(ok=>{if(!ok){const t=setTimeout(()=>this.probes.delete(key),60000);t.unref();}});
    }
    return probe;
  }
  async prepare(engine:ContainerEngine, name:string, project:string) {
    const budget=normalizeProjectResourceBudget(await this.policy(project));
    if(!await this.available(engine)){
      if(limited(budget)) throw new Error("主机无法执行此项目的 CPU 和内存总上限，需要本机 Docker 和可管理的 systemd cgroup v2");
      return;
    }
    const key=this.key(engine,name);
    if(this.queues.has(key)) await this.queues.get(key);
    const current=normalizeProjectResourceBudget(await this.policy(project));
    if(this.applied.get(key)!==projectResourceBudgetKey(current))
      await this.serialize(key,async()=>{await this.apply(engine,name,normalizeProjectResourceBudget(await this.policy(project)));});
    const unit=this.unit(name),parent=unit.split("-")[0]+".slice";
    await this.admit(engine,parent);
    return unit;
  }
  /** All new leases share a small kernel sample; no Docker inspect or timer per task. */
  private async admit(engine:ContainerEngine,parent:string){
    const key=this.key(engine,parent),now=Date.now();
    let cached=this.pressure.get(key);
    if(!cached||cached.until<=now){
      const cg="/sys/fs/cgroup/"+parent+"/";
      const sample=localCommand(engine,"cat",[cg+"memory.current",cg+"memory.high","/proc/meminfo"]).then(output=>{
        const [current,high]=output.split("\n");
        const free=Number(/^MemAvailable:\s+(\d+)/m.exec(output)?.[1]),total=Number(/^MemTotal:\s+(\d+)/m.exec(output)?.[1]);
        if(!current||!high||!Number.isFinite(free)||!total)throw new Error("无法读取主机内存余量");
        return (high==="max"||Number(current)<Number(high))&&free>=total*0.05;
      });
      this.pressure.set(key,cached={until:now+5000,sample});
    }
    if(!await cached.sample)throw new Error("主机内存紧张，暂不接受新任务。已有任务继续运行，请稍后重试。");
  }
  private unit(name:string) {
    if(!/^pinory-[a-f0-9]{8}-[a-f0-9]{20}$/.test(name))throw new Error("项目资源组名称无效");
    return `${name.replace("pinory-","pinory")}.slice`;
  }
  private key(engine:ContainerEngine,name:string){return JSON.stringify([engine,name]);}
  private async serialize(key:string,fn:()=>Promise<void>) {
    const old=this.queues.get(key);
    const next=(old??Promise.resolve()).catch(()=>{}).then(fn);
    this.queues.set(key,next);
    try {await next;}finally{if(this.queues.get(key)===next)this.queues.delete(key);}
  }
  private async apply(engine:ContainerEngine,name:string,b:ProjectResourceBudget) {
    const unit=this.unit(name),key=this.key(engine,name),version=projectResourceBudgetKey(b);
    if(this.applied.get(key)===version)return;
    this.applied.delete(key);
    const parent=unit.split("-")[0]+".slice",machine=this.key(engine,parent);
    if(!this.machines.has(machine)){
      const work=(async()=>{
        await localCommand(engine,"systemctl",["start",parent]);
        await localCommand(engine,"systemctl",["set-property","--runtime",parent,"MemoryHigh=85%","MemoryMax=90%"]);
      })().catch(error=>{this.machines.delete(machine);throw error;});
      this.machines.set(machine,work);
    }
    await this.machines.get(machine);
    await localCommand(engine,"systemctl",["start",unit]);
    if(b.memoryBytes!==undefined){
      const cg=await localCommand(engine,"systemctl",["show",unit,"--property=ControlGroup","--value"]);
      if(!/^\/[a-z0-9.-]+\.slice\/[a-z0-9.-]+\.slice$/.test(cg))throw new Error("无法确认项目资源组");
      const used=Number(await localCommand(engine,"cat",["/sys/fs/cgroup"+cg+"/memory.current"]));
      if(!Number.isFinite(used)||used>b.memoryBytes)throw new Error("当前任务使用的内存高于新上限，请待任务结束后重试");
    }
    await localCommand(engine,"systemctl",["set-property","--runtime",unit,
      `CPUQuota=${b.cpuCores===undefined?"":Number((b.cpuCores*100).toFixed(4))+"%"}`,
      `MemoryMax=${b.memoryBytes??"infinity"}`]);
    this.applied.set(key,version);
  }
  async change(engine:ContainerEngine,name:string,children:readonly string[],project:string,budget:ProjectResourceBudget,commit:()=>void) {
    const key=this.key(engine,name);
    await this.serialize(key,async()=>{
      if(!await this.available(engine)){
        if(limited(budget)||limited(normalizeProjectResourceBudget(await this.policy(project))))throw new Error("主机无法确认项目共享计算上限");
        commit();return;
      }
      for(const child of children) {
        const r=await runContainerCommand(engine,["inspect","--format","{{.State.Running}} {{.HostConfig.CgroupParent}}",child],10000);
        if(!r.timedOut&&r.code!==0&&/no such (object|container)/i.test(r.stderr))continue;
        if(r.timedOut||r.code!==0)throw new Error("无法检查项目的现有容器");
        if(r.stdout?.trim().startsWith("true") && r.stdout.trim()!==`true ${this.unit(name)}`)
          throw new Error("项目已有容器运行在资源组之外。请在任务结束后关闭其环境，再重试额度。");
      }
      const old=normalizeProjectResourceBudget(await this.policy(project));
      try{await this.apply(engine,name,budget);commit();}
      catch(error){this.applied.delete(key);await this.apply(engine,name,old).catch(()=>{});throw error;}
    });
  }
}
