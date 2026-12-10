import { sleep } from "./timing.mjs";

const safeExceptionNames = new Set(["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "EvalError", "AggregateError"]);
const pageRecoveryMethods = new Set([
  "Page.navigate", "Page.reload", "Page.getNavigationHistory", "Page.setWebLifecycleState", "Page.close"
]);

function requiresRenderer(method) {
  return !/^(Browser|Target|SystemInfo|Inspector)[.]/.test(method) && !pageRecoveryMethods.has(method);
}

function pageCrashedError(method) {
  return Object.assign(new Error("Browser page renderer crashed: " + method + "; explicitly navigate or open a new tab to recover"), {
    code: "BROWSER_PAGE_CRASHED", method, operationMayHaveCompleted: true
  });
}

export class CdpPageCommands {
  async send(method, params = {}, timeoutMs = 15000) {
    return await this.sendTo(undefined, method, params, timeoutMs);
  }

  session(sessionId) {
    return sessionId ? new CdpSessionConnection(this, sessionId) : this;
  }

  context(executionContextId, offset = { x: 0, y: 0 }) {
    return new CdpFrameContextConnection(this, executionContextId, offset);
  }
}

export class CdpConnection extends CdpPageCommands {
  constructor(wsUrl, { beforeSend, afterSend } = {}) {
    super();
    this.wsUrl = wsUrl;
    this.beforeSend = beforeSend;
    this.afterSend = afterSend;
    this.socket = null;
    this.opening = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.eventListeners = new Map();
    this.closeListeners = new Set();
    this.crashedSessions = new Set();
  }

  async connect(timeoutMs = 10000) {
    if (this.socket?.readyState === WebSocket.OPEN) return this;
    if (this.opening?.socket === this.socket) return await this.opening.promise;
    let socket;
    try { socket = new WebSocket(this.wsUrl); }
    catch (cause) { throw cdpTransportError("CDP WebSocket could not be opened", "CDP_CONNECTION_FAILED", undefined, cause); }
    this.socket = socket;
    const attempt = { socket, promise: null, cancel: null };
    this.opening = attempt;
    attempt.promise = new Promise((resolve, reject) => {
      let settled = false;
      const cleanupHandshake = () => {
        clearTimeout(timer);
        socket.removeEventListener?.("open", onOpen);
        socket.removeEventListener?.("error", onError);
        if (this.opening === attempt) this.opening = null;
      };
      const fail = error => {
        if (settled) return;
        settled = true;
        cleanupHandshake();
        socket.removeEventListener?.("message", onMessage);
        socket.removeEventListener?.("close", onClose);
        this.#onClose(socket);
        try { socket.close(); } catch { /* Best effort after a failed handshake. */ }
        reject(error);
      };
      const onOpen = () => {
        if (this.socket !== socket) { fail(new Error("CDP connection superseded")); return; }
        if (settled) return;
        settled = true;
        cleanupHandshake();
        resolve(this);
      };
      const onError = () => fail(cdpTransportError("CDP connection failed", "CDP_CONNECTION_FAILED"));
      const onMessage = event => this.#onMessage(String(event.data), socket);
      const onClose = event => {
        if (!settled) { fail(new Error("CDP connection closed during handshake")); return; }
        socket.removeEventListener?.("message", onMessage);
        socket.removeEventListener?.("close", onClose);
        this.#onClose(socket, event);
      };
      const timer = setTimeout(() => fail(new Error("CDP connection timed out")), timeoutMs);
      attempt.cancel = fail;
      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
    });
    return await attempt.promise;
  }

  isCrashed(sessionId) {
    return this.crashedSessions.has(sessionId ?? "") || Boolean(sessionId && this.crashedSessions.has(""));
  }

  async sendTo(sessionId, method, params = {}, timeoutMs = 15000) {
    const receipt = await this.beforeSend?.({ sessionId, method, params });
    await this.connect();
    if (this.isCrashed(sessionId) && requiresRenderer(method)) throw pageCrashedError(method);
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw cdpTransportError(`CDP connection closed: ${method}`, "CDP_CONNECTION_CLOSED", method);
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const detail = method.startsWith("Input.") && typeof params?.type === "string" ? ` (${params.type})` : "";
        const error = new Error(`CDP command timed out: ${method}${detail}`);
        Object.assign(error, { code: "CDP_COMMAND_TIMEOUT", method, timeoutMs, operationMayHaveCompleted: true });
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method, socket, sessionId });
      try { socket.send(payload); }
      catch (cause) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(cdpTransportError(`CDP send failed: ${method}`, "CDP_SEND_FAILED", method, cause));
      }
    });
    if ((method === "Page.navigate" || method === "Page.reload") && !result.errorText) this.#clearCrash(sessionId);
    await this.afterSend?.({ sessionId, method, receipt });
    return result;
  }

  waitFor(method, timeoutMs = 15000) {
    if (this.isCrashed() && requiresRenderer(method)) return Promise.reject(pageCrashedError(method));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const items = this.listeners.get(method) ?? [];
        const remaining = items.filter((item) => item.resolve !== resolve);
        if (remaining.length) this.listeners.set(method, remaining);
        else this.listeners.delete(method);
        reject(new Error(`CDP event timed out: ${method}`));
      }, timeoutMs);
      const items = this.listeners.get(method) ?? [];
      items.push({ resolve, reject, timer, socket: this.socket });
      this.listeners.set(method, items);
    });
  }

  on(method, listener) {
    const listeners = this.eventListeners.get(method) ?? new Set();
    listeners.add(listener);
    this.eventListeners.set(method, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.eventListeners.delete(method);
    };
  }

  close() {
    const socket = this.socket;
    if (!socket) return;
    if (this.opening?.socket === socket) { this.opening.cancel(new Error("CDP connection closed")); return; }
    this.#onClose(socket);
    try { socket.close(); } catch { /* Best effort. */ }
  }

  onClose(listener) {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  #onMessage(raw, socket) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending || pending.socket !== socket) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) {
        // Browser error text can contain full URLs or credentials. Expose only a known cause.
        const blockedAddress = pending.method === "Page.navigate" && typeof message.error.message === "string" &&
          /SSRF blocked: '[^'\r\n]+' resolves to forbidden address \S+$/.test(message.error.message);
        const error = new Error(blockedAddress
          ? "Navigation refused: DNS resolved the site to an address blocked by the browser's network policy."
          : `CDP command failed: ${pending.method}`);
        Object.assign(error, { code: "CDP_PROTOCOL_ERROR", method: pending.method,
          ...(blockedAddress ? { networkCode: "DNS_ADDRESS_BLOCKED" } : {}),
          ...(Number.isInteger(message.error.code) ? { protocolCode: message.error.code } : {}) });
        pending.reject(error);
      }
      else pending.resolve(message.result ?? {});
      return;
    }
    if (message.method && this.socket === socket) {
      const params = message.params ?? {};
      if (message.method === "Inspector.targetCrashed") {
        this.crashedSessions.add(message.sessionId ?? "");
        for (const [id, pending] of this.pending) {
          if (message.sessionId && pending.sessionId !== message.sessionId) continue;
          if (!requiresRenderer(pending.method)) continue;
          clearTimeout(pending.timer);
          this.pending.delete(id);
          pending.reject(pageCrashedError(pending.method));
        }
        if (!message.sessionId) {
          for (const [method, listeners] of this.listeners) {
            if (!requiresRenderer(method)) continue;
            for (const listener of listeners) {
              clearTimeout(listener.timer);
              listener.reject(pageCrashedError(method));
            }
            this.listeners.delete(method);
          }
        }
      } else if (message.method === "Inspector.targetReloadedAfterCrash" ||
        message.method === "Page.frameNavigated" && !params.frame?.parentId) {
        this.#clearCrash(message.sessionId);
      }
      const listeners = this.listeners.get(message.method) ?? [];
      const remaining = [];
      for (const listener of listeners) {
        if (listener.socket && listener.socket !== socket) { remaining.push(listener); continue; }
        clearTimeout(listener.timer);
        listener.resolve(params);
      }
      if (remaining.length) this.listeners.set(message.method, remaining);
      else this.listeners.delete(message.method);
      for (const listener of this.eventListeners.get(message.method) ?? []) {
        try { listener(params, message.sessionId); } catch { /* Listener isolation. */ }
      }
    }
  }

  #onClose(socket, event) {
    const current = this.socket === socket;
    if (current) { this.socket = null; this.crashedSessions.clear(); }
    for (const [id, pending] of this.pending) {
      if (pending.socket !== socket) continue;
      clearTimeout(pending.timer);
      const error = cdpTransportError(`CDP connection closed: ${pending.method}`, "CDP_CONNECTION_CLOSED", pending.method);
      Object.assign(error, { closeCode: Number.isInteger(event?.code) ? event.code : undefined, operationMayHaveCompleted: true });
      pending.reject(error);
      this.pending.delete(id);
    }
    for (const [method, listeners] of this.listeners) {
      const remaining = [];
      for (const listener of listeners) {
        if (listener.socket !== socket && !(current && !listener.socket)) { remaining.push(listener); continue; }
        clearTimeout(listener.timer);
        listener.reject(new Error(`CDP connection closed while waiting for ${method}`));
      }
      if (remaining.length) this.listeners.set(method, remaining);
      else this.listeners.delete(method);
    }
    if (!current) return;
    for (const listener of this.closeListeners) {
      try { listener(); } catch { /* Listener isolation. */ }
    }
  }

  #clearCrash(sessionId) {
    if (sessionId) this.crashedSessions.delete(sessionId);
    else this.crashedSessions.clear();
  }
}

