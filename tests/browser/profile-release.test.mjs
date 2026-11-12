import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserManager, waitForProfileUnlock } from '../../resources/apps/pinory-browser/lib/browser-manager.mjs';

test('shutdown does not report incomplete cleanup as a stopped browser', async t => {
  const manager = Object.create(BrowserManager.prototype);
  manager.sessions = new Map([['pending', { session: 'pending' }]]);
  t.mock.method(manager, 'stop', async () => { throw new Error('Profile remains locked'); });
  assert.deepEqual(await manager.shutdown(), { stopped: 0, preserved: 0, failures: 1 });
  assert.equal(manager.sessions.size, 1);
});

for (const throws of [false, true]) test(`a deferred browser stop retries cleanup after ${throws ? 'a filesystem error' : 'a locked Profile'}`, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // Exercise the lifecycle without touching a real profile or user's registry.
  const manager = Object.create(BrowserManager.prototype);
  const runtime = { session: 'cleanup-retry', mode: 'attached' };
  manager.sessions = new Map([[runtime.session, runtime]]);
  let attempts = 0;
  t.mock.method(manager, 'finishCleanup', async value => {
    attempts++;
    if (attempts === 1) { if (throws) throw new Error('fixture Profile busy'); return false; }
    value.cleaned = true; manager.sessions.delete(value.session);
    clearInterval(value.healthTimer); value.healthTimer = null;
    return true;
  });
  try {
    await assert.rejects(manager.stop(runtime.session, { force: true }), /Profile|busy/);
    assert.equal(runtime.stopping, true);
    assert.ok(runtime.healthTimer, 'An incomplete stop must retain a cleanup monitor');
    t.mock.timers.tick(1000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.equal(runtime.cleaned, true); assert.equal(manager.sessions.size, 0);
  } finally { clearInterval(runtime.healthTimer); t.mock.timers.reset(); }
});

test('100 logical sessions on one browser use one health probe and release it with the last member', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const manager = Object.create(BrowserManager.prototype), browser = { members: new Set() };
  manager.sessions = new Map();
  let probes = 0;
  t.mock.method(globalThis, 'fetch', async () => { probes++; return { ok: true }; });
  const sessions = Array.from({ length: 100 }, (_, i) => ({ session: `tab-${i}`, browser, cdpUrl: 'http://127.0.0.1:1' }));
  try {
    for (const runtime of sessions) { browser.members.add(runtime); manager.sessions.set(runtime.session, runtime); manager.startHealthMonitor(runtime); }
    const timer = browser.healthTimer;
    assert.ok(timer);
    t.mock.timers.tick(1000); await new Promise(resolve => setImmediate(resolve));
    assert.equal(probes, 1);
    for (const runtime of sessions.slice(0, -1)) { runtime.cleaned = true; browser.members.delete(runtime); manager.sessions.delete(runtime.session); manager.stopHealthMonitor(runtime); }
    assert.equal(browser.healthTimer, timer);
    const last = sessions.at(-1); last.cleaned = true; browser.members.delete(last); manager.sessions.delete(last.session); manager.stopHealthMonitor(last);
    assert.equal(browser.healthTimer, null);
    t.mock.timers.tick(3000); await new Promise(resolve => setImmediate(resolve)); assert.equal(probes, 1);
  } finally { clearInterval(browser.healthTimer); t.mock.timers.reset(); }
});

test('healthy owned browsers use process/socket events without periodic HTTP probes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const manager = Object.create(BrowserManager.prototype);
  const runtime = { session: 'healthy', child: { exitCode: null }, connection: { socket: {} } };
  manager.sessions = new Map([[runtime.session, runtime]]);
  t.mock.method(globalThis, 'fetch', () => assert.fail('healthy process must not poll CDP HTTP'));
  try {
    manager.startHealthMonitor(runtime);
    t.mock.timers.tick(10000); await new Promise(resolve => setImmediate(resolve));
    runtime.cleaned = true; manager.stopHealthMonitor(runtime);
    assert.equal(runtime.healthTimer, null);
  } finally { clearInterval(runtime.healthTimer); t.mock.timers.reset(); }
});

test('Windows Profile cleanup waits for the actual exclusive handle, including a surviving helper process',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'browser-profile-handle-'));
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$file=[System.IO.File]::Open($env:PINORY_TEST_LOCK,[System.IO.FileMode]::OpenOrCreate,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::Read); try { [Console]::WriteLine("locked"); [Console]::Out.Flush(); [Console]::ReadLine() | Out-Null } finally { $file.Dispose() }'],
    { env: { ...process.env, PINORY_TEST_LOCK: join(root, 'lockfile') }, windowsHide: true, stdio: 'pipe' });
    const exit = once(child, 'close');
    try {
      await once(child.stdout, 'data', { signal: t.signal });
      assert.equal(await waitForProfileUnlock(root, 100), false);
      const released = waitForProfileUnlock(root, 5000);
      child.stdin.end('\n');
      assert.equal(await released, true);
      assert.equal((await exit)[0], 0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exit;
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
