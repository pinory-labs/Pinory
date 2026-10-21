import assert from 'node:assert/strict';
import test from 'node:test';
import compaction, { getCompactionRuntimeState } from './index.ts';

test('repeated compaction failures recover after bounded backoff, manual retry and model switch', () => {
  const handlers: Record<string, Function> = {};
  compaction({ on: (name: string, handler: Function) => { handlers[name] = handler; } } as any);
  let now = 1000;
  const previousNow = Date.now;
  Date.now = () => now;
  const ctx = { sessionManager: { getSessionId: () => 'backoff-fixture' }, model: { provider: 'fixture', id: 'a' }, getContextUsage: () => ({ tokens: 10 }) };
  try {
    handlers.session_start!({}, ctx);
    for (let i = 0; i < 4; i++) {
      assert.equal(handlers.session_before_compact!({ reason: 'threshold' }, ctx), undefined);
      handlers.session_compact_failed!({ reason: 'threshold' }, ctx);
      assert.deepEqual(handlers.session_before_compact!({ reason: 'threshold' }, ctx), { cancel: true });
      assert.equal(getCompactionRuntimeState('backoff-fixture').paused, true);
      now += 120001;
      assert.equal(getCompactionRuntimeState('backoff-fixture').paused, false);
    }
    handlers.session_compact_failed!({ reason: 'threshold' }, ctx);
    assert.equal(handlers.session_before_compact!({ reason: 'manual' }, ctx), undefined);
    ctx.model.id = 'b';
    assert.equal(handlers.session_before_compact!({ reason: 'threshold' }, ctx), undefined);
    assert.equal(getCompactionRuntimeState('backoff-fixture').consecutiveFailures, 0);
    handlers.session_compact!({ reason: 'manual', compactionEntry: { tokensBefore: 100 } }, ctx);
    assert.equal(getCompactionRuntimeState('backoff-fixture').paused, false);
  } finally {
    Date.now = previousNow;
    handlers.session_shutdown!({}, ctx);
  }
});