class CdpSessionConnection {
  constructor(connection, sessionId) {
    this.connection = connection;
    this.sessionId = sessionId;
    this.wsUrl = connection.wsUrl;
  }

  async connect() {
    await this.connection.connect();
    return this;
  }

  async send(method, params = {}, timeoutMs = 15000) {
    return await this.connection.sendTo(this.sessionId, method, params, timeoutMs);
  }

  isCrashed() { return this.connection.isCrashed(this.sessionId); }

  on(method, listener) {
    return this.connection.on(method, (params, sessionId) => {
      if (sessionId === this.sessionId) listener(params, sessionId);
    });
  }

  onClose(listener) {
    return this.connection.onClose(listener);
  }

  close() {
    // A session view never owns the underlying browser target connection.
  }
}

class CdpFrameContextConnection {
  constructor(connection, executionContextId, offset) {
    this.connection = connection;
    this.executionContextId = executionContextId;
    this.offset = offset;
    this.wsUrl = connection.wsUrl;
  }

  async connect() {
    await this.connection.connect();
    return this;
  }

  isCrashed() { return this.connection.isCrashed(); }

  async send(method, params = {}, timeoutMs = 15000) {
    if (method === "Runtime.evaluate") {
      return await this.connection.send(method, { ...params, contextId: this.executionContextId }, timeoutMs);
    }
    if (method.startsWith("Input.") && (params.x !== undefined || params.y !== undefined)) {
      return await this.connection.send(method, {
        ...params,
        ...(params.x !== undefined ? { x: Number(params.x) + this.offset.x } : {}),
        ...(params.y !== undefined ? { y: Number(params.y) + this.offset.y } : {})
      }, timeoutMs);
    }
    return await this.connection.send(method, params, timeoutMs);
  }

