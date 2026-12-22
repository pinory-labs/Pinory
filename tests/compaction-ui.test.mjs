import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../app/ui/app/workspace-controller.ts', import.meta.url), 'utf8');
function section(start, end) { const offset = source.indexOf(start); assert.ok(offset > 0); return source.slice(offset, source.indexOf(end, offset)); }
const actions = section('async function compactSession()', 'function setCompactStatus(');
function setup() {
  const refs = { conversation: { isCompacting: false, activeSessionId: 'A' }, workspace: { notice: '' } };
  const statuses = [], errors = [], refreshed = [];
  let resolve, reject;
  const request = new Promise((res, rej) => { resolve = res; reject = rej; });
  const dependencies = { ...refs, clearCompactError() {}, setCompactStatus: text => statuses.push(text), showCompactError: text => errors.push(text), closeDialog() {},
    refreshActiveRuntime: async () => { refreshed.push(refs.conversation.activeSessionId); },
    sendAgentCommand: async (_sid, command) => command.type === 'compact' ? request : null,
    isCurrentRuntimeView: (sid, revision) => sid === refs.conversation.activeSessionId && revision === 0 };
  const code = ts.transpile(`let compactionOperation = null; let runtimeViewRevision = 0; ${actions}
    return { compactSession, abortCompaction };`, { target: ts.ScriptTarget.ES2022 });
  const functions = new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
  return { ...functions, refs, statuses, errors, refreshed, resolve, reject };
}
test('old compaction completion cannot refresh or clear a newly selected session', async () => {
  const state = setup(); const running = state.compactSession();
  state.refs.conversation.activeSessionId = 'B'; state.refs.conversation.isCompacting = true;
  state.resolve({}); await running;
  assert.deepEqual(state.refreshed, []);
  assert.equal(state.refs.conversation.isCompacting, true);
  assert.ok(!state.statuses.includes('contextSummarized'));
});
test('cancellation is not overwritten by the original request rejection', async () => {
  const state = setup(); const running = state.compactSession();
  await state.abortCompaction(); state.reject(new Error('Compaction cancelled')); await running;
  assert.equal(state.statuses.at(-1), 'summaryStopped');
  assert.deepEqual(state.errors, []);
  assert.equal(state.refs.conversation.isCompacting, false);
});
