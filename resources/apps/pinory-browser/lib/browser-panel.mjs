import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync, renameSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { connectPage, listPageTargets } from "./cdp.mjs";
import { getAccount, readJson } from "./storage.mjs";
import { displayMetadata } from "./display-runtime.mjs";
import { paths, browserPathsFor, withBrowserContext } from "./paths.mjs";
import { isProcessAlive } from "./file-lock.mjs";
import { acquireManualControl, manualControlStatus, readManualControlLease, releaseManualControl, renewManualControl } from "./manual-control.mjs";
import { validateBrowserUrl } from "./browser-manager.mjs";
import { readLaunchSettings } from "./launch-settings.mjs";

const panelId = "browser";
const maxScreenshotBytes = 8 * 1024 * 1024;
const maxGesturePoints = 80;
const maxPanelStates = 32;
const panelStateIdleMs = 5 * 60 * 1000;
const maxMediaSessionDirs = 40;
const panelStates = new Map();
let browserManager;
export function setBrowserPanelManager(manager) { browserManager = manager; }

async function sessionTargets(runtime) {
  const live = browserManager?.sessions.get(runtime.session);
  if (live) return browserManager.pageTargets(live);
  return (await listPageTargets(runtime.cdpUrl)).filter(target => runtime.ownedTargets?.includes(target.id));
}

export async function handleBrowserPanelRequest(request) {
  return withBrowserContext(request, () => handleScopedPanelRequest(request));
}
async function handleScopedPanelRequest({ projectDir, sessionId, action, payload = {} }) {
  assertPanelSessionId(sessionId);
  const owner = panelOwner(projectDir, sessionId);
  const state = getPanelState(projectDir, sessionId);
  const execute = async () => {
    if (payload.expectedSession && state.runtimeSession !== payload.expectedSession) throw new Error("Browser selection has changed.");
    if (action === "release_control" && payload.ifHeld && !manualControlStatus(state.runtimeSession, owner).heldByCurrentPanel) return panelResponse(state, owner, {});
    switch (String(action ?? "bootstrap")) {
      case "bootstrap": return await bootstrapPanel(state, owner);
      case "metadata": { const runtime = findRuntime(state.runtimeSession); return { session: state.runtimeSession, runtime: runtime ? publicRuntime(runtime) : null }; }
      case "refresh": return await refreshPanel(state, owner);
      case "take_control": return await takeControl(state, owner, payload.waitForIdle === true);
      case "release_control": return releaseControl(state, owner);
      case "renew_control": return renewControl(state, owner);
      case "select_session": return await selectSession(state, owner, payload);
      case "switch_tab": return await switchTab(state, owner, payload);
      case "new_tab": return await newTab(state, owner, payload);
      case "close_tab": return await closeTab(state, owner, payload);
      case "navigate": return await navigate(state, owner, payload);
      case "history": return await historyAction(state, owner, payload);
      case "pointer": return await pointerAction(state, owner, payload);
      case "wheel": return await wheelAction(state, owner, payload);
      case "key": return await keyAction(state, owner, payload);
      case "close_panel": return closePanel(state, owner);
      default: throw new Error(`unknown browser panel action: ${String(action)}`);
    }
  };
  const run = (state.queue ?? Promise.resolve()).catch(() => {}).then(() => browserManager
    ? browserManager.withActivity(execute, { session: state.runtimeSession,
      touch: ["take_control", "select_session", "switch_tab", "new_tab", "close_tab", "navigate", "history", "pointer", "wheel", "key"].includes(action) })
    : execute());
  state.queue = run;
  try {
    return await run;
  } finally {
    if (state.queue === run) state.queue = null;
  }
}

function getPanelState(projectDir, sessionId) {
  const key = `${projectDir}\0${sessionId}`;
  let state = panelStates.get(key);
  if (!state) {
    state = { key, projectDir, sessionId, runtimeSession: null, targetId: null, epoch: 0, mouse: { x: 10, y: 10 }, page: null, queue: null, lastUsedAt: Date.now() };
    panelStates.set(key, state);
  }
  const now = Date.now();
  state.lastUsedAt = now;
  for (const candidate of panelStates.values()) {
    if (candidate !== state && now - candidate.lastUsedAt > panelStateIdleMs) disposePanelState(candidate);
  }
  while (panelStates.size > maxPanelStates) {
    const oldest = [...panelStates.values()].filter((candidate) => candidate !== state).sort((left, right) => left.lastUsedAt - right.lastUsedAt)[0];
    if (!oldest) break;
    disposePanelState(oldest);
  }
  return state;
}

