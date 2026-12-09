import { createAppClient, type AppHostContext } from "../../resources/extension-runtime/app-client.ts";

let host: AppHostContext;
const events: Record<string, unknown>[] = [];
const client = createAppClient({ name: "session-fixture", init: value => { host = value; }, changed: value => { host = value; }, workChanged: work => { events.push(work); } });
let origin: Awaited<ReturnType<typeof client.captureAgent>> | undefined;
await client.ready;
(window as any).sessionApp = {
  context: () => host,
  events,
  ask: (text: string) => client.ask(text),
  start: (text: string) => client.startAgent(text),
  async begin(context: Record<string, unknown>) { origin = await client.captureAgent(context); return { id: origin.id, sessionId: origin.sessionId }; },
  reply: (text: string) => { if (!origin) throw new Error("No operation captured"); return origin.reply(text); },
  release: () => origin?.release(),
  read: (requestId: string) => client.readWork(requestId),
};
document.body.textContent = "会话归属测试应用";
