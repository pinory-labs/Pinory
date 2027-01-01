import { supervisorProcessStart } from "../../security/sandbox/task-supervisor.ts";

/** Inspect only the requested Supervisor receipts, against one /proc snapshot. */
export const containerTaskProcessUsage = `
const supervisorProcessStart=${supervisorProcessStart.toString()};
const fs=require('node:fs'),cp=require('node:child_process'),ids=process.argv.slice(1);
if(ids.length>24||ids.some(id=>!/^[a-f0-9-]{36}$/i.test(id)))throw Error('Invalid task identities');
const exited={state:'exited',scope:'task-tree'},results=Object.create(null),owners=new Map();
for(const id of ids){
  try{
    const owner=JSON.parse(fs.readFileSync('/tmp/pinory-tasks/'+id+'.json','utf8'));
    if(!Number.isInteger(owner.supervisor)||owner.supervisor<2||!/^\\d+$/.test(owner.supervisorStart))throw Error('Invalid task receipt');
    if(supervisorProcessStart(owner.supervisor,fs)===owner.supervisorStart)owners.set(id,owner);else results[id]=exited;
  }catch(e){results[id]=e.code==='ENOENT'?exited:null}
}
if(!owners.size){console.log(JSON.stringify(results));process.exit(0)}
const hz=Number(cp.execFileSync('getconf',['CLK_TCK'],{encoding:'utf8',timeout:1000})),page=Number(cp.execFileSync('getconf',['PAGESIZE'],{encoding:'utf8',timeout:1000}));
if(!(hz>0&&page>0))throw Error('Invalid kernel accounting units');
const all=new Map(),parents=new Map();
for(const name of fs.readdirSync('/proc')){
  if(!/^\\d+$/.test(name))continue;
  try{
    const raw=fs.readFileSync('/proc/'+name+'/stat','utf8'),end=raw.lastIndexOf(') '),v=raw.slice(end+2).trim().split(/\\s+/);
    if(v[0]==='Z')continue;
    const p={pid:Number(name),parentPid:Number(v[1]),name:raw.slice(raw.indexOf('(')+1,end),rssBytes:Number(v[21])*page,cpuTimeMs:(Number(v[11])+Number(v[12]))*1000/hz};
    all.set(p.pid,p);const children=parents.get(p.parentPid)||[];children.push(p.pid);parents.set(p.parentPid,children);
  }catch(e){if(!['ENOENT','ESRCH','EACCES'].includes(e.code))throw e}
}
for(const [id,owner] of owners){
  if(!all.has(owner.supervisor)||supervisorProcessStart(owner.supervisor,fs)!==owner.supervisorStart){results[id]=exited;continue}
  const seen=new Set(),queue=[owner.supervisor],rows=[];let rssBytes=0,cpuTimeMs=0;
  for(const pid of queue){
    if(seen.has(pid))continue;
    const p=all.get(pid);seen.add(pid);rssBytes+=p.rssBytes;cpuTimeMs+=p.cpuTimeMs;
    if(rows.length<200)rows.push(p);
    for(const child of parents.get(pid)||[])queue.push(child);
  }
  results[id]={state:'running',scope:'task-tree',rootPid:owner.supervisor,rssBytes,cpuTimeMs,processes:rows,totalProcesses:seen.size,truncated:seen.size>rows.length};
}
console.log(JSON.stringify(results));
`;
