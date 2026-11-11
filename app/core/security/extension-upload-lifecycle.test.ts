import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkerExtensionApi, type WorkerExtensionApiContext } from './extension-worker-api.ts';
import type { WorkerRpc } from './worker-rpc.ts';

const context = { projectDir: '/project', pluginId: 'fixture', pluginPath: '/package', resource: { kind: 'app' }, config: {}, data: { project: '/private' } } as WorkerExtensionApiContext;

test('cancelled upload releases RPC ownership without waiting for an uncooperative iterator return', async () => {
  let returned = 0;
  const rpc = { call: async () => { throw new Error('cancelled'); } } as unknown as WorkerRpc;
  const bridge = createWorkerExtensionApi(rpc, context);
  const body = { [Symbol.asyncIterator]() { return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}), return: () => { returned++; return new Promise<IteratorResult<Uint8Array>>(() => {}); } }; } };
  const result = await Promise.race([bridge.api.files.upload({path:'result', body}).then(() => 'unexpected', error => error.message), delay(500).then(() => 'timed out')]);
  assert.equal(result, 'cancelled'); assert.equal(returned, 1);
  await bridge.stop();
});

test('worker stop closes active uploads once and does not let iterator cleanup exceptions escape', async () => {
  let finish!: () => void, uploadId = '', returned = 0;
  const rpc = { call: async (_method: string, value: any) => { uploadId=value.id; await new Promise<void>(done => { finish=done; }); return {path:'result',bytes:0}; } } as unknown as WorkerRpc;
  const bridge=createWorkerExtensionApi(rpc,context);
  const body={ [Symbol.asyncIterator]() { return { next:async()=>({done:true as const,value:undefined}), return:()=>{returned++;throw new Error('extension cleanup');} }; } };
  const upload=bridge.api.files.upload({path:'result',body});
  assert.equal(bridge.accepts('files.upload.pull',{id:uploadId}),true);
  await bridge.stop(); assert.equal(bridge.accepts('files.upload.pull',{id:uploadId}),false); assert.equal(returned,1);
  finish(); await upload;
  assert.equal(returned,1);
});
