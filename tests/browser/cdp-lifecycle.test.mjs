import assert from 'node:assert/strict';
import test from 'node:test';
import { CdpConnection, connectPage } from '../../resources/extensions/pinory-browser/lib/cdp.mjs';

class ControlledSocket extends EventTarget {
  static OPEN = 1;
  static instances = [];
  constructor() { super(); this.readyState = 0; this.sent = []; this.closeCalls = 0; ControlledSocket.instances.push(this); }
  emit(type, properties = {}) {
    if (type === 'open') this.readyState = 1;
    if (type === 'close') this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event(type), properties));
  }
  send(raw) {
    if (this.sendError) throw this.sendError;
    if (this.readyState !== 1) throw new Error('socket is not open');
    this.sent.push(JSON.parse(raw));
  }
  close() { this.closeCalls++; this.readyState = 2; }
  reply(id, result) { this.emit('message', { data: JSON.stringify({ id, result }) }); }
}

function setup(t) {
  ControlledSocket.instances = [];
  const original = globalThis.WebSocket;
  globalThis.WebSocket = ControlledSocket;
  const connection = new CdpConnection('ws://controlled');
  t.after(() => {
    connection.close();
    for (const socket of ControlledSocket.instances) socket.emit('close');
    globalThis.WebSocket = original;
  });
  return connection;
}

async function open(connection) {
  const ready = connection.connect(500);
  const socket = ControlledSocket.instances.at(-1);
  socket.emit('open');
  await ready;
  return socket;
}

test('concurrent CDP connects share one opening socket', async t => {
  const c = setup(t);
  const ready = Promise.all([c.connect(500), c.connect(500), c.connect(500)]);
  for (const socket of ControlledSocket.instances) socket.emit('open');
  await ready;
  assert.equal(ControlledSocket.instances.length, 1);
});

test('a replaced CDP socket cannot reject new requests or deliver stale events', async t => {
  const c = setup(t);
  const old = await open(c);
  const oldEvent = c.waitFor('Page.loadEventFired', 500).then(value => ({ value }), error => ({ error }));
  old.readyState = 2;
  const current = await open(c);
  const events = [];
  c.on('Page.loadEventFired', value => events.push(value));
  const result = c.send('Runtime.evaluate', {}, 500).then(value => ({ value }), error => ({ error }));
  await new Promise(resolve => setImmediate(resolve));
  old.emit('message', { data: JSON.stringify({ method: 'Page.loadEventFired', params: { stale: true } }) });
  current.emit('message', { data: JSON.stringify({ method: 'Page.loadEventFired', params: { current: true } }) });
  old.emit('close');
  current.reply(current.sent[0].id, { ok: true });
  assert.deepEqual(await result, { value: { ok: true } });
  assert.deepEqual(events, [{ current: true }]);
  assert.match((await oldEvent).error?.message || '', /closed/);
});

test('a CDP handshake timeout disposes the opening socket and permits a fresh connection', async t => {
  const c = setup(t);
  const ready = c.connect(20);
  const failed = ControlledSocket.instances.at(-1);
  await assert.rejects(ready, /timed out/);
  assert.equal(failed.closeCalls, 1);
  assert.equal(c.socket, null);
  const current = await open(c);
  failed.emit('open');
  assert.equal(c.socket, current);
});

test('closing while CDP is opening settles the handshake immediately', async t => {
  const c = setup(t);
  const ready = c.connect(500);
  const result = assert.rejects(ready, /closed/);
  c.close();
  await result;
  assert.equal(c.socket, null);
});

test('a socket closing before open fails the CDP handshake without waiting for timeout', async t => {
  const c = setup(t);
  const ready = c.connect(500);
  const result = assert.rejects(ready, /closed/);
  ControlledSocket.instances.at(-1).emit('close', { code: 1006 });
  await result;
  assert.equal(c.socket, null);
});

test('CDP disconnect settles pending event waits and commands without replay', async t => {
  const c = setup(t);
  const socket = await open(c);
  const command = assert.rejects(c.send('Input.dispatchMouseEvent', { type: 'mousePressed' }, 500), /closed/);
  const event = assert.rejects(c.waitFor('Page.loadEventFired', 500), /closed/);
  await new Promise(resolve => setImmediate(resolve));
  socket.emit('close', { code: 1006 });
  await Promise.all([command, event]);
  assert.equal(socket.sent.length, 1);
  assert.equal(c.pending.size, 0);
  assert.equal(c.listeners.size, 0);
});

test('a synchronous CDP send error clears its pending command and timer', async t => {
  const c = setup(t);
  const socket = await open(c);
  socket.sendError = new Error('fixture write failed');
  await assert.rejects(c.send('Runtime.enable', {}, 500), /fixture write failed/);
  assert.equal(c.pending.size, 0);
});

test('a failed page initialization closes its already connected socket', async t => {
  setup(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    { id: 'page', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://controlled' }
  ])));
  const ready = connectPage('http://controlled');
  const result = assert.rejects(ready, /fixture initialization failed/);
  await new Promise(resolve => setImmediate(resolve));
  const socket = ControlledSocket.instances.at(-1);
  socket.emit('open');
  await new Promise(resolve => setImmediate(resolve));
  socket.emit('message', { data: JSON.stringify({ id: socket.sent[0].id, error: { message: 'fixture initialization failed' } }) });
  await result;
  assert.equal(socket.closeCalls, 1);
});
