import { randomBytes, randomUUID } from "node:crypto";
import { browserCall, browserPanelCall, authorizeBrowser, onBrowserRevoked, browserStreams, type BrowserCaller } from "./service.ts";
import { browserSessionNamespace } from "./session-routing.ts";
import { DisplayTickets, type DisplayViewer } from "./display-tickets.ts";
import { getAppConnectionById } from "../../core/apps/service.ts";
import { pathKey } from "../../core/path-utils.ts";
import { runProjectTask } from "../../core/project-execution-gate.ts";
import { builtinBrowserView, selectedBrowserProvider } from "./provider.ts";
import { isBundledInstallation } from "../../core/builtin-trust.ts";

type Caller = BrowserCaller & { extensionId: string; extensionKind: "app" | "plugin"; connectionId?: string };
type Viewer = DisplayViewer & { connectionId: string };
const displayTickets = new DisplayTickets();
const viewers = new Map<string, Viewer>();
const generations = new Map<string, number>();
const controllers = new Set<string>();
type Chunk = { data?: string; done?: boolean };
type Stream = { viewer: Viewer; queue: Buffer[]; bytes: number; waiting?: (value: Chunk) => void; closed: boolean; reading: boolean };
const streams = new Map<string, Stream>();

function connection(projectDir: string, caller: Caller) {
  if (caller.extensionKind !== "app" || !caller.connectionId) throw new Error("浏览器画面需要有效的浏览器 App 连接");
  const value = getAppConnectionById(caller.connectionId);
  if (value.packageId !== caller.extensionId || pathKey(value.projectDir) !== pathKey(projectDir)) throw new Error("浏览器 App 所属项目不匹配");
  const selected = selectedBrowserProvider(projectDir);
  if (selected ? selected.entry || value.key !== selected.view || pathKey(value.installedPath) !== pathKey(selected.packagePath)
    : value.key !== builtinBrowserView || !isBundledInstallation("app", value.packageId, value.installedPath)) throw new Error("此面板不是项目所选的浏览器画面提供方");
  return value;
}
function closeStream(id: string) {
  const stream = streams.get(id); if (!stream) return;
  stream.closed = true; stream.queue.length = 0; stream.bytes = 0;
  stream.waiting?.({ done: true }); stream.waiting = undefined;
  browserStreams.close(stream.viewer.projectDir, id);
  streams.delete(id);
}
function closeViewer(viewer: Viewer) {
  for (const [id, stream] of streams) if (stream.viewer.id === viewer.id) closeStream(id);
  viewers.delete(viewer.id); controllers.delete(viewer.id);
  void browserPanelCall(viewer.projectDir, viewer.id, "close_panel").catch(() => {});
}
export function invalidateBrowserViewers(projectDir: string) {
  generations.set(projectDir, (generations.get(projectDir) ?? 0) + 1); displayTickets.revoke(projectDir);
  for (const viewer of viewers.values()) if (viewer.projectDir === projectDir) closeViewer(viewer);
}
onBrowserRevoked(invalidateBrowserViewers);
function validate(viewer: DisplayViewer): Viewer {
  const current = viewers.get(viewer.id);
  if (!current || current.expires <= Date.now() || current.projectDir !== viewer.projectDir || current.session !== viewer.session
    || current.generation !== viewer.generation || viewer.generation !== (generations.get(viewer.projectDir) ?? 0)) throw new Error("观看授权已撤销或失效");
  getAppConnectionById(current.connectionId);
  return current;
}
function ownedViewer(projectDir: string, caller: Caller, id: string): Viewer {
  const owner = connection(projectDir, caller), viewer = viewers.get(id);
  if (!viewer || viewer.connectionId !== owner.id) throw new Error("观看连接已失效，请重新连接");
  return validate(viewer);
}
export async function browserPanel(projectDir: string, caller: Caller, action: string, viewerId?: string, payload: Record<string, unknown> = {}, signal?: AbortSignal): Promise<any> {
  return runProjectTask(projectDir, () => operatePanel(projectDir, caller, action, viewerId, payload, signal), signal);
}
async function operatePanel(projectDir: string, caller: Caller, action: string, viewerId: string | undefined, payload: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
  const owner = connection(projectDir, caller);
  const manualCaller = { ...caller, panelOwner: owner.ownerSessionId ? `login:${owner.ownerSessionId}` : `view:${owner.id}` };
  const manualName = "manual";
  const manualSession = browserSessionNamespace(manualCaller).arguments({ session: manualName }).session;
  if (action === "observe") {
    for (const v of viewers.values()) if (v.expires <= Date.now()) closeViewer(v);
    const prior = viewers.get(viewerId ?? "");
    const reusable = prior?.connectionId === owner.id ? validate(prior) : undefined;
    await authorizeBrowser(projectDir, "display.observe", { session: reusable?.session }, caller, signal);
    if (!reusable && viewers.size >= 128) throw new Error("观看面板过多，请关闭闲置面板");
    const id = reusable?.id ?? randomBytes(24).toString("hex");
    const result = await browserPanelCall(projectDir, id, "bootstrap", {}, signal, caller);
    // Approval may have outlived the view. Never resurrect a closed App.
    connection(projectDir, caller);
    const viewer: Viewer = { id, projectDir, connectionId: owner.id, session: result.session ?? "", expires: Date.now() + 300000, generation: generations.get(projectDir) ?? 0 };
    viewers.set(id, viewer);
    if (!reusable) owner.controller.signal.addEventListener("abort", () => { const current = viewers.get(id); if (current) closeViewer(current); }, { once: true });
    return { ...result, manualSession, viewerId: id, ticket: result.display?.backend === "rfb" ? displayTickets.mint(viewer) : undefined };
  }
  const viewer = ownedViewer(projectDir, caller, viewerId ?? "");
  viewer.expires = Date.now() + 300000;
  if (action === "open_manual" || action === "exit_manual") {
    const opening = action === "open_manual";
    if (!opening) {
      if (viewer.session !== manualSession) throw new Error("Select your manual browser before exiting.");
      await browserPanel(projectDir, caller, "release_control", viewer.id, { expectedSession: manualSession, ifHeld: true }, signal);
    }
    const result = await browserCall(projectDir, opening ? "browser_open" : "browser_stop",
      { session: manualName, confirm: true, ...(opening ? { url: payload.url,
        ...(payload.accountId !== undefined ? { accountId: payload.accountId, accountScope: payload.accountScope } : {}) } : {}) }, manualCaller, { signal });
    if (result.isError) {
      const details = result.content?.find(part => part.type === "text");
      throw new Error(String(result.structuredContent?.message ?? details?.text ?? "Browser operation failed"));
    }
    if (!opening) return browserPanel(projectDir, caller, "refresh", viewer.id, {}, signal);
    const selected = await browserPanel(projectDir, caller, "select_session", viewer.id, { session: manualSession }, signal);
    if (selected.session !== manualSession) throw new Error("Manual browser session is no longer available.");
    return browserPanel(projectDir, caller, "take_control", viewer.id, { expectedSession: manualSession, waitForIdle: true }, signal);
  }
  if (action === "ticket") return { ticket: displayTickets.mint(viewer) };
  if (!["refresh", "take_control", "release_control", "renew_control", "select_session", "switch_tab", "new_tab", "close_tab", "navigate", "history", "pointer", "wheel", "key", "close_panel"].includes(action)) throw new Error("未知浏览器面板操作");
  if (action === "select_session") await authorizeBrowser(projectDir, "display.observe", { session: payload.session }, caller, signal);
  const result = await browserPanelCall(projectDir, viewer.id, action, payload, signal, caller);
  if ((typeof result.session === "string" || result.session === null) && viewer.session !== (result.session ?? "")) {
    if (result.session && action !== "select_session") await authorizeBrowser(projectDir, "display.observe", { session: result.session }, caller, signal);
    for (const [id, stream] of streams) if (stream.viewer.id === viewer.id) closeStream(id);
    viewer.session = result.session ?? "";
    controllers.delete(viewer.id);
  }
  if (action === "take_control") {
    for (const other of viewers.values()) if (other.id !== viewer.id && other.projectDir === projectDir && other.session === viewer.session && controllers.has(other.id)) {
      controllers.delete(other.id);
      for (const [id, stream] of streams) if (stream.viewer.id === other.id) closeStream(id);
    }
    controllers.add(viewer.id);
  }
  if (["release_control", "close_panel", "select_session"].includes(action)) controllers.delete(viewer.id);
  if (action === "close_panel") closeViewer(viewer);
  return result;
}