async function bootstrapPanel(state, owner) {
  prunePanelMedia(state.projectDir, state.sessionId);
  const runtimes = listRuntimes();
  if (!state.runtimeSession || !runtimes.some((item) => item.session === state.runtimeSession)) {
    state.runtimeSession = runtimes[0]?.session ?? null;
    state.targetId = null;
  }
  if (!state.runtimeSession) return emptyPanel(state, owner, runtimes);
  return await refreshPanel(state, owner, { runtimes });
}

async function refreshPanel(state, owner, extra = {}) {
  const runtimes = extra.runtimes ?? listRuntimes();
  const runtime = findRuntime(state.runtimeSession) ?? runtimes[0];
  if (!runtime) {
    closePanelPage(state);
    state.runtimeSession = null;
    state.targetId = null;
    return emptyPanel(state, owner, runtimes);
  }
  state.runtimeSession = runtime.session;
  if (runtime.pageStatus === "disconnected") return disconnectedPanel(state, owner, runtime, runtimes);
  let targets;
  try { targets = await sessionTargets(runtime); }
  catch (error) {
    if (error?.code !== "CDP_HTTP_REQUEST_FAILED") throw error;
    return disconnectedPanel(state, owner, runtime, runtimes);
  }
  const selected = targets.find((target) => target.id === state.targetId) ?? targets.find((target) => target.id === runtime.target?.id) ?? targets.at(-1);
  if (!selected) return panelResponse(state, owner, { runtimes, tabs: [], view: null, message: "当前会话没有可显示的标签页" });
  state.targetId = selected.id;
  const tabs = panelTabs(state, targets, selected.id);
  if (runtime.pageStatus === "crashed" && runtime.target?.id === selected.id) return crashedPanel(state, owner, runtime, selected, { runtimes, tabs });
  if (displayMetadata(runtime.session).backend === "rfb") {
    const page = await getPanelPage(state, runtime, selected.id);
    if (page.connection.isCrashed?.()) return crashedPanel(state, owner, runtime, selected, { runtimes, tabs });
    return panelResponse(state, owner, { runtimes, tabs, runtime: { ...publicRuntime(runtime), pageStatus: "connected" }, view: { url: selected.url, title: selected.title, targetId: selected.id }, display: { backend: "rfb" } });
  }
  return await capturePanel(state, owner, runtime, selected, { runtimes, tabs });
}

function emptyPanel(state, owner, runtimes) {
  const starting = Boolean(browserManager?.launchingSessions.size);
  return panelResponse(state, owner, { runtimes, tabs: [], runtime: null, view: null, display: null, starting,
    message: starting ? "正在启动浏览器…" : "没有运行中的浏览器会话" });
}

function disconnectedPanel(state, owner, runtime, runtimes) {
  closePanelPage(state);
  return panelResponse(state, owner, {
    runtimes, tabs: [], runtime: { ...publicRuntime(runtime), pageStatus: "disconnected" }, view: null, display: null,
    message: "浏览器连接已断开，当前画面不可用。主进程状态由运行监测确认；不会自动重启浏览器或重放任务。"
  });
}

async function takeControl(state, owner, waitForIdle) {
  if (!state.runtimeSession) throw new Error("没有选择浏览器会话");
  try {
    acquireManualControl(state.runtimeSession, owner);
  } catch (error) {
    if (!waitForIdle || !error.retryAfterMs) throw error;
    await pause(error.retryAfterMs);
    acquireManualControl(state.runtimeSession, owner);
  }
  try {
    const runtime = findRuntime(state.runtimeSession);
    if (state.targetId && runtime) await focusControlledDisplay(state, owner, runtime);
    return await refreshPanel(state, owner);
  } catch (error) {
    releaseManualControl(state.runtimeSession, owner, { force: true });
    throw error;
  }
}

