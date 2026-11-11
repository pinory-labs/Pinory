import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ApprovalQueue, type DeferredApproval } from "./approval.ts";
import { CapabilityBroker,createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";

test("background permission survives queue recreation, deduplicates and requires durable approval",async()=>{
  const root=mkdtempSync(join(tmpdir(),"deferred-")),policy=createDefaultSecurityPolicy([root]);policy.approvalMode="manual";
  let rows: DeferredApproval[] = [];
  const store = { load: () => structuredClone(rows), save: (next: DeferredApproval[]) => { rows = structuredClone(next); } };
  const broker=new CapabilityBroker({policy}),queue=new ApprovalQueue(broker,100,store);
  const request={capability:"process.exec" as const,operation:"execute",interactive:false,principal:createSystemPrincipal({projectId:root,projectPath:root,taskId:"task-a",chain:[{kind:"plugin",id:"fixture"}]}),resource:{kind:"command" as const,executable:"fixture",cwd:root}};
  assert.equal((await queue.request(request,100,undefined,false)).effect,"deny");
  await queue.request(request,100,undefined,false);assert.equal(queue.list().length,0);assert.equal(queue.deferred().length,1);
  const restored=new ApprovalQueue(broker,100,store),row=restored.deferred()[0]!;assert.equal(row.expiresAt,null);
  assert.throws(()=>restored.approve(row.id,"once"),/任务或项目/);
  restored.approve(row.id,"task");assert.equal(restored.deferred().length,0);
  assert.equal((await restored.request(request,100,undefined,false)).effect,"allow");
});
