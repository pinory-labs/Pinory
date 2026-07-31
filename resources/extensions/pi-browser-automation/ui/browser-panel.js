const context = window.__PIAGENTUI_PANEL_CONTEXT__;
if (!context) throw new Error("PiAgentUI panel context is unavailable");

document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";

const elements = {
  session: document.querySelector("#session-select"),
  runtime: document.querySelector("#runtime-badge"),
  refresh: document.querySelector("#refresh-button"),
  control: document.querySelector("#control-button"),
  tabs: document.querySelector("#tab-strip"),
  back: document.querySelector("#back-button"),
  forward: document.querySelector("#forward-button"),
  reload: document.querySelector("#reload-button"),
  addressForm: document.querySelector("#address-form"),
  address: document.querySelector("#address-input"),
  newTab: document.querySelector("#new-tab-button"),
  viewport: document.querySelector("#viewport"),
  image: document.querySelector("#browser-image"),
  empty: document.querySelector("#empty-state"),
  loading: document.querySelector("#loading"),
  status: document.querySelector("#status-text"),
  meta: document.querySelector("#view-meta")
};

let panel = { runtimes: [], tabs: [], view: null, lease: { active: false, heldByCurrentPanel: false }, session: null };
let busy = false;
let leaseTimer = null;
let inputQueue = Promise.resolve();
let refreshAfterInputTimer = null;
let pointerGesture = null;
let lastClick = { at: 0, x: 0, y: 0 };
let wheelBatch = null;
let keyBatch = [];
let keyBatchTimer = null;
let renderedEpoch = null;
const inputActions = new Set(["pointer", "wheel", "key"]);

