import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { NativeFilesystem, type DirectoryPageInput } from './native-filesystem.ts';
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const request = (path: string, extra: Partial<DirectoryPageInput> = {}): DirectoryPageInput =>
  ({ owner: 'bound-app', source: 'source-one', path, local: false, limit: 37, ...extra });

test('native directory cursors enumerate once, bind ownership, rotate and release actual workers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-directory-pages-')), pages = new NativeFilesystem();
  t.after(async () => { await pages.close(); await rm(root, { recursive: true, force: true }); });
  for (let i = 0; i < 513; i++) writeFileSync(join(root, 'file-' + i + '.txt'), String(i));
  writeFileSync(join(root, '.hidden'), 'hidden'); mkdirSync(join(root, 'folder'));
  assert.deepEqual(pages.status(), { workers: 0, busy: 0, cursors: 0, retiring: 0 });
  const first = await pages.read(request(root)); assert.equal(first.entries.length, 37); assert.ok(first.nextCursor);
  const cursor = first.nextCursor;
  for (const changed of [{ owner: 'other-app' }, { source: 'other-source' }, { path: join(root, 'folder') }, { showHidden: true }])
    await assert.rejects(pages.read(request(root, { cursor, ...changed })), { code: 'DIRECTORY_CURSOR_EXPIRED' });
  const second = await pages.read(request(root, { cursor }));
  await assert.rejects(pages.read(request(root, { cursor })), { code: 'DIRECTORY_CURSOR_EXPIRED' });
  const entries = [...first.entries, ...second.entries]; let next = second.nextCursor;
  while (next) { const page = await pages.read(request(root, { cursor: next })); entries.push(...page.entries); next = page.nextCursor; }
  assert.equal(entries.length, 514); assert.equal(new Set(entries.map(entry => entry.name)).size, 514);
  assert.equal(entries.some(entry => entry.name === '.hidden'), false);
  assert.ok(entries.some(entry => entry.name === 'folder' && entry.directory));
  await pages.close(); assert.equal(pages.status().workers, 0);
});

test('native cursor idle expiry and source invalidation close handles without another request', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-directory-expiry-'));
  writeFileSync(join(root, 'one'), '1'); writeFileSync(join(root, 'two'), '2');
  const pages = new NativeFilesystem({ idleMs: 35 });
  t.after(async () => { await pages.close(); await rm(root, { recursive: true, force: true }); });
  const first = await pages.read(request(root, { limit: 1 })); assert.ok(first.nextCursor);
  await pause(100);
  assert.equal(pages.status().cursors, 0);
  await assert.rejects(pages.read(request(root, { cursor: first.nextCursor })), { code: 'DIRECTORY_CURSOR_EXPIRED' });
  const second = await pages.read(request(root, { limit: 1 })); pages.invalidateSource('source-one');
  await assert.rejects(pages.read(request(root, { cursor: second.nextCursor })), { code: 'DIRECTORY_CURSOR_EXPIRED' });
});

test('scoped native readers reuse one worker across directories and release their authority-free handle', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-directory-scope-'));
  const nested = join(root, 'nested'); mkdirSync(nested);
  writeFileSync(join(root, 'one'), '1'); writeFileSync(join(root, 'two'), '2'); writeFileSync(join(nested, 'inside'), '3');
  const pages = new NativeFilesystem({ maxWorkers: 1, localReserve: 0 });
  t.after(async () => { await pages.close(); await rm(root, { recursive: true, force: true }); });
  let retained: ((path: string, options: { limit: number }) => Promise<unknown>) | undefined;
  await pages.withReader(request(root), async read => {
    retained = read;
    const first = await read(root, { limit: 1 }); assert.equal(first.entries.length, 1); assert.equal(first.done, false);
    await assert.rejects(pages.read(request(root, { source: 'another-source' })), { code: 'DIRECTORY_BUSY' });
    const second = await read(nested, { limit: 10 }); assert.deepEqual(second.entries.map(entry => entry.name), ['inside']); assert.equal(second.done, true);
    const reopened = await read(root, { limit: 10 }); assert.equal(reopened.entries.length, 3); assert.equal(reopened.done, true);
    assert.deepEqual(pages.status(), { workers: 1, busy: 0, cursors: 0, retiring: 0 });
  });
  await assert.rejects(retained!(root, { limit: 1 }), { code: 'DIRECTORY_CLOSED' });
  await pages.close(); assert.equal(pages.status().workers, 0);
});

/** Controlled uninterruptible OS simulation: terminate does not resolve until
 * finishExit. This proves accounting, not real disconnected-NAS behavior. */
