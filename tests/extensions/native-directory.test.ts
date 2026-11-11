import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { NativeDirectoryHandle, nativeEntryMetadata, type NativeDirectoryOptions } from '../../resources/extension-runtime/native-directory.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pinory-native-handle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['first.txt', 'second.txt', 'third.txt', '.hidden']) writeFileSync(join(root, name), name);
  mkdirSync(join(root, '.pi')); mkdirSync(join(root, '.git')); mkdirSync(join(root, 'folder'));
  return root;
}
function readAll(handle: NativeDirectoryHandle, options: NativeDirectoryOptions) {
  const names: string[] = [];
  for (;;) { const page = handle.read(options); names.push(...page.entries.map(entry => entry.name)); if (page.done) return names.sort(); }
}
test('shared native enumeration keeps consumer filters separate and continues the same handle', t => {
  const root = fixture(t), ordinary = new NativeDirectoryHandle(root), app = new NativeDirectoryHandle(root), source = new NativeDirectoryHandle(root);
  t.after(() => { ordinary.close(); app.close(); source.close(); });
  assert.deepEqual(readAll(ordinary, { limit: 1 }), ['first.txt', 'folder', 'second.txt', 'third.txt']);
  assert.deepEqual(readAll(app, { limit: 2, visibleHiddenNames: ['.pi'] }), ['.pi', 'first.txt', 'folder', 'second.txt', 'third.txt']);
  assert.deepEqual(readAll(source, { limit: 2, showHidden: true, excludeNames: ['.PI', '.git'] }), ['.hidden', 'first.txt', 'folder', 'second.txt', 'third.txt']);
  assert.throws(() => source.read({ limit: 1 }), /closed/);
});
test('native metadata never follows a directory link into another location', t => {
  const root = fixture(t), target = join(root, 'folder');
  writeFileSync(join(target, 'private.txt'), 'not a sibling');
  const alias = join(root, 'alias'); symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const handle = new NativeDirectoryHandle(root); t.after(() => handle.close());
  assert.equal(readAll(handle, { limit: 2, showHidden: true }).includes('alias'), false);
  assert.throws(() => nativeEntryMetadata(alias), { code: 'NATIVE_ENTRY_KIND_UNSUPPORTED' });
  assert.equal(nativeEntryMetadata(join(target, 'private.txt')).size, 13);
});
test('native handles validate limits and can be explicitly closed before directory removal', t => {
  const root = fixture(t), handle = new NativeDirectoryHandle(root); t.after(() => handle.close());
  for (const limit of [0, -1, 501, 1.5, NaN]) assert.throws(() => handle.read({ limit }), /page size/);
  handle.read({ limit: 1 }); handle.close(); handle.close();
  rmSync(root, { recursive: true });
  assert.throws(() => handle.read({ limit: 1 }), /closed/);
});
