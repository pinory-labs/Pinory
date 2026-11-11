import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePiRuntimeDeclarations } from './pi-runtime-contract.ts';

test('Pi declaration boundary rejects malformed, duplicated and unbounded package metadata', () => {
  const tool = { name: 'fixture', label: 'Fixture', description: 'Fixture', parameters: { type: 'object' } };
  assert.doesNotThrow(() => validatePiRuntimeDeclarations({ tools: [tool], events: [{ id: '1', event: 'context' }], commands: [{ name: 'fixture' }] }));
  for (const value of [
    { tools: new Array(129).fill(tool) },
    { tools: [tool, tool] },
    { tools: [{ ...tool, execute: 'package-supplied-callback' }] },
    { tools: [{ ...tool, parameters: [] }] },
    { tools: [], events: [{ id: '1', event: 'message_update' }] },
    { tools: [], events: [{ id: '1', event: 'context' }, { id: '1', event: 'input' }] },
    { tools: [], commands: [{ name: '../invalid' }] },
    { tools: [], commands: 'not-an-array' }
  ]) assert.throws(() => validatePiRuntimeDeclarations(value), /Pi/);
});
