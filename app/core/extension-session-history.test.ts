import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import { addProject, deleteProject } from "./project-store.ts";
import {defaultProjectAgentId,createProjectAgent} from "./project-agents.ts";
import {closeAgentStates} from "./agent-state.ts";
import {projectSessionDir} from "./paths.ts";
import {listExtensionHistory,readExtensionHistory} from "./extension-session-history.ts";

test("history binds registered project Agents, paginates metadata and reads exact UTF-8 chunks",async t=>{
  const root=mkdtempSync(join(tmpdir(),"pinory-history-contract-")),project=addProject(root),first=defaultProjectAgentId(root),other=createProjectAgent(root,"Other","Check").id;
  t.after(()=>{closeAgentStates();deleteProject(project.id,"keepData");rmSync(root,{recursive:true,force:true});});
  const dir=projectSessionDir(root,first);mkdirSync(dir,{recursive:true});
  const text="中文😀\nASCII\n";
  writeFileSync(join(dir,"2026-11-10_one.jsonl"),text);writeFileSync(join(dir,"2026-11-11_two.jsonl"),"two");
  const page=await listExtensionHistory(root,{agentId:first,limit:1});
  assert.equal(page.entries[0].id,"one");assert.ok(page.nextCursor);
  assert.equal((await listExtensionHistory(root,{agentId:first,limit:1,cursor:page.nextCursor})).entries[0].id,"two");
  let offset=0,restored="";while(offset<Buffer.byteLength(text)){const part=await readExtensionHistory(root,{agentId:first,sessionId:"one",offset,limit:1});assert.ok(part.nextOffset>offset);assert.doesNotMatch(part.text,/\uFFFD/);restored+=part.text;offset=part.nextOffset;}
  assert.equal(restored,text);
  assert.deepEqual((await listExtensionHistory(root,{agentId:other})).entries,[]);
  await assert.rejects(readExtensionHistory(root,{agentId:other,sessionId:"one"}),/ENOENT|不存在/);
  await assert.rejects(readExtensionHistory(root,{agentId:first,sessionId:"../one"}),/无效/);
  await assert.rejects(listExtensionHistory(root,{agentId:"unregistered"}),/Agent/);
  const secondDir=projectSessionDir(root,other);rmSync(secondDir,{recursive:true,force:true});
  symlinkSync(dir,secondDir,process.platform==="win32"?"junction":"dir");
  await assert.rejects(listExtensionHistory(root,{agentId:other}),/所属 Agent/);
});
