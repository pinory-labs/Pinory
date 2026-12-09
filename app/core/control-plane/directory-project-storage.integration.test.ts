import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resourcesDir } from "../paths.ts";
import { createSupervisorPolicy } from "../security/sandbox/supervisor-policy.ts";
import { createSystemPrincipal } from "../security/broker.ts";
import { join } from "node:path";
import test from "node:test";
import { NativeProjectStorage, poolFormat } from "./native-project-storage.ts";
import { StoragePoolActivation } from "./storage-pool-activation.ts";
import { projectStorageFailure } from "../project-storage-policy.ts";

test("select only supported storage families",()=>{
  assert.deepEqual([0x9123683en,0x58465342n,0xef53n,0x794c7630n].map(poolFormat),["btrfs","xfs","ext4",undefined]);
});
const mount=process.env.PINORY_TEST_DIRECTORY_POOL;
test("directory quota: activate, share space, resize without copying, retire original only",{
  skip:!mount||process.platform!=="linux" ? "requires a disposable Linux project-quota mount" : false
},async()=>{
  const parent=await mkdtemp(join(mount!,"host-")),root=join(parent,"pool"), mib=1024**2;
  const activation=new StoragePoolActivation(root);
  const first=await activation.status();
  if(process.env.PINORY_TEST_EXEMPT==="1"){
    assert.equal(first.state,"quota-exempt"); await assert.rejects(stat(root),{code:"ENOENT"}); return;
  }
  if(process.env.PINORY_TEST_QUOTA_OFF==="1"){
    assert.equal(first.state,"quota-off"); await assert.rejects(stat(root),{code:"ENOENT"}); return;
  }
  assert.equal(first.state,"ready",JSON.stringify(first));
  // Simulate the previous host exiting after assigning its probe a hard limit.
  const staging=join(root,".quota-probe");
  await mkdir(staging,{recursive:true,mode:0o700});
  const interrupted=spawnSync("/usr/bin/python3",["-ISB",join(resourcesDir,"project-storage","linux-quota.py")],{
    input:JSON.stringify({root:staging,pool:first.pool,key:first.pool,op:"prepare",bytes:mib}),encoding:"utf8"
  });
  assert.equal(interrupted.status,0,interrupted.stderr);
  const priorProbe=JSON.parse(await readFile(join(staging,".project-identities",first.pool!),"utf8"));
  const enabled=await activation.enable(first.pool!,first.bytes!);
  assert.equal(enabled.state,"enabled",JSON.stringify(enabled));
  await assert.rejects(stat(staging),{code:"ENOENT"});
  const priorQuota=spawnSync("/usr/bin/python3",["-ISB","-c",
    "import runpy,sys,json; h=runpy.run_path(sys.argv[1]); print(json.dumps(h['Pool'](sys.argv[2]).read(int(sys.argv[3]))))",
    join(resourcesDir,"project-storage","linux-quota.py"),root,priorProbe.id],{encoding:"utf8"});
  assert.equal(priorQuota.status,0,priorQuota.stderr);
  assert.deepEqual(JSON.parse(priorQuota.stdout),[0,0,0,false]);
  assert.deepEqual(await new StoragePoolActivation(root).status(),enabled);
  const storage=new NativeProjectStorage(root),id=randomUUID(),other=randomUUID();
  const a=await storage.prepare(id,4*mib), b=await storage.prepare(other,4*mib);
  await assert.rejects(storage.resize(id,4*mib+1));
  assert.equal((await storage.usage(id)).limitBytes,BigInt(4*mib));
  const policy=createSupervisorPolicy({executable:"/bin/touch",arguments:[],cwd:"/workspace",projectDir:a.workspace,
    projectTarget:"/workspace",env:{},requestId:"quota-policy-test",constraints:{network:"deny",globalAccess:"deny"},
    principal:createSystemPrincipal({projectId:id,projectPath:a.workspace,chain:[{kind:"user",id:"owner"}]}),
    writableMounts:[{source:a.workspace,target:"/workspace"}]});
  const filter=join(parent,"policy.bpf");
  await writeFile(filter,Buffer.from(policy.seccompProgram,"base64"));
  async function filtered(command:string,args:string[]){
    const fd=await open(filter,"r");
    try{return spawnSync("bwrap",["--bind","/","/","--seccomp","3","--",command,...args],
      {stdio:["ignore","pipe","pipe",fd.fd],encoding:"utf8",env:{...process.env,LC_ALL:"C"}});}
    finally{await fd.close();}
  }
  assert.equal((await filtered("touch",[join(a.workspace,"ordinary")])).status,0);
  // Request the existing project ID on a directory that already has it. This
  // tests the policy decision without changing any file's accounting identity.
  const projectReceipt=await storage.retirementIdentity(id);
  const blocked=await filtered("chattr",["-p",projectReceipt.id,a.workspace]);
  assert.notEqual(blocked.status,0); assert.match(blocked.stderr,/Operation not permitted/);
  const data=join(a.workspace,"original");
  await writeFile(data,Buffer.alloc(mib,23),{flush:true});
  const before=await stat(data);
  await writeFile(join(a.privateFiles,"bot"),Buffer.alloc(mib,16),{flush:true});
  assert.ok((await storage.usage(id)).usedBytes >= 2n*BigInt(mib));
  const excess=join(a.workspace,"excess"), content=Buffer.alloc(4*mib,5);
  await assert.rejects(writeFile(excess,content,{flush:true}),e=>!!projectStorageFailure(e));
  await writeFile(join(b.workspace,"unrelated"),Buffer.alloc(mib),{flush:true});
  await storage.resize(id,8*mib);
  await writeFile(excess,content,{flush:true});
  await writeFile(join(a.privateFiles,"new"),Buffer.alloc(mib),{flush:true});
  assert.equal((await stat(data)).ino,before.ino);
  await storage.resize(id,2*mib);
  assert.equal((await readFile(data))[0],23);
  const receipt=await storage.retirementIdentity(id);
  await assert.rejects(storage.retire(id,{...receipt,uuid:randomUUID()}));
  await storage.retire(id,receipt); await storage.retire(id,receipt);
  await assert.rejects(stat(a.workspace),{code:"ENOENT"});
  assert.equal((await stat(join(b.workspace,"unrelated"))).size,mib);
});
