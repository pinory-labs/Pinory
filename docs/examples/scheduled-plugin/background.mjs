import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

function interval(host) {
  const state=host.extensions.readConfigState(host.cwd,host.extensionId);
  return Math.max(1,Number(state.effective.intervalSeconds)||60)*1000;
}
export async function register({context:{pinory}}) {
  await pinory.background.schedule({serviceId:'tick',planId:'next',dueAt:Date.now()+interval(pinory)});
}
export async function run({context:{pinory},signal,body}) {
  const lease=await pinory.locks.acquire('state',{signal});
  try {
    signal?.throwIfAborted();
    const file=join(pinory.data.default,'example.json');let previous={count:0};
    try { previous=JSON.parse(await readFile(file,'utf8')); } catch(error) { if(error.code!=='ENOENT')throw error; }
    await mkdir(pinory.data.default,{recursive:true});
    await writeFile(file,JSON.stringify({count:previous.count+1,executionId:body.executionId,project:pinory.cwd}));
    return {nextRunAt:Date.now()+interval(pinory)};
  } finally { await pinory.locks.release(lease); }
}
