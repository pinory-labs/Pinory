import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {isProcessAlive} from '../../resources/extensions/pinory-browser/lib/file-lock.mjs';

// Stop has a bounded synchronous window; a busy Profile retains ownership and
// finishes through the cleanup monitor. Assert actual release before reuse.
export async function stopRuntime(manager, session) {
  const runtime=manager.get(session);
  try { await manager.stop(session); }
  catch(error) { if(!String(error).includes('Profile remains locked')) throw error; }
  await waitForRuntimeCleanup(manager, runtime);
}

export async function waitForRuntimeCleanup(manager, runtime) {
  const deadline=Date.now()+30000;
  while(!runtime.cleaned) {
    assert.ok(Date.now()<deadline,'Browser cleanup did not complete: '+JSON.stringify(runtime.cleanupBlocker));
    await delay(50);
  }
  assert.equal(manager.sessions.has(runtime.session),false);
  if(runtime.mode!=='attached') assert.equal(isProcessAlive(Number(runtime.pid)),false,'Browser process still alive after cleanup');
}
