import assert from "node:assert/strict";
import test from "node:test";
import { CdpConnection } from "../../resources/extensions/pinory-browser/lib/cdp.mjs";

class FakeWebSocket {
  static OPEN = 1;

  constructor() {
    this.readyState = 0;
    this.listeners = new Map();
    this.sent = [];
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.emit("open", {});
    });
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    queueMicrotask(() => this.message({ id: message.id, sessionId: message.sessionId, result: { ok: true } }));
  }

  message(message) {
    this.emit("message", { data: JSON.stringify(message) });
  }

  close() {
    this.emit("close", {});
  }

  emit(type, event) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

test("flat CDP sessions route commands and events by sessionId", async () => {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeWebSocket;
  try {
    const connection = new CdpConnection("ws://test");
    await connection.connect();
    await connection.send("Browser.getVersion");
    const frame = connection.session("frame-session");
    await frame.send("Runtime.evaluate", { expression: "location.href" });

    assert.equal(connection.socket.sent[0].sessionId, undefined);
    assert.equal(connection.socket.sent[1].sessionId, "frame-session");

    const context = connection.context(42, { x: 10, y: 20 });
    await context.send("Runtime.evaluate", { expression: "location.href" });
    await context.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 7 });
    assert.equal(connection.socket.sent[2].params.contextId, 42);
    assert.equal(connection.socket.sent[3].params.x, 15);
    assert.equal(connection.socket.sent[3].params.y, 27);

    const events = [];
    frame.on("Runtime.consoleAPICalled", (params) => events.push(params.value));
    connection.socket.message({ method: "Runtime.consoleAPICalled", sessionId: "other-session", params: { value: "other" } });
    connection.socket.message({ method: "Runtime.consoleAPICalled", sessionId: "frame-session", params: { value: "frame" } });
    assert.deepEqual(events, ["frame"]);

    frame.close();
    assert.equal(connection.socket.readyState, FakeWebSocket.OPEN);
    connection.close();
  } finally {
    globalThis.WebSocket = originalWebSocket;
  }
});

test("CDP beforeSend policy runs before a command reaches the socket", async () => {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeWebSocket;
  try {
    const checked = [];
    const connection = new CdpConnection("ws://test", {
      beforeSend({ method }) {
        checked.push(method);
        if (method.startsWith("Input.")) throw new Error("manual control active");
      }
    });
    await connection.send("Runtime.enable");
    await assert.rejects(() => connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }), /manual control active/);
    assert.deepEqual(checked, ["Runtime.enable", "Input.dispatchMouseEvent"]);
    assert.equal(connection.socket.sent.length, 1);
    connection.close();
  } finally {
    globalThis.WebSocket = originalWebSocket;
  }
});
