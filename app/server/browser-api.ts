import { randomBytes } from "node:crypto";
import { browserPanelCall, browserCall, authorizeBrowser, onBrowserRevoked } from "../core/browser/service.ts";
import { DisplayTickets, type DisplayViewer } from "../core/browser/display-tickets.ts";
import { listProjects } from "../core/project-store.ts";
export const displayTickets = new DisplayTickets();
const viewers = new Map<string, DisplayViewer>();
const generations = new Map<string, number>();
const socketClosers = new Map<string, () => void>();
const controllers = new Set<string>();
export function invalidateBrowserViewers(projectDir: string) {
  generations.set(projectDir, (generations.get(projectDir) ?? 0) + 1); displayTickets.revoke(projectDir);
  for (const [id, viewer] of viewers) if (viewer.projectDir === projectDir) {
    socketClosers.get(id)?.(); viewers.delete(id); void browserPanelCall(projectDir, id, "close_panel").catch(() => {});
    controllers.delete(id);
  }
}
onBrowserRevoked(invalidateBrowserViewers);
export function validateDisplayViewer(viewer: DisplayViewer): void {
  const current = viewers.get(viewer.id);
  if (!current || current.expires <= Date.now() || current.projectDir !== viewer.projectDir || current.session !== viewer.session
    || current.generation !== viewer.generation || viewer.generation !== (generations.get(viewer.projectDir) ?? 0)) throw new Error("观看授权已撤销或失效");
}
export function registerDisplaySocket(id: string, close: () => void): () => void {
  socketClosers.get(id)?.(); socketClosers.set(id, close);
  return () => { if (socketClosers.get(id) === close) socketClosers.delete(id); };
}
export async function handleBrowserApi(body: Record<string, any>) {
  const project = listProjects().find(p => p.id === body.projectId); if (!project) throw new Error("项目不存在");
  const action = String(body.action ?? "observe");
  if (action === "tool") return browserCall(project.path, String(body.name), body.arguments ?? {}, { sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined });
  if (action === "observe") {
    const prior = viewers.get(String(body.viewerId));
    const reusable = prior && prior.projectDir === project.path && prior.expires > Date.now() && prior.generation === (generations.get(project.path) ?? 0) ? prior : undefined;
    await authorizeBrowser(project.path, "display.observe", { session: reusable?.session });
    for (const [id, v] of viewers) if (v.expires <= Date.now()) { viewers.delete(id); controllers.delete(id); socketClosers.get(id)?.(); void browserPanelCall(v.projectDir, id, "close_panel").catch(() => {}); }
    if (viewers.size >= 128) throw new Error("观看面板过多，请关闭闲置面板");
    const id = reusable?.id ?? randomBytes(24).toString("hex");
    const result = await browserPanelCall(project.path, id, "bootstrap");
    const viewer = { id, projectDir: project.path, session: result.session ?? "", expires: Date.now() + 300000, generation: generations.get(project.path) ?? 0 };
    viewers.set(id, viewer);
    return { ...result, viewerId: id, ticket: result.display?.backend === "rfb" ? displayTickets.mint(viewer) : undefined };
  }
  const viewer = viewers.get(String(body.viewerId));
  if (!viewer || viewer.projectDir !== project.path || viewer.expires <= Date.now()) throw new Error("观看连接已失效，请重新连接");
  validateDisplayViewer(viewer); viewer.expires = Date.now() + 300000;
  if (action === "ticket") return { ticket: displayTickets.mint(viewer) };
  const allowed = new Set(["refresh", "take_control", "release_control", "renew_control", "select_session", "switch_tab", "new_tab", "close_tab", "navigate", "history", "pointer", "wheel", "key", "close_panel"]);
  if (!allowed.has(action)) throw new Error("未知浏览器面板操作");
  if (action === "select_session") await authorizeBrowser(project.path, "display.observe", { session: body.payload?.session }, { sessionId: viewer.id });
  const result = await browserPanelCall(project.path, viewer.id, action, body.payload ?? {});
  if (typeof result.session === "string" && viewer.session !== result.session) {
    // A finished runtime may be replaced by a different account. Authenticate
    // that runtime before returning its picture or minting a stream ticket.
    if (action !== "select_session") await authorizeBrowser(project.path, "display.observe", { session: result.session }, { sessionId: viewer.id });
    socketClosers.get(viewer.id)?.(); viewer.session = result.session;
  }
  if (action === "take_control") {
    for (const [id, other] of viewers) if (id !== viewer.id && other.projectDir === viewer.projectDir && other.session === viewer.session && controllers.has(id)) {
      controllers.delete(id); socketClosers.get(id)?.();
    }
    controllers.add(viewer.id);
  }
  if (action === "release_control" || action === "close_panel" || action === "select_session") controllers.delete(viewer.id);
  if (action === "close_panel") { socketClosers.get(viewer.id)?.(); viewers.delete(viewer.id); }
  return result;
}
