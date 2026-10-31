import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const storageRoot = mkdtempSync(join(tmpdir(), 'pinory-browser-page-close-'));
process.env.PINORY_PROJECT_DIR = join(storageRoot, 'project');
process.env.PINORY_AGENT_DIR = join(storageRoot, 'agent');
process.env.PINORY_RUNTIME_DIR = join(storageRoot, 'runtime');
const { BrowserManager } = await import('../../resources/apps/pinory-browser/lib/browser-manager.mjs');
const { CdpConnection } = await import('../../resources/apps/pinory-browser/lib/cdp.mjs');
after(() => rmSync(storageRoot, { recursive: true, force: true }));

async function fixture({ refuse = false, singlePage = false, beforeSend } = {}) {
  const commands = [];
  const sockets = new Set();
  let pageSocket;
  let base;
  const targets = ['popup', ...singlePage ? [] : ['main']].map(id => ({ id, type: 'page',
    title: id, url: `https://example.test/${id}`, webSocketDebuggerUrl: '' }));
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/json/list') response.end(JSON.stringify(targets));
    else if (request.url === '/json/version') response.end(JSON.stringify({ webSocketDebuggerUrl: `${base}/devtools/browser/managed` }));
    else response.writeHead(404).end('{}');
  });
  const ws = new WebSocketServer({ server });
  ws.on('connection', (socket, request) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    if (request.url === '/devtools/page/popup') pageSocket = socket;
    socket.on('message', data => {
      const message = JSON.parse(String(data));
      commands.push({ path: request.url, method: message.method });
      if (message.method !== 'Target.closeTarget') return;
      if (refuse) { socket.send(JSON.stringify({ id: message.id, result: { success: false } })); return; }
      targets.splice(targets.findIndex(target => target.id === message.params.targetId), 1);
      // Deliberately let target destruction beat the command response. A browser
      // management connection survives; the target's own connection cannot.
      pageSocket.close();
      if (request.url === '/devtools/browser/managed') setImmediate(() => {
        socket.send(JSON.stringify({ id: message.id, result: { success: true } }));
      });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const cdpUrl = `http://127.0.0.1:${server.address().port}`;
  base = cdpUrl.replace('http:', 'ws:');
  targets.forEach(target => target.webSocketDebuggerUrl = `${base}/devtools/page/${target.id}`);
  const connection = new CdpConnection(targets[0].webSocketDebuggerUrl, { beforeSend });
  await connection.connect();
  const runtime = { session: 'close-page', cdpUrl, target: targets[0], connection, ownedTargets: new Set(targets.map(target => target.id)) };
  const manager = Object.create(BrowserManager.prototype);
  manager.sessions = new Map([[runtime.session, runtime]]);
  manager.syncManualHandoff = async () => null;
  manager.ensurePage = async () => runtime;
  let switched = false;
  manager.switchTab = async (_session, targetId) => {
    switched = true;
    const target = targets.find(target => target.id === targetId);
    assert.ok(target);
    runtime.target = target;
    return target;
  };
  return { manager, commands, targets, get switched() { return switched; }, async close() {
    connection.close();
    for (const socket of sockets) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
    await new Promise(resolve => server.close(resolve));
  } };
}

test('closing a page survives the target socket closing before the command reply', async () => {
  const f = await fixture();
  try {
    const result = await f.manager.closePage('close-page', { returnTargetId: 'main', postCloseWaitMs: 0 });
    assert.equal(result.closed, true);
    assert.equal(result.returnTargetId, 'main');
    assert.deepEqual(f.commands, [{ path: '/devtools/browser/managed', method: 'Target.closeTarget' }]);
    assert.equal(f.switched, true);
  } finally { await f.close(); }
});

test('a refused target close is reported without switching or claiming success', async () => {
  const f = await fixture({ refuse: true });
  try {
    await assert.rejects(f.manager.closePage('close-page', { returnTargetId: 'main', timeoutMs: 100 }), /refused|failed to close/i);
    assert.equal(f.switched, false);
    assert.equal(f.targets.length, 2);
    assert.equal(f.commands.length, 1);
  } finally { await f.close(); }
});

test('closing through the management socket still observes manual control', async () => {
  const f = await fixture({ beforeSend() { throw new Error('manual control active'); } });
  try {
    await assert.rejects(f.manager.closePage('close-page', { returnTargetId: 'main' }), /manual control active/);
    assert.deepEqual(f.commands, []);
    assert.equal(f.targets.length, 2);
  } finally { await f.close(); }
});

test('the only remaining page cannot be closed', async () => {
  const f = await fixture({ singlePage: true });
  try {
    await assert.rejects(f.manager.closePage('close-page', { returnTargetId: 'main' }), /only page/);
    assert.deepEqual(f.commands, []);
  } finally { await f.close(); }
});

test('a delayed health probe cannot discard an already reconnected CDP transport', async t => {
  let respond, entered;
  const response = new Promise(resolve => respond = resolve);
  const requested = new Promise(resolve => entered = resolve);
  t.mock.method(globalThis, 'fetch', async () => { entered(); return await response; });
  const manager = Object.create(BrowserManager.prototype);
  const connection = { socket: null };
  const runtime = { connection, cdpUrl: 'http://controlled' };
  const check = manager.handleConnectionClose(runtime, connection);
  await requested;
  connection.socket = { readyState: WebSocket.OPEN };
  respond(new Response(JSON.stringify({ webSocketDebuggerUrl: 'ws://controlled' })));
  await check;
  assert.equal(runtime.connection, connection);
});