function releaseControl(state, owner) {
  if (state.runtimeSession) releaseManualControl(state.runtimeSession, owner, { targetId: state.targetId });
  return { ok: true, lease: state.runtimeSession ? manualControlStatus(state.runtimeSession, owner) : { active: false, heldByCurrentPanel: false } };
}

function renewControl(state, owner) {
  if (!state.runtimeSession) throw new Error("没有选择浏览器会话");
  return { ok: true, lease: renewManualControl(state.runtimeSession, owner) };
}

function closePanel(state, owner) {
  if (state.runtimeSession && manualControlStatus(state.runtimeSession, owner).heldByCurrentPanel) {
    releaseManualControl(state.runtimeSession, owner, { targetId: state.targetId });
  }
  disposePanelState(state);
  return { ok: true };
}

async function selectSession(state, owner, payload) {
  const session = String(payload?.session ?? "");
  if (!listRuntimes().some((item) => item.session === session)) throw new Error("browser session is not available");
  if (state.runtimeSession && readManualControlLease(state.runtimeSession)?.owner === owner && state.runtimeSession !== session) {
    releaseManualControl(state.runtimeSession, owner, { targetId: state.targetId });
  }
  if (state.runtimeSession !== session) closePanelPage(state);
  state.runtimeSession = session;
  state.targetId = null;
  return await refreshPanel(state, owner);
}

async function switchTab(state, owner, payload) {
  const runtime = requireRuntime(state);
  const targetId = String(payload?.targetId ?? "");
  const targets = await sessionTargets(runtime);
  const selected = targets.find((target) => target.id === targetId);
  if (!selected) throw new Error("page target is no longer available");
  validateTargetUrl(selected.url, runtime);
  state.targetId = selected.id;
  await focusControlledDisplay(state, owner, runtime);
  return await refreshPanel(state, owner);
}

async function focusControlledDisplay(state, owner, runtime) {
  const live = browserManager?.sessions.get(runtime.session);
  const privateHeadless = live?.browser?.members.size === 1 && live.mode !== "attached"
    && readLaunchSettings(live.browser.signature)?.headed === false;
  if (!privateHeadless && displayMetadata(runtime.session).backend !== "rfb") return;
  if (!manualControlStatus(runtime.session, owner).heldByCurrentPanel || !live?.ownedTargets.has(state.targetId)) return;
  const page = await getPanelPage(state, runtime, state.targetId);
  if (!page.connection.isCrashed?.()) await page.connection.send("Page.bringToFront");
}

async function newTab(state, owner, payload) {
  requireLease(state, owner);
  const runtime = requireRuntime(state);
  const url = String(payload?.url ?? "about:blank");
  validateUrl(url, runtime);
  const live = browserManager?.sessions.get(runtime.session);
  if (!live) throw new Error("browser session is no longer available");
  const opened = await browserManager.openPanelTab(runtime.session, url);
  state.targetId = opened.targetId ?? live.target?.id ?? null;
  if (state.targetId) await focusControlledDisplay(state, owner, runtime);
  return await refreshPanel(state, owner);
}

async function closeTab(state, owner, payload) {
  requireLease(state, owner);
  const runtime = requireRuntime(state);
  const targetId = String(payload?.targetId ?? state.targetId ?? "");
  if (!targetId) throw new Error("targetId is required");
  const targets = await sessionTargets(runtime);
  if (!targets.some(target => target.id === targetId)) throw new Error("page does not belong to this browser session");
  if (targets.length === 1) throw new Error("Cannot close the only tab of an active session.");
  const order = panelTabs(state, targets, state.targetId).map(tab => tab.id);
  const index = order.indexOf(targetId);
  const next = order[index + 1] ?? order[index - 1];
  if (state.page?.targetId === targetId) closePanelPage(state);
  const live = browserManager?.sessions.get(runtime.session);
  if (live?.endpoint) await browserManager.closeTarget(live, targetId);
  else {
    const response = await fetch(`${runtime.cdpUrl}/json/close/${encodeURIComponent(targetId)}`, { method: "GET", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`failed to close tab: HTTP ${response.status}`);
  }
  const deadline = Date.now() + 3000;
  let remaining = await sessionTargets(runtime);
  while (remaining.some(target => target.id === targetId)) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for the tab to close.");
    await pause(40);
    remaining = await sessionTargets(runtime);
  }
  if (state.targetId === targetId) {
    state.targetId = remaining.find(target => target.id === next)?.id ?? remaining[0]?.id ?? null;
    if (state.targetId) await focusControlledDisplay(state, owner, runtime);
  }
  return await refreshPanel(state, owner);
}

