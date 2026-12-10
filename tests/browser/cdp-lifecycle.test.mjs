import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { CdpConnection, connectPage, fetchJson, listPageTargets } from '../../resources/apps/pinory-browser/lib/cdp.mjs';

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

test('navigation distinguishes a DNS policy refusal without echoing sensitive remote error text', async t => {
  const c = setup(t);
  const socket = await open(c);
  for (const [method, detail, blocked] of [
    ['Page.navigate', "SSRF blocked: 'example.test' resolves to forbidden address 198.18.0.1", true],
    ['Page.navigate', 'ordinary rejection', false],
    ['Runtime.evaluate', "SSRF blocked: 'example.test' resolves to forbidden address 198.18.0.1", false],
  ]) {
    const checked = assert.rejects(c.send(method, {}, 500), error => {
      assert.equal(error.code, 'CDP_PROTOCOL_ERROR');
      assert.equal(error.networkCode, blocked ? 'DNS_ADDRESS_BLOCKED' : undefined);
      assert.equal(error.message.includes('DNS'), blocked);
      assert.doesNotMatch(error.message, /example\.test|sample-secret/);
      return true;
    });
    await new Promise(resolve => setImmediate(resolve));
    socket.emit('message', { data: JSON.stringify({ id: socket.sent.at(-1).id,
      error: { code: -32000, message: `Request blocked: https://example.test/?token=sample-secret: ${detail}` } }) });
    await checked;
  }
  assert.equal(socket.sent.length, 3);
});

test('page target discovery retries transient CDP HTTP connection failures', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    return new Response(JSON.stringify([{ id: 'page', type: 'page', webSocketDebuggerUrl: 'ws://controlled' }]));
  });

  assert.deepEqual(await listPageTargets('http://controlled'), [
    { id: 'page', type: 'page', webSocketDebuggerUrl: 'ws://controlled' }
  ]);
  assert.equal(calls, 2);
});

test('page target discovery reports typed diagnostics after transient retries are exhausted', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  });

  await assert.rejects(listPageTargets('http://controlled'), error => {
    assert.equal(error.code, 'CDP_HTTP_REQUEST_FAILED');
    assert.equal(error.cdpPath, '/json/list');
    assert.equal(error.networkCode, 'ECONNREFUSED');
    assert.match(error.message, /CDP HTTP GET \/json\/list failed/);
    return true;
  });
  assert.equal(calls, 3);
});

test('page discovery does not retry HTTP or invalid JSON responses', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return calls === 1 ? new Response('{}', { status: 503 }) : new Response('{');
  });
  await assert.rejects(listPageTargets('http://controlled'), { code: 'CDP_HTTP_STATUS', httpStatus: 503 });
  assert.equal(calls, 1);
  await assert.rejects(listPageTargets('http://controlled'), { code: 'CDP_HTTP_INVALID_JSON' });
  assert.equal(calls, 2);
});

test('page discovery recovers from an actual HTTP connection reset', async t => {
  let calls = 0;
  const server = createServer((request, response) => {
    calls += 1;
    if (calls === 1) { request.socket.destroy(); return; }
    response.end(JSON.stringify([{ id: 'page', type: 'page', webSocketDebuggerUrl: 'ws://controlled' }]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  assert.equal((await listPageTargets(`http://127.0.0.1:${server.address().port}`))[0].id, 'page');
  assert.equal(calls, 2);
});

test('CDP HTTP deadline also bounds a stalled response body', async t => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await assert.rejects(fetchJson(`http://127.0.0.1:${server.address().port}/json/list`, 100), {
    code: 'CDP_HTTP_REQUEST_FAILED', cdpPath: '/json/list', networkCode: 'ETIMEDOUT'
  });
});

test('CDP HTTP diagnostics do not include arbitrary network error codes', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: { code: 'secret-value/path' } });
  });
  await assert.rejects(fetchJson('http://controlled/json/list'), error => {
    assert.equal(error.networkCode, 'FETCH_FAILED');
    assert.doesNotMatch(error.message, /secret-value/);
    return true;
  });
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
  socket.sendError = new Error('private fixture detail');
  await assert.rejects(c.send('Runtime.enable', {}, 500), error => {
    assert.equal(error.code, 'CDP_SEND_FAILED');
    assert.equal(error.method, 'Runtime.enable');
    assert.doesNotMatch(error.message, /private fixture detail/);
    return true;
  });
  assert.equal(c.pending.size, 0);
});

