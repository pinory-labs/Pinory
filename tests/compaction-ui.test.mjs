import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../app/ui/App.ts', import.meta.url), 'utf8');
function section(start, end) { const offset = source.indexOf(start); assert.ok(offset > 0); return source.slice(offset, source.indexOf(end, offset)); }
const actions = section('async function compactSession()', 'function setCompactStatus(');
function setup() {
  const refs = { isCompacting: { value: false }, activeSessionId: { value: 'A' }, notice: { value: '' } };
  const statuses = [], errors = [], refreshed = [];
  let resolve, reject;
  const request = new Promise((res, rej) => { resolve = res; reject = rej; });
  const dependencies = { ...refs, clearCompactError() {}, setCompactStatus: text => statuses.push(text), showCompactError: text => errors.push(text), closeDialog() {},
    refreshActiveRuntime: async () => { refreshed.push(refs.activeSessionId.value); },
    sendAgentCommand: async (_sid, command) => command.type === 'compact' ? request : null,
    isCurrentRuntimeView: (sid, revision) => sid === refs.activeSessionId.value && revision === 0 };
  const code = ts.transpile(`let compactionOperation = null; let runtimeViewRevision = 0; ${actions}
    return { compactSession, abortCompaction };`, { target: ts.ScriptTarget.ES2022 });
  const functions = new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
  return { ...functions, refs, statuses, errors, refreshed, resolve, reject };
}
test('old compaction completion cannot refresh or clear a newly selected session', async () => {
  const state = setup(); const running = state.compactSession();
  state.refs.activeSessionId.value = 'B'; state.refs.isCompacting.value = true;
  state.resolve({}); await running;
  assert.deepEqual(state.refreshed, []);
  assert.equal(state.refs.isCompacting.value, true);
  assert.ok(!state.statuses.includes('已总结'));
});
test('cancellation is not overwritten by the original request rejection', async () => {
  const state = setup(); const running = state.compactSession();
  await state.abortCompaction(); state.reject(new Error('Compaction cancelled')); await running;
  assert.equal(state.statuses.at(-1), '已停止总结');
  assert.deepEqual(state.errors, []);
  assert.equal(state.refs.isCompacting.value, false);
});