async function navigate(state, owner, payload) {
  requireLease(state, owner);
  const runtime = requireRuntime(state);
  const url = String(payload?.url ?? "");
  validateUrl(url, runtime);
  const page = await getPanelPage(state, runtime, state.targetId);
  const wasCrashed = page.connection.isCrashed?.();
  const navigation = await page.connection.send("Page.navigate", { url });
  if (navigation.errorText) throw new Error("page navigation failed: " + navigation.errorText);
  if (wasCrashed) closePanelPage(state);
  await pause(250);
  return await refreshPanel(state, owner);
}

async function historyAction(state, owner, payload) {
  requireLease(state, owner);
  const runtime = requireRuntime(state);
  const action = String(payload?.action ?? "");
  const method = action === "back" ? "Page.goBack" : action === "forward" ? "Page.goForward" : action === "reload" ? "Page.reload" : "";
  if (!method) throw new Error("history action must be back, forward, or reload");
  const page = await getPanelPage(state, runtime, state.targetId);
  const wasCrashed = page.connection.isCrashed?.();
  await page.connection.send(method);
  if (wasCrashed) closePanelPage(state);
  await pause(250);
  return await refreshPanel(state, owner);
}

async function pointerAction(state, owner, payload) {
  requireLease(state, owner);
  requireCurrentView(state, payload);
  const runtime = requireRuntime(state);
  const page = await getPanelPage(state, runtime, state.targetId);
  const metrics = await readMetrics(page.connection);
  const kind = String(payload?.kind ?? "click");
  const button = kind === "right" ? "right" : "left";
  const points = kind === "gesture" ? normalizePoints(payload?.points, metrics) : [normalizePoint(payload, metrics)];
  const first = points[0];
  const last = points.at(-1);
  await page.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: first.x, y: first.y, button: "none" });
  if (kind === "gesture") {
    await page.connection.send("Input.dispatchMouseEvent", { type: "mousePressed", x: first.x, y: first.y, button: "left", buttons: 1, clickCount: 1 });
    for (const point of points.slice(1)) {
      await page.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "left", buttons: 1 });
    }
    await page.connection.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: last.x, y: last.y, button: "left", buttons: 0, clickCount: 1 });
  } else {
    const clickCount = kind === "double" ? 2 : 1;
    await page.connection.send("Input.dispatchMouseEvent", { type: "mousePressed", x: first.x, y: first.y, button, buttons: button === "left" ? 1 : 2, clickCount });
    await page.connection.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: first.x, y: first.y, button, buttons: 0, clickCount });
  }
  state.mouse = last;
  return await refreshPanel(state, owner);
}

async function wheelAction(state, owner, payload) {
  requireLease(state, owner);
  requireCurrentView(state, payload);
  const runtime = requireRuntime(state);
  const page = await getPanelPage(state, runtime, state.targetId);
  const metrics = await readMetrics(page.connection);
  const point = normalizePoint({ x: payload?.x ?? state.mouse.x, y: payload?.y ?? state.mouse.y }, metrics);
  const deltaX = boundedNumber(payload?.deltaX, -3000, 3000);
  const deltaY = boundedNumber(payload?.deltaY, -3000, 3000);
  await page.connection.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX, deltaY });
  state.mouse = point;
  return await refreshPanel(state, owner);
}

async function keyAction(state, owner, payload) {
  requireLease(state, owner);
  requireCurrentView(state, payload);
  const events = Array.isArray(payload?.events) ? payload.events : [payload];
  if (events.length < 1 || events.length > 32) throw new Error("keyboard batch must contain 1 to 32 events");
  const descriptors = events.map(panelKeyDescriptor);
  const runtime = requireRuntime(state);
  const page = await getPanelPage(state, runtime, state.targetId);
  for (const descriptor of descriptors) {
    await page.connection.send("Input.dispatchKeyEvent", { type: descriptor.text ? "keyDown" : "rawKeyDown", ...descriptor });
    await page.connection.send("Input.dispatchKeyEvent", { type: "keyUp", ...descriptor, text: undefined, unmodifiedText: undefined });
  }
  return panelResponse(state, owner, {});
}