test('Runtime.evaluate page exceptions remain distinct from locator resolution failures', async t => {
  const connection = setup(t), socket = await open(connection);
  const failed = import('../../resources/apps/pinory-browser/lib/cdp.mjs').then(({ evaluate }) =>
    assert.rejects(evaluate(connection, 'throw new Error("page failed")'), error => {
      assert.equal(error.code, 'BROWSER_PAGE_EVALUATION_FAILED');
      assert.equal(error.method, 'Runtime.evaluate');
      assert.match(error.message, /Error during Runtime.evaluate/);
      assert.doesNotMatch(error.message, /page failed/);
      return true;
    }));
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent[0].id, { exceptionDetails: { text: 'Uncaught Error: secret page value', exception: { className: 'Error' } } });
  await failed;
});

test('page network exceptions get a useful bounded diagnosis without exposing page data', async t => {
  const connection = setup(t), socket = await open(connection);
  const failed = import('../../resources/apps/pinory-browser/lib/cdp.mjs').then(({ evaluate }) =>
    assert.rejects(evaluate(connection, 'fetch("/private")'), error => {
      assert.equal(error.code, 'BROWSER_PAGE_EVALUATION_FAILED');
      assert.equal(error.operationMayHaveCompleted, true);
      assert.match(error.message, /failed network request \(TypeError\)/);
      assert.doesNotMatch(error.message, /api-key|private/);
      return true;
    }));
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent[0].id, { exceptionDetails: { text: 'Uncaught (in promise) TypeError: Failed to fetch https://shop.test/?api-key=secret', exception: { className: 'TypeError' } } });
  await failed;
});

test('a failed page initialization closes its already connected socket', async t => {
  setup(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    { id: 'page', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://controlled' }
  ])));
  const ready = connectPage('http://controlled');
  const result = assert.rejects(ready, error => {
    assert.equal(error.code, 'CDP_PROTOCOL_ERROR');
    assert.equal(error.method, 'Inspector.enable');
    return true;
  });
  await new Promise(resolve => setImmediate(resolve));
  const socket = ControlledSocket.instances.at(-1);
  socket.emit('open');
  await new Promise(resolve => setImmediate(resolve));
  socket.emit('message', { data: JSON.stringify({ id: socket.sent[0].id, error: { message: 'fixture initialization failed' } }) });
  await result;
  assert.equal(socket.closeCalls, 1);
});

test('a CDP timeout identifies its command, drops late replies and does not replay it', async t => {
  const connection = setup(t);
  const socket = await open(connection);
  const failed = assert.rejects(connection.send('Runtime.evaluate', { expression: '1+1' }, 25), error => {
    assert.equal(error.code, "CDP_COMMAND_TIMEOUT");
    assert.equal(error.method, "Runtime.evaluate");
    assert.equal(error.timeoutMs, 25);
    return true;
  });
  await failed;
  assert.equal(connection.pending.size, 0);
  assert.equal(socket.sent.length, 1);
  socket.reply(socket.sent[0].id, { result: { value: "late" } });
  const next = connection.send('Page.getFrameTree', {}, 500);
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent[1].id, { frameTree: { frame: { id: "current" } } });
  assert.deepEqual(await next, { frameTree: { frame: { id: "current" } } });
  assert.deepEqual(socket.sent.map(item => item.method), ["Runtime.evaluate", "Page.getFrameTree"]);
});

