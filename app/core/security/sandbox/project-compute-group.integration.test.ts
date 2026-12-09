import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ProjectComputeGroups } from "./project-compute-group.ts";
import type { ProjectResourceBudget } from "./project-resource-budget.ts";

const run=promisify(execFile);
test("live siblings share one CPU and memory budget; changing it preserves running containers",{
  skip:!process.env.PINORY_TEST_CGROUP_IMAGE,timeout:90000,
},async()=>{
  const distribution=process.env.PINORY_TEST_CGROUP_WSL,engine={name:"docker" as const,executable:distribution?"wsl.exe":"docker",distribution};
  const command=async(bin:string,...args:string[])=>(await run(distribution?"wsl.exe":bin,distribution?
    ["--distribution",distribution,"--user","root","--exec",bin,...args]:args,{timeout:20000,windowsHide:true})).stdout.trim();
  const prefix="pinory-"+randomBytes(4).toString("hex")+"-",name=prefix+randomBytes(10).toString("hex"),other=prefix+randomBytes(10).toString("hex");
  const children=[name+"a",name+"b",other+"c"],image=process.env.PINORY_TEST_CGROUP_IMAGE!;
  const budgets=new Map<string,ProjectResourceBudget>(),groups=new ProjectComputeGroups(p=>budgets.get(p));
  const units:string[]=[];
  try{
    const parent=await groups.prepare(engine,name,name),separate=await groups.prepare(engine,other,other);
    assert.ok(parent && separate);units.push(parent,separate);
    const initial={cpuCores:0.5,memoryBytes:256*1024**2};
    await groups.change(engine,name,children.slice(0,2),name,initial,()=>budgets.set(name,initial));
    for(const [i,child] of children.entries()) await command("docker","run","-d","--network","none","--name",child,
      "--cgroup-parent",i===2?separate:parent,"--entrypoint","sh",image,"-c",i===2?"sleep 45":"while :; do :; done");
    const cg=await command("systemctl","show",parent,"--property=ControlGroup","--value"),root="/sys/fs/cgroup"+cg+"/";
    assert.equal(await command("cat",root+"cpu.max"),"50000 100000");
    assert.equal(await command("cat",root+"memory.max"),String(initial.memoryBytes));
    const ids=await Promise.all(children.map(c=>command("docker","inspect","--format","{{.Id}}",c)));
    const before=await command("ls",root);assert.ok(before.includes(ids[0])&&before.includes(ids[1])&&!before.includes(ids[2]));
    await new Promise(r=>setTimeout(r,600));
    assert.ok(Number(/nr_throttled (\d+)/.exec(await command("cat",root+"cpu.stat"))?.[1])>0);
    await assert.rejects(groups.change(engine,name,children.slice(0,2),name,{memoryBytes:1},()=>assert.fail("must not commit")),/高于新上限/);
    assert.equal(await command("cat",root+"memory.max"),String(initial.memoryBytes));
    const next={cpuCores:0.75,memoryBytes:384*1024**2};
    await groups.change(engine,name,children.slice(0,2),name,next,()=>budgets.set(name,next));
    assert.equal(await command("cat",root+"cpu.max"),"75000 100000");assert.equal(await command("cat",root+"memory.max"),String(next.memoryBytes));
    for(const [i,c] of children.entries())assert.equal(await command("docker","inspect","--format","{{.Id}} {{.State.Running}}",c),ids[i]+" true");
  } finally {
    for(const c of children)await command("docker","rm","-f",c).catch(()=>{});
    if(units.length)for(const u of [...units,units[0].split("-")[0]+".slice"]){
      await command("systemctl","revert",u).catch(()=>{});await command("systemctl","stop",u).catch(()=>{});
    }
  }
});