export function panelKeyDescriptor(event) {
  const key = String(event?.key ?? "");
  const code = String(event?.code ?? "");
  if (!key || key.length > 80 || !code || code.length > 80) throw new Error("invalid keyboard event");
  const modifiers = boundedInteger(event?.modifiers ?? 0, 0, 15);
  const text = typeof event?.text === "string" && [...event.text].length <= 2 ? event.text : undefined;
  const named = {
    Enter: ["Enter", 13], Tab: ["Tab", 9], Escape: ["Escape", 27], Backspace: ["Backspace", 8], Delete: ["Delete", 46], Insert: ["Insert", 45],
    Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34], ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39]
  };
  let normalizedCode = code;
  let virtualKeyCode = 0;
  if (key === " " || key === "Spacebar") {
    normalizedCode = "Space";
    virtualKeyCode = 32;
  } else if (named[key]) {
    [normalizedCode, virtualKeyCode] = named[key];
  } else if (/^F(?:[1-9]|1[0-2])$/.test(key)) {
    normalizedCode = key;
    virtualKeyCode = 111 + Number(key.slice(1));
  } else if ([...key].length === 1) {
    const upper = key.toUpperCase().codePointAt(0) ?? 0;
    virtualKeyCode = upper <= 255 ? upper : 0;
  } else {
    throw new Error("unsupported keyboard key");
  }
  return {
    key: key === "Spacebar" ? " " : key,
    code: normalizedCode,
    modifiers,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(Number.isInteger(event?.location) ? { location: event.location } : {})
  };
}

async function capturePanel(state, owner, runtime, target, extra = {}) {
  validateTargetUrl(target.url, runtime);
  const page = await getPanelPage(state, runtime, target.id);
  if (page.connection.isCrashed?.()) return crashedPanel(state, owner, runtime, target, extra);
  try {
    const metrics = await readMetrics(page.connection);
    const screenshot = await captureScreenshotWithRetry(page.connection);
    const data = Buffer.from(String(screenshot.data ?? ""), "base64");
    if (data.length === 0 || data.length > maxScreenshotBytes) throw new Error("browser screenshot is empty or too large");
    state.epoch += 1;
    const mediaPath = process.env.PINORY_BROWSER_CORE_SERVICE === "1" ? undefined : writePanelScreenshot(state, data);
    return panelResponse(state, owner, {
      ...extra,
      runtime: { ...publicRuntime(runtime), pageStatus: "connected" },
      tabs: extra.tabs ?? panelTabs(state, await sessionTargets(runtime), target.id),
      view: { epoch: state.epoch, mediaPath, image: `data:image/jpeg;base64,${data.toString("base64")}`, targetId: target.id, url: target.url, title: target.title || "", metrics, challenge: await detectPageChallenge(page.connection) }
    });
  } catch (error) {
    if (error?.code === "BROWSER_PAGE_CRASHED") return crashedPanel(state, owner, runtime, target, extra);
    closePanelPage(state);
    throw error;
  }
}

function crashedPanel(state, owner, runtime, target, extra = {}) {
  state.epoch += 1;
  return panelResponse(state, owner, {
    ...extra,
    runtime: { ...publicRuntime(runtime), pageStatus: "crashed" },
    view: { epoch: state.epoch, targetId: target.id, url: target.url, title: target.title || "", crashed: true },
    message: "页面的渲染进程已崩溃；可以接管后恢复页面，不会自动重跑任务。"
  });
}

function panelResponse(state, owner, value) {
  return {
    ok: true,
    starting: false,
    session: state.runtimeSession,
    lease: state.runtimeSession ? manualControlStatus(state.runtimeSession, owner) : { active: false, heldByCurrentPanel: false },
    ...value,
    ...(Array.isArray(value.runtimes) ? { runtimes: value.runtimes.map(publicRuntime) } : {})
  };
}