async function callPanel(action, payload = {}) {
  const actionPayload = inputActions.has(action) ? { ...payload, epoch: panel.view?.epoch, targetId: panel.view?.targetId } : payload;
  const response = await fetch("/api/plugin-api", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: context.projectId,
      pluginId: context.pluginId,
      apiId: "browser-panel",
      sessionId: context.sessionId,
      action,
      payload: actionPayload
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function run(action, payload = {}, { quiet = false } = {}) {
  if (!quiet) setBusy(true);
  try {
    const result = await callPanel(action, payload);
    mergePanel(result);
    render();
    return result;
  } catch (error) {
    showError(error);
    throw error;
  } finally {
    if (!quiet) setBusy(false);
  }
}

function mergePanel(result) {
  if (Array.isArray(result.runtimes)) panel.runtimes = result.runtimes;
  if (Array.isArray(result.tabs)) panel.tabs = result.tabs;
  if (Object.prototype.hasOwnProperty.call(result, "view")) panel.view = result.view;
  if (result.runtime) panel.runtime = result.runtime;
  if (result.lease) panel.lease = result.lease;
  if (Object.prototype.hasOwnProperty.call(result, "session")) panel.session = result.session;
  if (result.message) panel.message = result.message;
  syncLeaseTimer();
}

function render() {
  renderSessions();
  renderTabs();
  renderView();
  const hasSession = Boolean(panel.session);
  const controlled = Boolean(panel.lease?.active && panel.lease?.heldByCurrentPanel);
  elements.runtime.textContent = panel.runtime ? `${panel.runtime.mode || "browser"}${panel.runtime.accountId ? ` · ${panel.runtime.accountId}` : ""}` : "";
  elements.control.textContent = controlled ? "交还" : panel.lease?.active ? "已被接管" : "接管";
  elements.control.classList.toggle("active", controlled);
  elements.control.disabled = busy || !hasSession || Boolean(panel.lease?.active && !controlled);
  for (const control of [elements.back, elements.forward, elements.reload, elements.address, elements.newTab]) control.disabled = busy || !controlled;
  elements.refresh.disabled = busy || !hasSession;
  elements.image.classList.toggle("controllable", controlled);
  elements.status.className = panel.view?.challenge ? "challenge" : "";
  elements.status.textContent = panel.view?.challenge ? "页面需要人工处理" : controlled ? "人工控制中" : panel.lease?.active ? "其他面板正在控制" : hasSession ? "只读" : panel.message || "没有浏览器会话";
}

function renderSessions() {
  const current = elements.session.value;
  elements.session.replaceChildren();
  if (panel.runtimes.length === 0) {
    const option = document.createElement("option");
    option.textContent = "没有运行中的会话";
    option.value = "";
    elements.session.append(option);
    elements.session.disabled = true;
    return;
  }
  for (const runtime of panel.runtimes) {
    const option = document.createElement("option");
    option.value = runtime.session;
    option.textContent = `${runtime.session}${runtime.accountId ? ` · ${runtime.accountId}` : ""}`;
    option.selected = runtime.session === panel.session;
    elements.session.append(option);
  }
  elements.session.disabled = busy;
  if (!panel.session && current) elements.session.value = current;
}

function renderTabs() {
  elements.tabs.replaceChildren();
  for (const tab of panel.tabs) {
    const item = document.createElement("div");
    item.className = `tab-item${tab.id === panel.view?.targetId ? " active" : ""}`;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "tab-open";
    open.title = tab.title || tab.url || "标签页";
    open.addEventListener("click", () => void run("switch_tab", { targetId: tab.id }));
    const title = document.createElement("span");
    title.className = "tab-title";
    title.textContent = tab.title || shortUrl(tab.url) || "新标签页";
    open.append(title);
    item.append(open);
    if (panel.lease?.heldByCurrentPanel) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.title = "关闭标签页";
      close.setAttribute("aria-label", "关闭标签页");
      close.textContent = "×";
      close.addEventListener("click", () => void run("close_tab", { targetId: tab.id }));
      item.append(close);
    }
    elements.tabs.append(item);
  }
}

function renderView() {
  const view = panel.view;
  const hasView = Boolean(view?.mediaPath);
  elements.image.hidden = !hasView;
  elements.empty.hidden = hasView;
  if (!hasView) {
    elements.address.value = "";
    elements.meta.textContent = "";
    return;
  }
  if (renderedEpoch !== view.epoch) {
    const media = new URL(context.mediaUrl, location.origin);
    media.searchParams.set("path", view.mediaPath);
    media.searchParams.set("v", String(view.epoch));
    elements.image.src = media.pathname + media.search;
    renderedEpoch = view.epoch;
  }
  if (document.activeElement !== elements.address) elements.address.value = view.url || "";
  const metrics = view.metrics || {};
  elements.meta.textContent = `${metrics.viewportWidth || 0}×${metrics.viewportHeight || 0} · ${formatHost(view.url)}`;
  elements.image.alt = view.title ? `浏览器页面：${view.title}` : "浏览器页面";
}

function setBusy(value) {
  busy = value;
  elements.loading.hidden = !value;
  render();
}

function showError(error) {
  elements.status.className = "error";
  elements.status.textContent = String(error?.message || error).slice(0, 240);
}

function syncLeaseTimer() {
  const controlled = Boolean(panel.lease?.active && panel.lease?.heldByCurrentPanel);
  if (controlled && !leaseTimer) {
    leaseTimer = setInterval(() => {
      void run("renew_control", {}, { quiet: true }).catch(() => releaseLocalLease());
    }, 30000);
  } else if (!controlled && leaseTimer) {
    clearInterval(leaseTimer);
    leaseTimer = null;
  }
}

function releaseLocalLease() {
  panel.lease = { active: false, heldByCurrentPanel: false };
  syncLeaseTimer();
  render();
}

function queueInput(action, payload) {
  inputQueue = inputQueue
    .then(() => callPanel(action, payload))
    .then((result) => {
      mergePanel(result);
      render();
      scheduleRefreshAfterInput();
    })
    .catch((error) => showError(error));
  return inputQueue;
}

function queueKey(event) {
  keyBatch.push(event);
  if (keyBatch.length >= 32) return flushKeys();
  clearTimeout(keyBatchTimer);
  keyBatchTimer = setTimeout(flushKeys, 60);
}

function flushKeys() {
  clearTimeout(keyBatchTimer);
  keyBatchTimer = null;
  if (keyBatch.length === 0) return;
  const events = keyBatch.splice(0, 32);
  void queueInput("key", { events });
  if (keyBatch.length > 0) keyBatchTimer = setTimeout(flushKeys, 60);
}

function scheduleRefreshAfterInput(delay = 320) {
  clearTimeout(refreshAfterInputTimer);
  refreshAfterInputTimer = setTimeout(() => void run("refresh").catch(() => {}), delay);
}

function controlled() {
  return Boolean(!busy && panel.lease?.active && panel.lease?.heldByCurrentPanel && panel.view);
}

function eventPoint(event) {
  const rect = elements.image.getBoundingClientRect();
  const metrics = panel.view?.metrics;
  if (!metrics || rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: Math.max(0, Math.min(metrics.viewportWidth - 1, (event.clientX - rect.left) / rect.width * metrics.viewportWidth)),
    y: Math.max(0, Math.min(metrics.viewportHeight - 1, (event.clientY - rect.top) / rect.height * metrics.viewportHeight))
  };
}

function modifierMask(event) {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

elements.session.addEventListener("change", () => {
  if (elements.session.value) void run("select_session", { session: elements.session.value });
});
elements.refresh.addEventListener("click", () => void run("refresh"));
elements.control.addEventListener("click", () => void run(panel.lease?.heldByCurrentPanel ? "release_control" : "take_control"));
elements.back.addEventListener("click", () => void run("history", { action: "back" }));
elements.forward.addEventListener("click", () => void run("history", { action: "forward" }));
elements.reload.addEventListener("click", () => void run("history", { action: "reload" }));
elements.newTab.addEventListener("click", () => void run("new_tab", { url: "about:blank" }));
elements.addressForm.addEventListener("submit", (event) => {
  event.preventDefault();
  let url = elements.address.value.trim();
  if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
  if (url) void run("navigate", { url });
});

elements.image.addEventListener("pointerdown", (event) => {
  if (!controlled() || event.button !== 0) return;
  const point = eventPoint(event);
  if (!point) return;
  event.preventDefault();
  elements.image.focus({ preventScroll: true });
  elements.image.setPointerCapture(event.pointerId);
  elements.image.classList.add("dragging");
  pointerGesture = { pointerId: event.pointerId, startedAt: performance.now(), points: [point], last: point };
});

elements.image.addEventListener("pointermove", (event) => {
  if (!pointerGesture || pointerGesture.pointerId !== event.pointerId) return;
  const point = eventPoint(event);
  if (!point) return;
  const distance = Math.hypot(point.x - pointerGesture.last.x, point.y - pointerGesture.last.y);
  if (distance >= 5 && pointerGesture.points.length < 80) {
    pointerGesture.points.push(point);
    pointerGesture.last = point;
  }
});

elements.image.addEventListener("pointerup", (event) => {
  if (!pointerGesture || pointerGesture.pointerId !== event.pointerId) return;
  const gesture = pointerGesture;
  pointerGesture = null;
  elements.image.classList.remove("dragging");
  const point = eventPoint(event) || gesture.last;
  const start = gesture.points[0];
  const distance = Math.hypot(point.x - start.x, point.y - start.y);
  if (distance >= 7 || gesture.points.length > 2) {
    const points = [...gesture.points, point].slice(0, 80);
    void run("pointer", { kind: "gesture", points });
    return;
  }
  const now = performance.now();
  const double = now - lastClick.at < 360 && Math.hypot(point.x - lastClick.x, point.y - lastClick.y) < 8;
  lastClick = { at: now, x: point.x, y: point.y };
  void run("pointer", { kind: double ? "double" : "click", ...point });
});

elements.image.addEventListener("pointercancel", () => {
  pointerGesture = null;
  elements.image.classList.remove("dragging");
});

elements.image.addEventListener("contextmenu", (event) => {
  if (!controlled()) return;
  event.preventDefault();
  const point = eventPoint(event);
  if (point) void run("pointer", { kind: "right", ...point });
});

elements.image.addEventListener("wheel", (event) => {
  if (!controlled()) return;
  event.preventDefault();
  const point = eventPoint(event);
  if (!point) return;
  if (!wheelBatch) wheelBatch = { x: point.x, y: point.y, deltaX: 0, deltaY: 0, timer: null };
  wheelBatch.x = point.x;
  wheelBatch.y = point.y;
  wheelBatch.deltaX += event.deltaX;
  wheelBatch.deltaY += event.deltaY;
  clearTimeout(wheelBatch.timer);
  wheelBatch.timer = setTimeout(() => {
    const batch = wheelBatch;
    wheelBatch = null;
    void run("wheel", { x: batch.x, y: batch.y, deltaX: batch.deltaX, deltaY: batch.deltaY });
  }, 130);
}, { passive: false });

elements.image.addEventListener("keydown", (event) => {
  if (!controlled() || event.isComposing || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  event.preventDefault();
  const text = event.key.length === 1 && !(event.ctrlKey || event.altKey || event.metaKey) ? event.key : undefined;
  queueKey({ key: event.key, code: event.code || event.key, location: event.location, modifiers: modifierMask(event), text });
});

window.addEventListener("pagehide", () => {
  const body = JSON.stringify({
    projectId: context.projectId,
    pluginId: context.pluginId,
    apiId: "browser-panel",
    sessionId: context.sessionId,
    action: "close_panel",
    payload: {}
  });
  navigator.sendBeacon("/api/plugin-api", new Blob([body], { type: "application/json" }));
});

function shortUrl(value) {
  try { return new URL(value).hostname || value; } catch { return value || ""; }
}
function formatHost(value) {
  try { return new URL(value).hostname || "about:blank"; } catch { return ""; }
}

void run("bootstrap").catch(() => {});