export async function openBrowserDisplay(projectDir: string, caller: Caller, ticket: string, signal?: AbortSignal): Promise<{ id: string }> {
  return await runProjectTask(projectDir, async () => {
    const owner = connection(projectDir, caller), issued = displayTickets.consume(ticket, projectDir), viewer = validate(issued);
    if (viewer.connectionId !== owner.id || !viewer.session) throw new Error("画面票据不属于此 App 连接");
    // One active display per viewer; reconnecting always releases the old stream.
    for (const [id, stream] of streams) if (stream.viewer.id === viewer.id) closeStream(id);
    const id = randomUUID(), stream: Stream = { viewer: { ...viewer }, queue: [], bytes: 0, closed: false, reading: false };
    streams.set(id, stream);
    try {
      await browserStreams.open(projectDir, id, viewer.session, viewer.id, data => {
        if (!data) { closeStream(id); return; }
        try { validate(stream.viewer); } catch { closeStream(id); return; }
        if (stream.waiting) { const done = stream.waiting; stream.waiting = undefined; done({ data: data.toString("base64") }); }
        else if ((stream.bytes += data.length) > 4 * 1024 * 1024) closeStream(id);
        else stream.queue.push(data);
      });
      return { id };
    } catch (error) { closeStream(id); throw error; }
  }, signal);
}
function ownedStream(projectDir: string, caller: Caller, id: string): Stream | undefined {
  const owner = connection(projectDir, caller), stream = streams.get(id);
  if (stream && (stream.viewer.projectDir !== projectDir || stream.viewer.connectionId !== owner.id)) throw new Error("画面连接不属于此 App");
  if (stream) validate(stream.viewer);
  return stream;
}
export async function readBrowserDisplay(projectDir: string, caller: Caller, id: string, signal?: AbortSignal): Promise<Chunk> {
  const stream = ownedStream(projectDir, caller, id); if (!stream || stream.closed) return { done: true };
  if (stream.reading) throw new Error("画面连接已有读取请求");
  stream.reading = true;
  try {
    signal?.throwIfAborted();
    const data = stream.queue.shift(); if (data) { stream.bytes -= data.length; return { data: data.toString("base64") }; }
    return await new Promise<Chunk>(resolve => {
      const abort = () => closeStream(id);
      stream.waiting = value => { signal?.removeEventListener("abort", abort); resolve(value); };
      signal?.addEventListener("abort", abort, { once: true });
    });
  } finally { stream.reading = false; }
}
export async function writeBrowserDisplay(projectDir: string, caller: Caller, id: string, data: string, signal?: AbortSignal): Promise<void> {
  await runProjectTask(projectDir, async () => {
    const stream = ownedStream(projectDir, caller, id);
    if (!stream || typeof data !== "string" || data.length > 768 * 1024) throw new Error("画面连接已关闭或输入过大");
    browserStreams.input(projectDir, id, Buffer.from(data, "base64"));
  }, signal);
}
export function closeBrowserDisplay(projectDir: string, caller: Caller, id: string): void {
  if (ownedStream(projectDir, caller, id)) closeStream(id);
}