  async setFileInputFiles(expression, files) {
    const remote = await this.connection.send("Runtime.evaluate", {
      expression,
      contextId: this.executionContextId,
      returnByValue: false,
      awaitPromise: true,
      userGesture: true
    });
    const objectId = remote.result?.objectId;
    if (!objectId) throw new Error("file input is no longer available; call browser_state again");
    try {
      await this.connection.send("DOM.setFileInputFiles", { files, objectId });
    } finally {
      await this.connection.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }

  async resolveElementBox(expression) {
    const remote = await this.connection.send("Runtime.evaluate", {
      expression,
      contextId: this.executionContextId,
      returnByValue: false,
      awaitPromise: true,
      userGesture: true
    });
    const objectId = remote.result?.objectId;
    if (!objectId) return null;
    try {
      await this.connection.send("DOM.scrollIntoViewIfNeeded", { objectId }).catch(() => {});
      const [content, flags, metrics] = await Promise.all([
        this.connection.send("DOM.getContentQuads", { objectId }),
        this.connection.send("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: "function() { return { disabled: Boolean(this.disabled || this.getAttribute('aria-disabled') === 'true') }; }",
          returnByValue: true
        }),
        this.connection.send("Page.getLayoutMetrics")
      ]);
      const quad = content.quads?.find((item) => Array.isArray(item) && item.length >= 8);
      if (!quad) return null;
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      const viewport = metrics.cssVisualViewport ?? metrics.visualViewport ?? metrics.cssLayoutViewport ?? metrics.layoutViewport ?? {};
      return {
        x: (Math.min(...xs) + Math.max(...xs)) / 2 - this.offset.x,
        y: (Math.min(...ys) + Math.max(...ys)) / 2 - this.offset.y,
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
        viewportWidth: Number(viewport.clientWidth ?? 1),
        viewportHeight: Number(viewport.clientHeight ?? 1),
        disabled: Boolean(flags.result?.value?.disabled)
      };
    } finally {
      await this.connection.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }

  on(method, listener) {
    return this.connection.on(method, (params, sessionId) => {
      if (!sessionId) listener(params, sessionId);
    });
  }

  onClose(listener) {
    return this.connection.onClose(listener);
  }

  close() {
    // A frame execution-context view never owns the page connection.
  }
}

export async function fetchJson(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const path = new URL(url).pathname;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      const error = new Error(`CDP HTTP ${response.status} for ${path}`);
      Object.assign(error, { code: "CDP_HTTP_STATUS", cdpPath: path, httpStatus: response.status });
      await response.body?.cancel().catch(() => {});
      throw error;
    }
    // The deadline covers reading the body too: an open HTTP connection is not
    // a successful CDP response until its complete JSON document has arrived.
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch (cause) {
      const error = new Error(`Invalid JSON from CDP HTTP GET ${path}`, { cause });
      Object.assign(error, { code: "CDP_HTTP_INVALID_JSON", cdpPath: path });
      throw error;
    }
  } catch (cause) {
    if (["CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON"].includes(cause?.code)) throw cause;
    const rawCode = controller.signal.aborted ? "ETIMEDOUT" : cause?.cause?.code ?? cause?.code;
    const networkCode = typeof rawCode === "string" && /^[A-Z0-9_]{1,80}$/i.test(rawCode) ? rawCode.toUpperCase() : "FETCH_FAILED";
    const error = new Error(`CDP HTTP GET ${path} failed (${networkCode})`, { cause });
    Object.assign(error, { code: "CDP_HTTP_REQUEST_FAILED", cdpPath: path, networkCode });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForCdp(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const version = await fetchJson(`${baseUrl}/json/version`, 1500);
      if (version.webSocketDebuggerUrl) return version;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`Browser CDP endpoint did not become ready${lastError ? `: ${lastError.message}` : ""}`);
}

