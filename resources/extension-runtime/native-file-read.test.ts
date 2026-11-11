import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readNativeFile, MAX_NATIVE_FILE_BYTES } from './native-file-read.ts';
import { fileVersion } from './server-files.ts';
import { execFileSync } from 'node:child_process';

test('native reads preserve exact bytes and versions at the limit and release descriptors', t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-native-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'bytes'), expected = Buffer.alloc(65_537, 0xa5);
  writeFileSync(path, expected);
  const result = readNativeFile(path, expected.length);
  assert.deepEqual(Buffer.from(result.bytes), expected);
  assert.equal(result.bytes.byteOffset, 0);
  assert.equal(result.bytes.buffer.byteLength, expected.length);
  assert.equal(result.version, fileVersion(expected));
  assert.throws(() => readNativeFile(path, expected.length - 1), { code: 'FILE_TOO_LARGE' });
  writeFileSync(path, '');
  assert.equal(readNativeFile(path).bytes.length, 0);
  rmSync(path);
});

test('a FIFO is rejected without waiting for a writer', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-native-read-fifo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fifo = join(root, 'fifo'); execFileSync('mkfifo', [fifo]);
  assert.throws(() => readNativeFile(fifo), { code: 'FILE_NOT_REGULAR' });
});

test('native reads reject non-files, final symlinks and invalid allocation limits', t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-native-read-kind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'folder'); mkdirSync(folder);
  assert.throws(() => readNativeFile(folder));
  for (const limit of [0, -1, 1.5, NaN, Infinity, MAX_NATIVE_FILE_BYTES + 1]) assert.throws(() => readNativeFile(folder, limit), /Invalid native/);
  if (process.platform !== 'win32') {
    const file = join(root, 'file'), link = join(root, 'link');
    writeFileSync(file, 'secret'); symlinkSync(file, link);
    assert.throws(() => readNativeFile(link), { code: 'ELOOP' });
    assert.throws(() => readNativeFile('/dev/zero'), { code: 'FILE_NOT_REGULAR' });
  }
});