class StalledWorker extends EventEmitter {
  private path = ''; private end!: () => void;
  private readonly ended = new Promise<number>(resolve => { this.end = () => resolve(0); });
  ref() { return this; } unref() { return this; }
  postMessage(input: { path: string; file?: boolean }) { this.path = input.path; if (input.path === 'healthy-local') queueMicrotask(() => this.emit('message', { entries: [], done: true, ...(input.file ? { file: { bytes: new Uint8Array([111,107]), version: 'local-version' } } : {}) })); }
  terminate() { if (this.path === 'healthy-local') queueMicrotask(() => this.finishExit()); return this.ended; }
  finishExit() { this.emit('exit', 0); this.end(); }
}
test('stalled sources cannot exhaust reserved local capacity or multiply workers on retries', async () => {
  const workers: StalledWorker[] = [];
  const pages = new NativeFilesystem({ maxWorkers: 3, localReserve: 1, timeoutMs: 35, createWorker: () => {
    const worker = new StalledWorker(); workers.push(worker); return worker as unknown as Worker;
  } });
  try {
    const first = pages.read(request('stalled-one'));
    const second = pages.read(request('stalled-two', { source: 'source-two' }));
    const results = Promise.allSettled([first, second]);
    await pause(5);
    await assert.rejects(pages.read(request('stalled-three', { source: 'source-three' })), { code: 'DIRECTORY_BUSY' });
    const local = await pages.read(request('healthy-local', { source: 'local', local: true })); assert.deepEqual(local.entries, []);
    for (const result of await results) { assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert.equal(result.reason.code, 'DIRECTORY_TIMEOUT'); }
    await pause(5); assert.equal(pages.status().workers, 2); assert.equal(pages.status().retiring, 2);
    await assert.rejects(pages.read(request('stalled-one')), { code: 'DIRECTORY_OFFLINE' });
    await assert.rejects(pages.read(request('new-source', { source: 'source-four' })), { code: 'DIRECTORY_BUSY' });
    assert.equal(workers.length, 3, 'timeouts must not pretend the old threads exited');
  } finally { workers.forEach(worker => worker.finishExit()); await pages.close(); }
});

test('file and directory reads share physical slots and reserve local work during a stalled read', async () => {
  const workers: StalledWorker[] = [];
  const pool = new NativeFilesystem({ maxWorkers: 2, localReserve: 1, timeoutMs: 150, createWorker: () => {
    const worker = new StalledWorker(); workers.push(worker); return worker as unknown as Worker;
  } });
  try {
    const stopped = pool.readFile(request('stalled-file'));
    const stoppedResult = Promise.allSettled([stopped]);
    await pause(5);
    await assert.rejects(pool.read(request('another-remote', { source: 'another' })), { code: 'DIRECTORY_BUSY' });
    const local = await pool.readFile(request('healthy-local', { source: 'local', local: true }));
    assert.equal(Buffer.from(local.bytes).toString(), 'ok');
    assert.equal(local.version, 'local-version');
    await pause(5);
    pool.invalidateSource('source-one');
    const [result] = await stoppedResult;
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.equal(result.reason.code, 'DIRECTORY_REVOKED');
    assert.equal(pool.status().retiring, 1);
    await assert.rejects(pool.readFile(request('remote-retry')), { code: 'DIRECTORY_BUSY' });
    const directory = await pool.read(request('healthy-local', { source: 'local', local: true }));
    assert.deepEqual(directory.entries, []);
  } finally { for (const worker of workers) worker.finishExit(); await pool.close(); }
});

test('real file Workers transfer bytes, reuse briefly, expire and enforce the file cap', async t => {
  let created = 0;
  const root = mkdtempSync(join(tmpdir(), 'pinory-file-worker-')), pool = new NativeFilesystem({ idleMs: 100, createWorker: () => {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    created++; return new Worker(new URL('./native-filesystem-worker.' + extension, import.meta.url), { execArgv: ['--experimental-strip-types'] });
  } });
  t.after(async () => { await pool.close(); await rm(root, { recursive: true, force: true }); });
  const file = join(root, 'file'), expected = Buffer.alloc(131_073, 0xb6);
  writeFileSync(file, expected);
  const result = await pool.readFile(request(file, { local: true }));
  assert.deepEqual(Buffer.from(result.bytes), expected);
  const nextFile = join(root, 'another'); writeFileSync(nextFile, 'changed path, same owner');
  const next = await pool.readFile(request(nextFile, { local: true }));
  assert.equal(Buffer.from(next.bytes).toString(), 'changed path, same owner');
  assert.equal(created, 1, 'content is fresh but execution is reused for the same owner/source');
  await pause(180); assert.equal(pool.status().workers, 0, 'file-only work has its own idle expiry');
  writeFileSync(file, Buffer.alloc(15 * 1024 * 1024 + 1));
  await assert.rejects(pool.readFile(request(file, { local: true })), { code: 'FILE_TOO_LARGE' });
  await pool.close();
  assert.deepEqual(pool.status(), { workers: 0, busy: 0, cursors: 0, retiring: 0 });
});

test('cancel and revoke reject in-flight reads while retaining physical budgets until exit', async () => {
  const workers: StalledWorker[] = []; const pages = new NativeFilesystem({ timeoutMs: 1_000, createWorker: () => {
    const worker = new StalledWorker(); workers.push(worker); return worker as unknown as Worker;
  } });
  try {
    const controller = new AbortController(), read = pages.read(request('stalled', { signal: controller.signal }));
    const cancelled = assert.rejects(read, /stop now/); await pause(5); controller.abort(new Error('stop now')); await cancelled;
    assert.equal(pages.status().retiring, 1);
    const second = pages.read(request('other', { source: 'other' })), revoked = assert.rejects(second, { code: 'DIRECTORY_REVOKED' });
    await pause(5); pages.invalidateSource('other'); await revoked;
    assert.equal(pages.status().retiring, 2); assert.equal(pages.status().busy, 0);
  } finally { workers.forEach(worker => worker.finishExit()); await pages.close(); }
});
