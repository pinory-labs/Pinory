import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { appendFile, mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../../scripts/pinory-cli.mjs';

const cli = fileURLToPath(new URL('../../scripts/pinory-cli.mjs', import.meta.url));
const exec = promisify(execFile);
const ready = { required: true, initialized: true, authenticated: false };
async function run(args, env = {}, entry = cli, timeout = 15000) {
  const r = await exec(process.execPath, [entry, ...args, '--json'], {
    env: { ...process.env, ...env }, timeout, windowsHide: true
  }).then(result => ({ ...result, code: 0 }), error => error);
  if (!r.stdout && r instanceof Error) throw r;
  return { code: r.code, data: JSON.parse(r.stdout) };
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pinory cli '));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function http(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  return String(server.address().port);
}

test('help and version work offline even with an SSH target or invalid local environment', async () => {
  for (const arg of ['--help', '--version']) {
    const r = await run(['--remote', 'no-such-host', arg], { PINORY_SSH: 'nonexistent-pinory-client', PINORY_PORT: 'invalid' });
    assert.equal(r.code, 0); assert.ok(r.data.commands || r.data.version);
  }
  assert.equal(parseArgs([]).command, 'help');
});

test('reject mistargeted maintenance operations before launching SSH', async () => {
  for (const args of [['--deployment','native','restart'], ['--deployment','systemd','--service','another','stop'],
    ['--root','elsewhere','stop'], ['--unit','pinory.service','restart'], ['--stderr','logs'],
    ['--lines','2','status'], ['exec','echo'], ['--port','65536','start']]) {
    const r = await run(['--remote', 'admin@fixture', ...args], { PINORY_SSH: 'nonexistent-pinory-client' });
    assert.equal(r.code, 2, args.join(' ')); assert.equal(r.data.error.type, 'cli_error');
  }
});

test('host status checks the Pinory response exactly once, with no credentials or project scan', async t => {
  let count = 0;
  const port = await http(t, (req, res) => { count++; assert.equal(req.url, '/api/auth/status');
    assert.equal(req.headers.cookie, undefined); res.end(JSON.stringify(ready)); });
  const r = await run(['health', '--deployment', 'windows','--port',port]);
  assert.equal(r.code, 0); assert.equal(r.data.http.ready, true); assert.equal(count, 1);
});

test('unrelated HTML and an unready authentication endpoint do not satisfy readiness', async t => {
  let goodJson = false;
  const port = await http(t, (_, res) => res.end(goodJson ? '{"required":true}' : '<html>login</html>'));
  for (const value of [false, true]) {
    goodJson = value;
    const r = await run(['status','--deployment','windows','--port',port]);
    assert.equal(r.code, 1); assert.equal(r.data.http.reachable, true); assert.equal(r.data.http.ready, false);
  }
});

test('Windows start and restart do not wait for a background server to close stdout', {
  skip: process.platform !== 'win32', timeout: 70000
}, async t => {
  const root = await fixture(t), scripts = join(root, 'scripts');
  await mkdir(scripts);
  const entry = join(root, 'launch.mjs');
  await writeFile(entry, `
    import { spawn } from 'node:child_process';
    const server = spawn(process.execPath, ['-e', \`
      const http = require('node:http');
      const instance = http.createServer((req, res) => {
        res.end(JSON.stringify(${JSON.stringify(ready)}));
        if (req.url === '/done') instance.close();
      });
      instance.listen(Number(process.env.PINORY_PORT), '127.0.0.1');
      setTimeout(() => process.exit(), 40000).unref();
    \`], { detached:true, windowsHide:true, stdio:['ignore','inherit','ignore'] });
    server.unref();
  `);
  await writeFile(join(scripts, 'start-pinory.ps1'), '& $env:PINORY_NODE (Join-Path $PSScriptRoot "..\\launch.mjs")\nexit $LASTEXITCODE\n');
  await writeFile(join(scripts, 'stop-pinory.ps1'), 'exit 0\n');
  for (const action of ['start', 'restart']) {
    const listener = createServer();
    listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
    const port = String(listener.address().port);
    await new Promise(done => listener.close(done));
    try {
      const result = await run([action, '--deployment', 'windows', '--root', root, '--port', port, '--timeout', '30000'],
        { PINORY_NODE: process.execPath, PINORY_HOST: '127.0.0.1' }, cli, 32000);
      assert.equal(result.code, 0);
      assert.equal(result.data.changed, true);
    } finally {
      await fetch(`http://127.0.0.1:${port}/done`, {signal: AbortSignal.timeout(2000)}).catch(() => {});
    }
  }
});

test('Windows start surfaces launcher failures without waiting for HTTP', {skip: process.platform !== 'win32'}, async t => {
  const root = await fixture(t), scripts = join(root, 'scripts');
  await mkdir(scripts);
  await writeFile(join(scripts, 'start-pinory.ps1'), '[Console]::Error.WriteLine("launcher failed")\nexit 7\n');
  const port = await http(t, (_, res) => res.end('not ready'));
  const result = await run(['start', '--deployment', 'windows', '--root', root, '--port', port]);
  assert.equal(result.code, 1);
  assert.match(result.data.error.message, /launcher failed/);
});

test('a stopped or missing managed unit cannot be healthy just because HTTP is ready', async t => {
  const port = await http(t, (_,res) => res.end(JSON.stringify(ready)));
  const r = await run(['status','--deployment','systemd','--unit',`pinory-cli-absent-${process.pid}.service`,'--port',port]);
  assert.equal(r.code, 1); assert.equal(r.data.http.ready, true); assert.equal(r.data.service.running, false);
});

test('snapshot logs respect the requested stream, whitespace, and an unterminated last line', async t => {
  const root = await fixture(t), logs = join(root,'logs'); await mkdir(logs);
  await writeFile(join(logs,'server-current.err.log'), 'old\n  formatted\nlast');
  const r = await run(['logs','--deployment','native','--home',root,'--lines','2','--stderr']);
  assert.equal(r.code, 0); assert.deepEqual(r.data.files.map(f=>f.lines), [['  formatted','last']]);
});

test('log follow preserves a UTF-8 line written in separate updates', {timeout:9000}, async t => {
  const root = await fixture(t), dir = join(root,'logs'), file = join(dir,'server-current.err.log');
  await mkdir(dir); await writeFile(file,'ready\n');
  const child = spawn(process.execPath,[cli,'logs','--home',root,'--deployment','native','--stderr','--follow','--json','--interval','100'],
    {windowsHide:true, stdio:['ignore','pipe','inherit']});
  const closed = once(child,'close');
  try {
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    assert.equal(JSON.parse((await lines.next()).value).line,'ready');
    const text = Buffer.from('第一行\n');
    await appendFile(file,text.subarray(0,2)); await delay(150); await appendFile(file,text.subarray(2));
    assert.equal(JSON.parse((await lines.next()).value).line,'第一行');
  } finally {child.kill(); await closed;}
});

test('a missing SSH binary is an operational failure, not a healthy empty log', async () => {
  const r = await run(['--remote','fixture','logs'], { PINORY_SSH: 'nonexistent-pinory-client' });
  assert.equal(r.code, 1); assert.match(r.data.error.message, /ENOENT|not found/i);
});

test('the package bin works when invoked via a symlink', { skip: process.platform === 'win32' }, async t => {
  const link = join(await fixture(t),'pinory'); await symlink(cli,link);
  assert.ok((await run(['version'],{},link)).data.version);
});

test('native lifecycle maintains ownership through start, restart, and stop', {skip:process.platform==='win32'}, async t => {
  const root = await fixture(t), dir = join(root,'build','server'); await mkdir(dir,{recursive:true});
  const port = await new Promise(done => { const probe = createServer().listen(0,'127.0.0.1',()=>{ const n=probe.address().port;probe.close(()=>done(String(n))); }); });
  await writeFile(join(dir,'server.js'), `require('node:http').createServer((_,res)=>res.end(${JSON.stringify(JSON.stringify(ready))})).listen(Number(process.env.PINORY_PORT),'127.0.0.1');`);
  const args = ['--deployment','native','--root',root,'--home',join(root,'userdata'),'--port',port,'--timeout','3500'];
  const start = await run([...args,'start']); assert.equal(start.code,0,JSON.stringify(start.data));
  t.after(async()=>{await run([...args,'stop']);});
  const first = (await run([...args,'status'])).data.service.pid; assert.ok(first);
  const again = await run([...args,'restart']); assert.equal(again.code,0,JSON.stringify(again.data));
  assert.notEqual((await run([...args,'status'])).data.service.pid,first);
  assert.equal((await run([...args,'stop'])).code,0);
  assert.equal((await run([...args,'status'])).code,1);
});
