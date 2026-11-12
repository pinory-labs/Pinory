import { supervisorProcessStart } from "../../security/sandbox/task-supervisor.ts";

/** Runs only on explicit inspect, inside the owning container, against one
 * Supervisor receipt. /proc supplies identity and accounting; no App code runs. */
export const containerTaskProcessUsage = `
const supervisorProcessStart=${supervisorProcessStart.toString()};
const fs=require('node:fs'),cp=require('node:child_process'),id=process.argv[1];
if(!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid task identity');
const ended=()=>console.log(JSON.stringify({state:'exited',scope:'task-tree'}));
let owner;try{owner=JSON.parse(fs.readFileSync('/tmp/pinory-tasks/'+id+'.json','utf8'))}catch(e){if(e.code==='ENOENT'){ended();process.exit(0)}throw e}
if(!Number.isInteger(owner.supervisor)||owner.supervisor<2||!/^\\d+$/.test(owner.supervisorStart))throw Error('Invalid task receipt');
if(supervisorProcessStart(owner.supervisor,fs)!==owner.supervisorStart){ended();process.exit(0)}
const hz=Number(cp.execFileSync('getconf',['CLK_TCK'],{encoding:'utf8',timeout:1000})),page=Number(cp.execFileSync('getconf',['PAGESIZE'],{encoding:'utf8',timeout:1000}));
if(!(hz>0&&page>0))throw Error('Invalid kernel accounting units');
const all=[];for(const name of fs.readdirSync('/proc')){if(!/^\\d+$/.test(name))continue;try{const raw=fs.readFileSync('/proc/'+name+'/stat','utf8'),end=raw.lastIndexOf(') '),v=raw.slice(end+2).trim().split(/\\s+/);if(v[0]==='Z')continue;all.push({pid:Number(name),parentPid:Number(v[1]),name:raw.slice(raw.indexOf('(')+1,end),rssBytes:Number(v[21])*page,cpuTimeMs:(Number(v[11])+Number(v[12]))*1000/hz})}catch(e){if(!['ENOENT','ESRCH','EACCES'].includes(e.code))throw e}}
const parents=new Map();for(const p of all){let children=parents.get(p.parentPid);if(!children){children=[];parents.set(p.parentPid,children)}children.push(p.pid)}
const owned=new Set(),queue=[owner.supervisor];for(const pid of queue){if(owned.has(pid))continue;owned.add(pid);queue.push(...parents.get(pid)||[])}
const rows=all.filter(p=>owned.has(p.pid));
if(supervisorProcessStart(owner.supervisor,fs)!==owner.supervisorStart){ended();process.exit(0)}
console.log(JSON.stringify({state:'running',scope:'task-tree',rssBytes:rows.reduce((s,p)=>s+p.rssBytes,0),cpuTimeMs:rows.reduce((s,p)=>s+p.cpuTimeMs,0),processes:rows.slice(0,200),totalProcesses:rows.length,truncated:rows.length>200}));
`;