export async function listPageTargets(baseUrl) {
  const url = `${baseUrl}/json/list`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const targets = await fetchJson(url, 5000);
      return targets.filter((target) => target.type === "page" && target.webSocketDebuggerUrl);
    } catch (error) {
      if (attempt >= 2 || !isTransientCdpHttpFailure(error)) throw error;
      await sleep(100 * (attempt + 1));
    }
  }
}

function isTransientCdpHttpFailure(error) {
  return error?.code === "CDP_HTTP_REQUEST_FAILED" && [
    "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN",
    "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "FETCH_FAILED"
  ].includes(error.networkCode);
}

export async function connectPage(baseUrl, targetId, options = {}) {
  const targets = await listPageTargets(baseUrl);
  const target = targetId
    ? targets.find((item) => item.id === targetId)
    : targets.find((item) => item.url && item.url !== "about:blank" && !item.url.startsWith("devtools://"))
      ?? targets.at(-1);
  if (!target) throw new Error("No page target is available");
  const connection = new CdpConnection(target.webSocketDebuggerUrl, options);
  return await initializePage(connection, target);
}

export async function initializePage(connection, target) {
  try {
    await connection.connect();
    await connection.send("Inspector.enable");
    if (!connection.isCrashed()) {
      await connection.send("Runtime.enable");
      await connection.send("Page.enable");
    }
    return { connection, target };
  } catch (error) {
    if (error?.code === "BROWSER_PAGE_CRASHED") return { connection, target };
    connection.close();
    throw error;
  }
}

export async function closePageTarget(baseUrl, targetId, options = {}) {
  const version = await fetchJson(`${baseUrl}/json/version`, 5000);
  // Closing a target through its own socket races the command response against
  // target destruction. The browser transport survives the page being closed.
  const connection = new CdpConnection(version.webSocketDebuggerUrl, options);
  try {
    const result = await connection.send("Target.closeTarget", { targetId });
    if (!result.success) throw new Error("browser refused to close the page target");
  } finally {
    connection.close();
  }
}

export async function evaluate(connection, expression, { awaitPromise = true, returnByValue = true, timeoutMs = 15000 } = {}) {
  const result = await connection.send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue,
    userGesture: true
  }, timeoutMs);
  if (result.exceptionDetails) {
    const exceptionName = safeExceptionName(result.exceptionDetails.exception?.className);
    const networkFailure = /(?:failed to fetch|fetch failed|load failed|networkerror)/i.test(String(result.exceptionDetails.text ?? ""));
    const message = networkFailure
      ? `Browser page script hit a failed network request (${exceptionName}) during Runtime.evaluate`
      : `Browser page script threw ${exceptionName} during Runtime.evaluate`;
    const error = new Error(message);
    Object.assign(error, { code: "BROWSER_PAGE_EVALUATION_FAILED", method: "Runtime.evaluate", operationMayHaveCompleted: true });
    throw error;
  }
  return result.result?.value;
}

function cdpTransportError(message, code, method, cause) {
  const error = cause ? new Error(message, { cause }) : new Error(message);
  Object.assign(error, { code, ...(method ? { method } : {}) });
  return error;
}

function safeExceptionName(value) {
  return safeExceptionNames.has(value) ? value : "an exception";
}