function requireLease(state, owner) {
  if (!state.runtimeSession) throw new Error("没有选择浏览器会话");
  const lease = manualControlStatus(state.runtimeSession, owner);
  if (!lease.active || !lease.heldByCurrentPanel) {
    const error = new Error("take control before sending browser input");
    error.code = "MANUAL_CONTROL_REQUIRED";
    throw error;
  }
}

function requireCurrentView(state, payload) {
  const epoch = Number(payload?.epoch);
  const targetId = String(payload?.targetId ?? "");
  if (!Number.isInteger(epoch) || epoch !== state.epoch || !targetId || targetId !== state.targetId) {
    const error = new Error("browser view is stale; refresh before sending input");
    error.code = "STALE_BROWSER_VIEW";
    throw error;
  }
}

function requireRuntime(state) {
  const runtime = findRuntime(state.runtimeSession);
  if (!runtime) throw new Error("browser session is no longer available");
  return runtime;
}

function listRuntimes() {
  if (browserManager) return browserManager.listSessions().filter(runtime => !browserManager.sessions.get(runtime.session)?.stopping);
  const registry = readJson(paths.runtimesFile, { version: 1, runtimes: {} });
  return Object.values(registry.runtimes ?? {})
    .filter(runtime => runtime.ownerHostname === hostname())
    .filter((runtime) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(String(runtime.session ?? "")))
    .filter((runtime) => isLoopbackCdpUrl(runtime.cdpUrl) && Number.isInteger(Number(runtime.pid)) && isProcessAlive(Number(runtime.pid)))
    .sort((left, right) => String(right.startedAt ?? "").localeCompare(String(left.startedAt ?? "")))
    ;
}

function findRuntime(session) {
  if (!session) return null;
  if (browserManager?.sessions.has(session)) {
    const runtime = browserManager.get(session);
    return runtime.starting || runtime.stopping ? null : browserManager.sessionSummary(session);
  }
  return listRuntimes().find((runtime) => runtime.session === session) ?? null;
}

function publicRuntime(runtime) {
  return {
    session: runtime.session,
    sessionName: runtime.sessionName ?? runtime.session,
    accountId: runtime.accountId,
    mode: runtime.mode,
    pageStatus: runtime.pageStatus ?? "unverified",
    interactionMode: runtime.interactionMode ?? "humanized",
    startedAt: runtime.startedAt,
    recovered: runtime.recovered === true,
    usesProxyGateway: runtime.usesProxyGateway === true
  };
}

function panelTabs(state, targets, selectedId) {
  // Chromium may reorder targets on focus. Retain the order the user sees.
  const byId = new Map(targets.map(target => [target.id, target]));
  state.tabOrder = [...new Set([...(state.tabOrder ?? []), ...byId.keys()])].filter(id => byId.has(id));
  return state.tabOrder.map(id => publicTarget(byId.get(id), id === selectedId));
}

function publicTarget(target, active) {
  return { id: target.id, title: String(target.title ?? "").slice(0, 300), url: String(target.url ?? ""), active };
}

function validateTargetUrl(url, runtime) {
  validateUrl(String(url || "about:blank"), runtime);
}

function validateUrl(url, runtime) {
  const account = runtime.accountId ? getAccount(runtime.accountId, runtime.accountScope) : runtime.allowedDomains?.length ? { id: runtime.accountId ?? runtime.session, allowedDomains: runtime.allowedDomains } : null;
  validateBrowserUrl(url, account);
}

async function getPanelPage(state, runtime, targetId) {
  if (state.page?.session === runtime.session && state.page.cdpUrl === runtime.cdpUrl && state.page.targetId === targetId) return state.page;
  closePanelPage(state);
  const live = browserManager?.sessions.get(runtime.session);
  const page = live ? await browserManager.connectTarget(live, targetId) : await connectPage(runtime.cdpUrl, targetId);
  const cached = { ...page, session: runtime.session, cdpUrl: runtime.cdpUrl, targetId, unsubscribe: null };
  cached.unsubscribe = page.connection.onClose(() => {
    if (state.page === cached) state.page = null;
  });
  state.page = cached;
  return cached;
}

