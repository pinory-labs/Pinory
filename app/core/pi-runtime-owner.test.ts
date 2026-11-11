import assert from 'node:assert/strict';
import test from 'node:test';
import { PiRuntimeOwner } from './pi-runtime-owner.ts';

test('Pi resource owner rejects late work and disposes every owner despite one cleanup failure', async () => {
  const owner = new PiRuntimeOwner(), stopped: string[] = [];
  owner.own(async () => { stopped.push('failed'); throw new Error('cleanup failed'); });
  owner.own(async () => { stopped.push('other'); });
  const disposing = owner.dispose();
  assert.equal(disposing, owner.dispose());
  await assert.rejects(disposing, AggregateError);
  assert.deepEqual(stopped, ['failed', 'other']);
  assert.ok(owner.signal.aborted && owner.shutdownSignal.aborted);
  assert.throws(() => owner.own(async () => {}), /shutting down/);
});

test('native callback retirement unregisters resources without starting idle timers', async () => {
  const owner = new PiRuntimeOwner();
  const release = owner.own(async () => { throw new Error('retired resource must not be stopped again'); });
  release(); release();
  await owner.dispose();
  assert.ok(owner.signal.aborted && owner.shutdownSignal.aborted);
});