test('renderer crash immediately fails pending reads and blocks new reads until explicit navigation', async t => {
  const connection = setup(t);
  const socket = await open(connection);
  const failed = assert.rejects(connection.send('Runtime.evaluate', { expression: '1+1' }, 1000), { code: 'BROWSER_PAGE_CRASHED' });
  await new Promise(resolve => setImmediate(resolve));
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetCrashed', params: {} }) });
  await failed;
  assert.equal(connection.isCrashed(), true);
  assert.equal(connection.pending.size, 0);
  await assert.rejects(connection.send('Page.getFrameTree'), { code: 'BROWSER_PAGE_CRASHED' });
  assert.equal(socket.sent.length, 1);
  const navigation = connection.send('Page.navigate', { url: 'about:blank' });
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent.at(-1).id, { frameId: 'recovered' });
  await navigation;
  assert.equal(connection.isCrashed(), false);
  const read = connection.send('Runtime.evaluate', { expression: '1+1' });
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent.at(-1).id, { result: { value: 2 } });
  assert.deepEqual(await read, { result: { value: 2 } });
});

test('a flattened renderer crash affects its own session and preserves sibling requests', async t => {
  const connection = setup(t);
  const socket = await open(connection);
  const first = connection.session('first'), second = connection.session('second');
  const failed = assert.rejects(first.send('Runtime.evaluate', { expression: '1' }), { code: 'BROWSER_PAGE_CRASHED' });
  const unaffected = second.send('Runtime.evaluate', { expression: '2' });
  await new Promise(resolve => setImmediate(resolve));
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetCrashed', sessionId: 'first', params: {} }) });
  socket.reply(socket.sent.find(item => item.sessionId === 'second').id, { result: { value: 2 } });
  await failed;
  assert.deepEqual(await unaffected, { result: { value: 2 } });
  assert.equal(first.isCrashed(), true);
  assert.equal(second.isCrashed(), false);
  assert.equal(connection.isCrashed(), false);
  assert.equal(socket.sent.length, 2);
});

test('a renderer crash terminates page event waits while preserving browser events', async t => {
  const connection = setup(t);
  const socket = await open(connection);
  const failed = assert.rejects(connection.waitFor('Page.loadEventFired', 1000), { code: 'BROWSER_PAGE_CRASHED' });
  const unaffected = connection.waitFor('Browser.downloadProgress', 1000);
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetCrashed', params: {} }) });
  await failed;
  await assert.rejects(connection.waitFor('Page.loadEventFired'), { code: 'BROWSER_PAGE_CRASHED' });
  socket.emit('message', { data: JSON.stringify({ method: 'Browser.downloadProgress', params: { guid: 'download', state: 'completed' } }) });
  assert.deepEqual(await unaffected, { guid: 'download', state: 'completed' });
});

test('connecting to an already crashed page does not wait on Runtime.enable', async t => {
  setup(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    { id: 'page', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://controlled' }
  ])));
  const ready = connectPage('http://controlled');
  await new Promise(resolve => setImmediate(resolve));
  const socket = ControlledSocket.instances.at(-1);
  socket.emit('open');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.sent[0].method, 'Inspector.enable');
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetCrashed', params: {} }) });
  socket.reply(socket.sent[0].id, {});
  const page = await ready;
  assert.equal(page.connection.isCrashed(), true);
  assert.deepEqual(socket.sent.map(item => item.method), ['Inspector.enable']);
  page.connection.close();
});

test('failed navigation and child frame navigation do not clear a crashed page', async t => {
  const connection = setup(t);
  const socket = await open(connection);
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetCrashed', params: {} }) });
  const navigation = connection.send('Page.navigate', { url: 'about:blank' });
  await new Promise(resolve => setImmediate(resolve));
  socket.reply(socket.sent.at(-1).id, { errorText: 'navigation blocked' });
  await navigation;
  socket.emit('message', { data: JSON.stringify({ method: 'Page.frameNavigated', params: { frame: { id: 'child', parentId: 'main' } } }) });
  assert.equal(connection.isCrashed(), true);
  socket.emit('message', { data: JSON.stringify({ method: 'Inspector.targetReloadedAfterCrash', params: {} }) });
  assert.equal(connection.isCrashed(), false);
});