function closePanelPage(state) {
  const page = state.page;
  state.page = null;
  try { page?.unsubscribe?.(); } catch { /* Best effort. */ }
  try { page?.connection?.close(); } catch { /* Best effort. */ }
}

function disposePanelState(state) {
  closePanelPage(state);
  panelStates.delete(state.key);
}

async function captureScreenshotWithRetry(connection) {
  const params = { format: "jpeg", quality: 78, fromSurface: true, optimizeForSpeed: true };
  try {
    return await connection.send("Page.captureScreenshot", params, 1500);
  } catch (error) {
    if (!String(error?.message ?? "").includes("CDP command timed out: Page.captureScreenshot")) throw error;
    await pause(150);
    return await connection.send("Page.captureScreenshot", params, 8000);
  }
}

async function readMetrics(connection) {
  const result = await connection.send("Runtime.evaluate", {
    expression: `(() => ({ viewportWidth: innerWidth, viewportHeight: innerHeight, dpr: devicePixelRatio || 1, offsetX: visualViewport?.offsetLeft || 0, offsetY: visualViewport?.offsetTop || 0 }))()`,
    returnByValue: true
  });
  const value = result.result?.value ?? {};
  return {
    viewportWidth: boundedInteger(value.viewportWidth, 1, 10000),
    viewportHeight: boundedInteger(value.viewportHeight, 1, 10000),
    dpr: boundedNumber(value.dpr, 0.25, 8),
    offsetX: boundedNumber(value.offsetX, -10000, 10000),
    offsetY: boundedNumber(value.offsetY, -10000, 10000)
  };
}

async function detectPageChallenge(connection) {
  try {
    const result = await connection.send("Runtime.evaluate", {
      expression: `(() => { const text = String(document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 4000).toLowerCase(); const url = location.href.toLowerCase(); const matched = ['captcha', 'verify you are human', 'security verification', '人机验证', '安全验证'].filter((item) => text.includes(item) || url.includes(item)); return matched.length ? { detected: true, evidence: matched.slice(0, 3) } : null; })()`,
      returnByValue: true
    });
    return result.result?.value ?? null;
  } catch {
    return null;
  }
}

function writePanelScreenshot(state, data) {
  const dir = join(browserPathsFor(state.projectDir).panelsDir, panelId, state.sessionId);
  mkdirSync(dir, { recursive: true });
  const fileName = `view-${state.epoch % 2}.jpg`;
  const target = join(dir, fileName);
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, data);
  rmSync(target, { force: true });
  renameSync(temporary, target);
  return fileName;
}

function normalizePoints(points, metrics) {
  if (!Array.isArray(points) || points.length < 2 || points.length > maxGesturePoints) throw new Error("gesture requires 2 to 80 points");
  return points.map((point) => normalizePoint(point, metrics));
}

function normalizePoint(point, metrics) {
  const x = boundedNumber(point?.x, 0, metrics.viewportWidth - 1);
  const y = boundedNumber(point?.y, 0, metrics.viewportHeight - 1);
  return { x, y };
}

function boundedNumber(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error("invalid numeric browser panel input");
  return Math.min(max, Math.max(min, number));
}

function boundedInteger(value, min, max) {
  return Math.trunc(boundedNumber(value, min, max));
}

function isLoopbackCdpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  } catch {
    return false;
  }
}

function prunePanelMedia(projectDir, currentSessionId) {
  const root = join(browserPathsFor(projectDir).panelsDir, panelId);
  if (!existsSync(root)) return;
  const entries = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== currentSessionId)
    .map((entry) => {
      const path = join(root, entry.name);
      try { return { path, modifiedAt: statSync(path).mtimeMs }; } catch { return null; }
    })
    .filter(Boolean)
    .sort((left, right) => right.modifiedAt - left.modifiedAt);
  for (const entry of entries.slice(maxMediaSessionDirs - 1)) {
    rmSync(entry.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

function panelOwner(projectDir, sessionId) {
  return `panel-${createHash("sha256").update(`${projectDir}\0${sessionId}`).digest("hex").slice(0, 32)}`;
}

function assertPanelSessionId(value) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(String(value ?? ""))) throw new Error("invalid panel session id");
}

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
