import { handleBrowserPanelRequest } from "./browser-panel.mjs";

export async function handleBrowserPanelApi({ body, context }) {
  const sessionId = String(body.sessionId ?? "");
  const action = String(body.action ?? "bootstrap");
  const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {};
  return await handleBrowserPanelRequest({
    projectDir: context.projectDir,
    sessionId,
    action,
    payload
  });
}
