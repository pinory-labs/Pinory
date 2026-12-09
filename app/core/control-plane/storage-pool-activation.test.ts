import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { StoragePoolActivation } from "./storage-pool-activation.ts";
import { BtrfsProjectStorage } from "./btrfs-project-storage.ts";
import { projectStorageFailure } from "../project-storage-policy.ts";

test("native Windows cannot advertise or enable a project quota", {skip:process.platform!=="win32"},async()=>{
  const pool=new StoragePoolActivation("X:/nonexistent");
  assert.deepEqual(await pool.status(),{state:"platform"});
  assert.deepEqual(await pool.enable(randomUUID(),1024**3),{state:"platform"});
});

const mount=process.env.PINORY_TEST_ACTIVATION_MOUNT;
test("offline quotas: inspect without mutation, enable, restart, enforce, replay",{skip:!mount||process.platform!=="linux"},async()=>{
  // Must be a disposable pool initially mounted without quotas.
  const root=join(await mkdtemp(join(mount!,"service-")),"pool");
  const pool=new StoragePoolActivation(root);
  const first=await pool.status();
  assert.equal(first.state,"ready",JSON.stringify(first));
  assert.ok(first.pool);
  await assert.rejects(stat(root),{code:"ENOENT"});
  await pool.enable(randomUUID(),1024**2);
  await assert.rejects(stat(root),{code:"ENOENT"});
  const requested=first.bytes!;
  let active=await pool.enable(first.pool,requested);
  for(let i=0;active.state==="checking"&&i<15;i++){
    await new Promise(r=>setTimeout(r,1000));
    active=await pool.enable(first.pool,requested);
  }
  assert.deepEqual(active,{state:"enabled",pool:first.pool,bytes:requested});
  const restarted=new StoragePoolActivation(root);
  assert.deepEqual(await restarted.status(),active);
  assert.deepEqual(await restarted.enable(first.pool,requested),active);
  const driver=new BtrfsProjectStorage(root), id=randomUUID();
  const project=await driver.prepare(id,2*1024**2);
  assert.equal((await driver.usage(id)).limitBytes,2n*1024n**2n);
  await assert.rejects(writeFile(join(project.workspace,"excess"),randomBytes(4*1024**2),{flush:true}),e=>projectStorageFailure(e)==="quota");
});
